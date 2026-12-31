// 顶部标题栏：品牌 + 添加/更换音频入口。
import { useSettingsStore } from "../stores/settingsStore";

interface Props {
  hasFile: boolean;
  onPickFile: () => void;
}

export default function TitleBar({ hasFile, onPickFile }: Props) {
  const busy = useSettingsStore((s) => s.busy);
  return (
    <header className="kg-titlebar">
      <div className="kg-brand">
        <span className="kg-logo">♫</span>
        <span className="kg-brand-name">Link Music</span>
        <span className="kg-brand-sub">本地版</span>
      </div>
      <div className="kg-top-actions">
        <button className="kg-btn kg-btn-ghost" onClick={onPickFile} disabled={busy}>
          {hasFile ? "更换音频" : "＋ 添加音频"}
        </button>
      </div>
    </header>
  );
}
