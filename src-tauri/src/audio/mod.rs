// 音频引擎：ffmpeg 子进程解码 → ringbuf → cpal 实时回调输出
// 设计要点：
//  - 解码在独立线程进行，绝不进入 cpal 实时回调
//  - ffmpeg 输出设备原生格式（target_rate / channels / f32le），无需重采样
//  - cpal 回调从 ringbuf 取数填充输出流，空了填静音防爆音
//  - position 按「输出采样数 / target_rate」换算并节流上报；曲终只发 ended
//  - generation/session 会话隔离：stop 时递增代次并 kill ffmpeg，旧回调立即失效
//
//  为什么用 ffmpeg 而不是纯 symphonia：
//  用户曲库里大量「.mp3 实为 MP4/AAC」文件（视频提取、改扩展名），
//  symphonia 0.6 的 AAC 解码器对这些流不支持 LTP/SBR，逐包解码失败导致瞬间 EOF。
//  ffmpeg 静态二进制可通伤所有常见格式，作为 sidecar 随应用分发。

use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::HeapRb;
use serde_json::{json, Value};
// symphonia 仅用于探测时长（不解码），它是准的且快
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use tauri::{AppHandle, Emitter, Manager, State};

const RING_CAPACITY: usize = 115_200; // ~1.2s @48k stereo
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub struct AudioEngine {
    inner: Arc<EngineInner>,
}

// 状态编码（原子读写，避免实时回调内加锁）
const ST_STOPPED: u8 = 0;
const ST_PAUSED: u8 = 1;
const ST_PLAYING: u8 = 2;
const ST_ENDED: u8 = 3;

struct EngineInner {
    app: AppHandle,
    state: Mutex<String>, // "stopped" | "paused" | "playing" | "ended"
    state_code: AtomicU8, // state 的原子镜像，供实时回调无锁读写
    volume: AtomicU32, // f32 位模式，实时回调内无锁读取
    ring: Mutex<Option<Arc<HeapRb<f32>>>>,
    frames_consumed: AtomicU64, // 已消费输出帧数（用于 position 计算）
    decoder_done: AtomicBool,
    ended_emitted: AtomicBool,
    stop_flag: Arc<AtomicBool>,
    generation: AtomicU64, // 会话代次：每次 stop_internal 递增，用于让旧 stream 回调失效
    current_path: Mutex<Option<String>>,
    last_emit: AtomicU64, // Unix 毫秒时间戳，实时回调内无锁节流
    decode_handle: Mutex<Option<JoinHandle<()>>>,
    stream: Mutex<Option<cpal::Stream>>,
    target_rate: Mutex<u32>,
    channels: Mutex<u16>,
    ffmpeg_child: Mutex<Option<Child>>, // 当前解码子进程，stop 时 kill
}

// 定位 ffmpeg sidecar：dev 时在 exe 同目录（tauri 复制为 ffmpeg.exe），
// 打包后在 resource_dir/resources 下（保留带 triple 的名字）。
fn find_ffmpeg(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("ffmpeg.exe"));
            candidates.push(dir.join("ffmpeg-x86_64-pc-windows-msvc.exe"));
        }
    }
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("resources").join("ffmpeg-x86_64-pc-windows-msvc.exe"));
        candidates.push(res.join("resources").join("ffmpeg.exe"));
        candidates.push(res.join("ffmpeg-x86_64-pc-windows-msvc.exe"));
        candidates.push(res.join("ffmpeg.exe"));
    }
    for p in &candidates {
        if p.exists() {
            eprintln!("[audio] ffmpeg found: {}", p.display());
            return Ok(p.clone());
        }
    }
    Err(format!(
        "ffmpeg binary not found (searched {} paths)",
        candidates.len()
    ))
}

