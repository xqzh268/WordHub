import {
  LibraryBig,
  PenLine,
  Settings2,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { useWorkbench } from "../state/store";
import type { View } from "../state/types";
import { m, t } from "../../i18n";

const TOP: { view: View; label: string; Icon: LucideIcon }[] = [
  { view: "workspace", label: m("工作区‹导航›"), Icon: PenLine },
  { view: "references", label: m("参考库"), Icon: LibraryBig },
  { view: "graph", label: m("关系图谱‹导航›"), Icon: Waypoints },
];

export function Rail() {
  const view = useWorkbench((s) => s.view);
  const setView = useWorkbench((s) => s.setView);
  const academic = useWorkbench((s) => s.project.kind === "academic");
  const appUpdate = useWorkbench((s) => s.appUpdate);
  const hasPendingUpdate =
    appUpdate?.status === "available" || appUpdate?.status === "downloaded";

  const item = ({
    view: target,
    label,
    Icon,
    badge,
  }: {
    view: View;
    label: string;
    Icon: LucideIcon;
    badge?: boolean;
  }) => (
    <button
      key={target}
      className={`rail-btn ${view === target ? "active" : ""}`}
      aria-label={t(label)}
      aria-current={view === target ? "page" : undefined}
      data-testid={`rail-${target}`}
      onClick={() => setView(target)}
    >
      <Icon size={20} strokeWidth={1.5} />
      {badge && <span className="rail-dot" aria-hidden="true" />}
    </button>
  );

  const topItems = TOP.map((entry) =>
    academic && entry.view === "graph"
      ? { ...entry, label: m("概念图谱‹导航›") }
      : entry,
  );

  return (
    <nav className="rail" aria-label={t("主导航")}>
      <div className="rail-group">{topItems.map((entry) => item(entry))}</div>
      <div className="rail-group">
        {item({
          view: "settings",
          label: m("设置"),
          Icon: Settings2,
          badge: hasPendingUpdate,
        })}
      </div>
    </nav>
  );
}
