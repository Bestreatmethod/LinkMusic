// 底部播放条：封面 + 曲目信息 + 播放控制 + 进度条（含 debounce 交互）+ 音量。
import { usePlayerStore, MODE_LABEL, type PlayMode } from "../stores/playerStore";
import { useSettingsStore } from "../stores/settingsStore";
import { fmtTime, STATE_LABEL, type PlayState } from "../utils/format";

interface Props {
  fileName: string;
  state: PlayState;
  positionMs: number;
  durationMs: number;
  sliderMax: number;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onPlayNext: () => void;
  onPlayPrev: () => void;
  onSeekInput: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSeekKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onCommitSeek: () => void;
  onVolume: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export default function PlayBar({
  fileName, state, positionMs, durationMs, sliderMax,
  onPlay, onPause, onStop, onPlayNext, onPlayPrev,
  onSeekInput, onSeekKeyDown, onCommitSeek, onVolume,
}: Props) {
  const queueLength = usePlayerStore((s) => s.queue.length);
  const mode = usePlayerStore((s) => s.mode);
  const cycleMode = usePlayerStore((s) => s.cycleMode);
  const volume = useSettingsStore((s) => s.volume);

  return (
    <footer className="kg-playbar">
      <div className="kg-now-playing">
        <div className={`kg-cover ${state === "playing" ? "spinning" : ""}`}>♫</div>
        <div className="kg-now-meta">
          <div className="kg-now-title" title={fileName}>{fileName}</div>
          <div className="kg-now-status"><span className={`kg-dot ${state}`} />{STATE_LABEL[state]}</div>
        </div>
      </div>

      <div className="kg-player-center">
        <div className="kg-controls">
          <button onClick={onPlayPrev} disabled={queueLength === 0} title="上一首">⏮</button>
          <button
            className="kg-play-main"
            onClick={() => (state === "playing" ? onPause() : onPlay())}
            title={state === "playing" ? "暂停" : "播放"}
          >
            {state === "playing" ? "⏸" : "▶"}
          </button>
          <button onClick={onStop} title="停止">⏹</button>
          <button onClick={onPlayNext} disabled={queueLength === 0} title="下一首">⏭</button>
          <button className="kg-mode" onClick={cycleMode} title="切换播放模式">{MODE_LABEL[mode as PlayMode]}</button>
        </div>
        <div className="kg-progress">
          <span className="kg-time">{fmtTime(positionMs)}</span>
          <input
            className="kg-range kg-progress-range"
            type="range"
            min={0}
            max={sliderMax}
            step={1000}
            value={Math.min(positionMs, sliderMax)}
            onChange={onSeekInput}
            onKeyDown={onSeekKeyDown}
            onPointerUp={onCommitSeek}
            onPointerCancel={onCommitSeek}
            onBlur={onCommitSeek}
            disabled={durationMs === 0}
          />
          <span className="kg-time">{fmtTime(durationMs)}</span>
        </div>
      </div>

      <div className="kg-volume">
        <span className="kg-vol-ico">🔊</span>
        <input
          className="kg-range kg-vol-range"
          type="range"
          min={0}
          max={100}
          value={volume}
          onChange={onVolume}
        />
        <span className="kg-vol-num">{volume}</span>
      </div>
    </footer>
  );
}