// 用 symphonia 仅探测时长（不解码）。对 AAC/MP3 等容器，probe 能拿到准确 num_frames。
// 探测失败返回 0，前端会回退到数据库里缓存的 duration_ms。
fn probe_duration_ms(path: &str) -> u64 {
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return 0,
    };
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let format = match symphonia::default::get_probe().probe(
        &Hint::new(),
        mss,
        FormatOptions::default(),
        MetadataOptions::default(),
    ) {
        Ok(p) => p,
        Err(_) => return 0,
    };
    let track = match format.default_track(TrackType::Audio) {
        Some(t) => t,
        None => return 0,
    };
    let params = match track.codec_params.as_ref() {
        Some(p) => p,
        None => return 0,
    };
    let rate = params.audio().and_then(|a| a.sample_rate).unwrap_or(0);
    if rate == 0 {
        return 0;
    }
    if let Some(frames) = track.num_frames {
        return (frames as f64 / rate as f64 * 1000.0) as u64;
    }
    if let (Some(dur), Some(tb)) = (track.duration, track.time_base) {
        if let Some(t) = tb.calc_duration(dur) {
            return t.as_millis().max(0) as u64;
        }
    }
    0
}

impl AudioEngine {
    pub fn new(app: AppHandle) -> Self {
        Self {
            inner: Arc::new(EngineInner {
                app,
                state: Mutex::new("stopped".to_string()),
                state_code: AtomicU8::new(ST_STOPPED),
                volume: AtomicU32::new(1.0f32.to_bits()),
                ring: Mutex::new(None),
                frames_consumed: AtomicU64::new(0),
                decoder_done: AtomicBool::new(false),
                ended_emitted: AtomicBool::new(false),
                stop_flag: Arc::new(AtomicBool::new(false)),
                generation: AtomicU64::new(0),
                current_path: Mutex::new(None),
                last_emit: AtomicU64::new(0),
                decode_handle: Mutex::new(None),
                stream: Mutex::new(None),
                target_rate: Mutex::new(48_000),
                channels: Mutex::new(2),
                ffmpeg_child: Mutex::new(None),
            }),
        }
    }

    fn emit_state(&self, s: &str) {
        *self.inner.state.lock().unwrap() = s.to_string();
        let code = match s {
            "paused" => ST_PAUSED,
            "playing" => ST_PLAYING,
            "ended" => ST_ENDED,
            _ => ST_STOPPED,
        };
        self.inner.state_code.store(code, Ordering::Relaxed);
        let _ = self.inner.app.emit("audio://state-changed", json!({ "state": s }));
    }

    fn stop_internal(&self) {
        // 先递增会话代次，使旧 stream 回调立即失效（只填静音、不上报）
        self.inner.generation.fetch_add(1, Ordering::Relaxed);
        self.inner.stop_flag.store(true, Ordering::Relaxed);
        // kill 当前 ffmpeg 子进程：否则 decode_loop 可能阻塞在 stdout.read 上，
        // join 会卡住。kill 后 read 立即返回 EOF，解码线程自行退出。
        if let Some(mut child) = self.inner.ffmpeg_child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        // drop stream 停止实时回调
        if let Some(s) = self.inner.stream.lock().unwrap().take() {
            drop(s);
        }
        // join 解码线程
        if let Some(h) = self.inner.decode_handle.lock().unwrap().take() {
            let _ = h.join();
        }
        *self.inner.ring.lock().unwrap() = None;
    }

