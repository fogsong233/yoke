import type { ThemeViews } from "../../appearance";
import { BloomIcon, bloomPanelIcon } from "./Art";
import { BloomActivity, WorkspaceActivity } from "./Activity";
import { BloomSprite } from "./Sprite";
import { BloomOptions } from "./Controls";
import { ModelMeter } from "./ModelMeter";
import palette from "./palettes.css?inline";
import styles from "./theme.css?inline";
import activity from "./activity.css?inline";
import sprite from "./sprite.css?inline";
export default {
  stylesheet: [palette, activity, sprite, styles],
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
