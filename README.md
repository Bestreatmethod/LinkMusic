# Link Music

蓝黑银配色桌面本地音乐播放器，基于 Tauri 2 + React 19 + TypeScript + Rust 构建。

## 功能

- 本地曲库扫描与增量入库（文件修改时间比对），SQLite + FTS5 全文搜索
- 歌单管理：新建、重命名（双击或 ✎ 按钮）、删除、添加曲目
- 播放控制：播放/暂停（单键切换）、上一首/下一首、顺序/随机/单曲循环
- 进度条拖动与键盘方向键（±5 秒）跳转，松手提交 seek 避免 seek 风暴
- 音量调节与静音、断点续播（关闭重开恢复上次曲目/位置/音量）
- 系统媒体中心集成（SMTC）：媒体键与元数据/进度同步
- 蓝黑银工业风界面（纯色分层、硬边线、机械元素，无渐变）

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面框架 | Tauri 2 |
| 前端 | React 19 / TypeScript 6 / Vite 8 / Zustand 5 |
| 音频解码 | ffmpeg 静态 sidecar（通吃 MP3/AAC/M4A/FLAC/WAV/OGG） |
| 音频输出 | cpal 0.18 + ringbuf 0.6（实时回调无锁） |
| 元数据 | music-metadata（Web Worker 解析） |
| 数据存储 | SQLite + FTS5（tauri-plugin-sql） |
| 系统媒体 | tauri-plugin-media + 薄 Rust 封装层 |

## 目录结构

```
src/                    前端（React + TS）
  components/           界面组件（TitleBar/Sidebar/TrackList/PlayBar）
  stores/               Zustand 状态（player/library/playlist/settings）
  services/             业务服务（db/media/metadata/resume）
  workers/              元数据解析 Web Worker
  App.tsx               App 协调层（事件监听/断点续播/seek debounce）
src-tauri/              Rust 后端
  src/audio/mod.rs      音频引擎（ffmpeg sidecar + cpal 输出）
  src/media/mod.rs      系统媒体封装（media://key 兜底）
  src/scan/mod.rs       目录扫描
  src/lib.rs            命令注册与事件
  capabilities/         Tauri 权限配置
项目跟踪.md             开发进度与决策记录
项目结构与模块设计文档.md  架构/模块边界/命令契约/数据模型
启动LinkMusic.bat       Windows 一键开发启动脚本（可选）
```

## 开发运行

需要：Node.js 18+、Rust 工具链、Windows（或 Linux/macOS 相应工具链）。

```
npm install
npm run tauri dev
```

`src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe` 为 ffmpeg 静态二进制 sidecar（62MB）；
Linux/macOS 需自行准备对应平台的 `ffmpeg-<target-triple>` 文件放到 `src-tauri/binaries/`。

Windows 也可直接双击 `启动LinkMusic.bat` 启动开发模式。

## 状态机

```
idle --load--> loaded
loaded --play--> playing --pause--> paused --play--> playing
playing/paused --stop--> stopped
playing --ended--> (前端选择下一首) playing / stopped
```

## 发布下载与打包

GitHub Releases v0.1.0 提供 Windows x64 安装包（https://github.com/Bestreatmethod/LinkMusic/releases/tag/v0.1.0）：

- `Link.Music_0.1.0_x64_en-US.msi`：MSI 安装包（约 25.0 MB；GitHub 附件名把原文件名中的空格转成了点，本地构建产物名为 `Link Music_0.1.0_x64_en-US.msi`）
- `LinkMusic_0.1.0_x64_portable.zip`：免安装便携版（约 25.6 MB，解压后运行 `LinkMusic.exe`，`ffmpeg.exe` 必须与它放在同一目录）

本地已用 `npm run tauri build -- --bundles msi` 打包成功，产物位置：

- MSI：`src-tauri/target/release/bundle/msi/Link Music_0.1.0_x64_en-US.msi`
- 未打包可执行文件：`src-tauri/target/release/app.exe` 与同目录 `ffmpeg.exe`（release 版内嵌前端，可脱离 Vite 独立运行）

说明：
- 安装包语言为 WiX 默认英文（en-US）；未做代码签名，首次运行可能出现 SmartScreen 提示。
- 打包时 Tauri CLI 需下载 WiX 3.14 工具；如网络受限，可手动把 wix314-binaries.zip 解压到
  `%LOCALAPPDATA%\tauri\WixTools314` 后重试。
- 正式分发前建议补齐 MSI/NSIS 中文语言、签名与干净机器安装验证。

## 已知说明

- 应用标识符 `com.lenovo.app` 保留不变（决定数据库/缓存路径），改名需配套数据迁移
- 应用标识符以 `.app` 结尾会有 Tauri 的 macOS 提醒，Windows 不受影响