    // 启动一次播放会话：定位 ffmpeg、探测设备、建 ringbuf、起解码线程 + cpal 流
    fn start(&self, path: &str, start_ms: u64, autoplay: bool) -> Result<u64, String> {
        self.stop_internal();

        let ffmpeg = find_ffmpeg(&self.inner.app)?;
        let duration_ms = probe_duration_ms(path);

        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .ok_or_else(|| "no default output device".to_string())?;
        let default_cfg = device
            .default_output_config()
            .map_err(|e| e.to_string())?;
        let target_rate = default_cfg.sample_rate();
        let channels = default_cfg.channels();
        let config = cpal::StreamConfig {
            channels,
            sample_rate: target_rate,
            buffer_size: cpal::BufferSize::Default,
        };
        *self.inner.target_rate.lock().unwrap() = target_rate;
        *self.inner.channels.lock().unwrap() = channels;

        let rb = Arc::new(HeapRb::<f32>::new(RING_CAPACITY));
        *self.inner.ring.lock().unwrap() = Some(rb.clone());
        let (producer, mut consumer) = rb.split();

        // 重置共享状态
        self.inner.decoder_done.store(false, Ordering::Relaxed);
        self.inner.ended_emitted.store(false, Ordering::Relaxed);
        self.inner.stop_flag.store(false, Ordering::Relaxed);
        self.inner.frames_consumed.store(
            (start_ms as f64 / 1000.0 * target_rate as f64) as u64,
            Ordering::Relaxed,
        );
        *self.inner.current_path.lock().unwrap() = Some(path.to_string());
        self.inner.last_emit.store(now_ms(), Ordering::Relaxed);

        let inner = self.inner.clone();
        let app = self.inner.app.clone();
        let session = self.inner.generation.load(Ordering::Relaxed);
        eprintln!(
            "[audio] start: session={} start_ms={} autoplay={} rate={} ch={} dur={}",
            session, start_ms, autoplay, target_rate, channels, duration_ms
        );

        let stream = device
            .build_output_stream(
                config,
                move |data: &mut [f32], _info| {
                    // 会话隔离：旧 stream 的回调若仍 in-flight，直接填静音返回
                    if inner.generation.load(Ordering::Relaxed) != session {
                        for s in data.iter_mut() {
                            *s = 0.0;
                        }
                        return;
                    }
                    let ch = channels as usize;
                    let rate = target_rate as f64;
                    let vol = f32::from_bits(inner.volume.load(Ordering::Relaxed));
                    let mut consumed = 0usize;
                    for frame in data.chunks_mut(ch) {
                        if let Some(s0) = consumer.try_pop() {
                            frame[0] = s0 * vol;
                            for i in 1..ch {
                                frame[i] = consumer.try_pop().unwrap_or(0.0) * vol;
                            }
                            consumed += 1;
                        } else {
                            for s in frame.iter_mut() {
                                *s = 0.0;
                            }
                        }
                    }
                    let total = inner
                        .frames_consumed
                        .fetch_add(consumed as u64, Ordering::Relaxed)
                        + consumed as u64;
                    // 节流上报 position（无锁）
                    let now = now_ms();
                    let last = inner.last_emit.load(Ordering::Relaxed);
                    if now.saturating_sub(last) >= 250
                        && inner
                            .last_emit
                            .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
                            .is_ok()
                    {
                        let pos_ms = (total as f64 / rate * 1000.0) as u64;
                        let _ = app.emit("audio://position", json!({ "position_ms": pos_ms }));
                    }
                    // 曲终检测：解码线程在流结束后才置 decoder_done
                    if inner.decoder_done.load(Ordering::Relaxed)
                        && !inner.ended_emitted.swap(true, Ordering::Relaxed)
                    {
                        inner.state_code.store(ST_ENDED, Ordering::Relaxed);
                        let _ = app.emit("audio://state-changed", json!({ "state": "ended" }));
                    }
                },
                move |err| {
                    eprintln!("cpal stream error: {err}");
                },
                None,
            )
            .map_err(|e| e.to_string())?;

        // 解码线程（ffmpeg 子进程）
        let stop = self.inner.stop_flag.clone();
        let inner_thread = self.inner.clone();
        let path_owned = path.to_string();
        let handle = thread::spawn(move || {
            decode_loop(
                ffmpeg,
                path_owned,
                start_ms,
                target_rate,
                channels,
                producer,
                stop,
                inner_thread,
                session,
            );
        });
        *self.inner.decode_handle.lock().unwrap() = Some(handle);
        *self.inner.stream.lock().unwrap() = Some(stream);

        if autoplay {
            if let Some(s) = self.inner.stream.lock().unwrap().as_ref() {
                let _ = s.play();
            }
            self.emit_state("playing");
        } else {
            self.emit_state("paused");
        }

        Ok(duration_ms)
    }

