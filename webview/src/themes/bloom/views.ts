import type { ThemeViews } from "../../appearance";
import { BloomIcon, bloomPanelIcon } from "./Art";
import { BloomActivity, WorkspaceActivity } from "./Activity";
import { BloomSprite } from "./Sprite";
import { BloomOptions } from "./Controls";
import { ModelMeter } from "./ModelMeter";
import "./theme.css";
export default {
  Options: BloomOptions,
  widgets: {
    Icon: BloomIcon,
    PanelIcon: bloomPanelIcon,
    Activity: BloomActivity,
    WorkspaceActivity,
    Sprite: BloomSprite,
    ModelMeter,
  },
} satisfies ThemeViews;
