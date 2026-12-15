import { createContext, useContext, type ReactNode, type ComponentType } from "react";
import type { AgentInfo, Message, ContextUsage, Workspace } from "../state/useServer";

type IconProps = { name: string };
type ActivityProps = { agent?: AgentInfo; message?: Message; className?: string };
type WorkspaceProps = { workspace: Workspace };
type SpriteProps = {
  agent: AgentInfo | Pick<AgentInfo, "name" | "avatar">;
  message?: Message;
  size: number;
};
type MeterProps = { context?: ContextUsage | null; children: ReactNode };
export type Widgets = {
  Icon?: ComponentType<IconProps>;
  PanelIcon?: (id: string) => ReactNode;
  Activity?: ComponentType<ActivityProps>;
  WorkspaceActivity?: ComponentType<WorkspaceProps>;
  Sprite?: ComponentType<SpriteProps>;
  ModelMeter?: ComponentType<MeterProps>;
};
export const WidgetsContext = createContext<Widgets>({});
export function ThemeIcon(props: IconProps) {
  const { Icon } = useContext(WidgetsContext);
  return Icon ? (
    <Icon {...props} />
  ) : (
    <span aria-hidden="true">
      {{ expand_more: "←", search: "⌕", close: "×" }[props.name] ?? props.name}
    </span>
  );
}
export function ThemeActivity(props: ActivityProps) {
  const { Activity } = useContext(WidgetsContext);
  return Activity ? <Activity {...props} /> : null;
}
export function WorkspaceActivity(props: WorkspaceProps) {
  const { WorkspaceActivity: Activity } = useContext(WidgetsContext);
  return Activity ? <Activity {...props} /> : null;
}
export function ThemeSprite(props: SpriteProps) {
  const { Sprite } = useContext(WidgetsContext);
  return Sprite ? <Sprite {...props} /> : <span>{props.agent.name.slice(0, 1)}</span>;
}
export function ModelMeter(props: MeterProps) {
  const { ModelMeter: Meter } = useContext(WidgetsContext);
  return Meter ? <Meter {...props} /> : <>{props.children}</>;
}