    fn stop(&self) {
        self.stop_internal();
        self.inner.frames_consumed.store(0, Ordering::Relaxed);
        self.emit_state("stopped");
    }

    fn pause(&self) {
        // 只暂停输出流；ffmpeg 继续解码但会被 ringbuf 背压自然阻塞
        if let Some(s) = self.inner.stream.lock().unwrap().as_ref() {
            let _ = s.pause();
        }
        self.emit_state("paused");
    }

    fn play(&self) -> Result<(), String> {
        let state = self.inner.state.lock().unwrap().clone();
        if state == "playing" {
            return Ok(());
        }
        let path = self
            .inner
            .current_path
            .lock()
            .unwrap()
            .clone()
            .ok_or("no track loaded")?;
        // 重建 stream/解码线程，从已消费帧数换算出的位置继续
        let pos_ms = if state == "stopped" || state == "ended" {
            0
        } else {
            let frames = self.inner.frames_consumed.load(Ordering::Relaxed);
            let rate = *self.inner.target_rate.lock().unwrap() as f64;
            (frames as f64 / rate * 1000.0) as u64
        };
        self.start(&path, pos_ms, true)?;
        Ok(())
    }

    fn set_volume(&self, v: f32) {
        let vol = v.clamp(0.0, 1.0);
        self.inner.volume.store(vol.to_bits(), Ordering::Relaxed);
    }

    fn seek(&self, position_ms: u64) -> Result<(), String> {
        let path = self
            .inner
            .current_path
            .lock()
            .unwrap()
            .clone()
            .ok_or("no track loaded")?;
        let playing = *self.inner.state.lock().unwrap() == "playing";
        self.start(&path, position_ms, playing)?;
        Ok(())
    }
}

#[tauri::command]
pub fn audio_load(engine: State<'_, AudioEngine>, path: String) -> Result<Value, String> {
    let dur = engine.start(&path, 0, false)?;
    Ok(json!({ "duration_ms": dur }))
}

#[tauri::command]
pub fn audio_play(engine: State<'_, AudioEngine>) -> Result<(), String> {
    engine.play()
}

#[tauri::command]
pub fn audio_pause(engine: State<'_, AudioEngine>) {
    engine.pause();
}

#[tauri::command]
pub fn audio_stop(engine: State<'_, AudioEngine>) {
    engine.stop();
}

#[tauri::command]
pub fn audio_seek(engine: State<'_, AudioEngine>, position_ms: u64) -> Result<(), String> {
    engine.seek(position_ms)
}

#[tauri::command]
pub fn audio_set_volume(engine: State<'_, AudioEngine>, volume: f32) {
    engine.set_volume(volume);
}

fn emit_error(inner: &Arc<EngineInner>, msg: &str) {
    let _ = inner
        .app
        .emit("audio://error", json!({ "code": -1, "message": msg }));
}

#[allow(clippy::too_many_arguments)]
fn decode_loop<P>(
    ffmpeg: PathBuf,
    path: String,
    start_ms: u64,
    target_rate: u32,
    channels: u16,
    mut producer: P,
    stop: Arc<AtomicBool>,
    inner: Arc<EngineInner>,
    session: u64,
) where
    P: Producer + Observer<Item = f32>,
{
    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-nostdin")
        .arg("-v")
        .arg("error")
        .arg("-ss")
        .arg(format!("{:.3}", start_ms as f64 / 1000.0))
        .arg("-i")
        .arg(&path)
        .arg("-vn")
        .arg("-f")
        .arg("f32le")
        .arg("-acodec")
        .arg("pcm_f32le")
        .arg("-ar")
        .arg(target_rate.to_string())
        .arg("-ac")
        .arg(channels.to_string())
        .arg("pipe:1")
        .stdout(Stdio::piped())
        // stderr 丢弃：kill（切歌/关窗）时 ffmpeg 写管道被打断会打印
        // "av_interleaved_write_frame: Invalid argument" 等噪声；真实错误由
        // stdout EOF + audio://error 事件上报，不依赖 stderr。
        .stderr(Stdio::null());
    // 隐藏 ffmpeg 控制台窗口（GUI 应用不闪黑框）
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            emit_error(&inner, &format!("ffmpeg spawn failed: {e}"));
            if inner.generation.load(Ordering::Relaxed) == session {
                inner.decoder_done.store(true, Ordering::Relaxed);
            }
            return;
        }
    };
    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            emit_error(&inner, "ffmpeg stdout unavailable");
            let _ = child.kill();
            return;
        }
    };
    // 存到 inner，供 stop_internal kill
    *inner.ffmpeg_child.lock().unwrap() = Some(child);

    let mut reader = stdout;

    // 批量读取优化：一次从 stdout 读 CHUNK_FRAMES 帧（交错 f32），再整体 push_slice 入队。
    // 相比逐样本 read_exact(4B)+try_push，大幅减少系统调用与队列原子操作次数。
    // 背压：push_slice 只写入空闲部分，未写完的尾部循环重试（sleep 让出 CPU）。
    const CHUNK_FRAMES: usize = 4096; // 4096 帧 × 2 声道 = 8192 f32 ≈ 32KB / 42ms@48k
    let samples_per_chunk = CHUNK_FRAMES * channels as usize;
    let mut raw = vec![0u8; samples_per_chunk * 4];
    let mut chunk = vec![0.0f32; samples_per_chunk];
    let mut samples_in = 0u64;
    let mut eof = false;

    loop {
        if stop.load(Ordering::Relaxed) || inner.generation.load(Ordering::Relaxed) != session {
            break;
        }
        // 按块读满；尾部不足一块的部分照常处理，只有 0 字节才是真正 EOF
        let mut filled = 0usize;
        while filled < raw.len() {
            match reader.read(&mut raw[filled..]) {
                Ok(0) => break, // EOF 或管道关闭
                Ok(n) => filled += n,
                Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        if filled == 0 {
            eof = true;
            break;
        }
        let n_samples = filled / 4;
        // 尾数不足 4 字节的残片忽略（f32le 奇数字节只可能出现在异常截断处）
        for i in 0..n_samples {
            let b = i * 4;
            chunk[i] = f32::from_le_bytes([raw[b], raw[b + 1], raw[b + 2], raw[b + 3]]);
        }
        // 批量入队 + 背压重试
        let mut pushed = 0usize;
        while pushed < n_samples {
            if stop.load(Ordering::Relaxed) || inner.generation.load(Ordering::Relaxed) != session {
                break;
            }
            let n = producer.push_slice(&chunk[pushed..n_samples]);
            if n == 0 {
                thread::sleep(Duration::from_millis(2));
            } else {
                pushed += n;
                samples_in += n as u64;
            }
        }
    }

    // 清理子进程（正常结束时确保回收）
    if let Some(mut c) = inner.ffmpeg_child.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }

    eprintln!(
        "[audio] decode_loop exit: session={} samples_in={} stopped={} eof={}",
        session,
        samples_in,
        stop.load(Ordering::Relaxed),
        eof
    );

    // 仅当自己仍是当前会话时才置 decoder_done，避免被 stop 打断的旧线程污染新会话
    let cur_gen = inner.generation.load(Ordering::Relaxed);
    if cur_gen == session {
        inner.decoder_done.store(true, Ordering::Relaxed);
    }
    // 等待 ring 排空让尾音播完；加超时保护
    let drain_deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        if producer.is_empty() || Instant::now() >= drain_deadline {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
}
