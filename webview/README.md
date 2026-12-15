# Webview

The React client lives here. Use the repository root for npm commands. Run `npm run dev -w webview -- --host 127.0.0.1` and open the printed address with `?mock` to work against local fixtures. Install dependencies at the repository root only.

## Entry points

| Area                                                 | Start here                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------- |
| Startup, global CSS and fonts                        | `src/main.tsx`, `src/styles.css`                               |
| Application host, drafts, global settings            | `src/App.tsx`                                                  |
| Hash routing and browser history                     | `src/core/navigation.ts`                                       |
| Default workspace, chat layout and composer          | `src/WorkspaceUI.tsx`                                          |
| Server connection, message delivery and local drafts | `src/state/`                                                   |
| Conversation rendering and Markdown                  | `src/chat/`                                                    |
| Session groups and usage                             | `src/sidebar/Sidebar.tsx`, `src/sidebar/SystemStatusPanel.tsx` |
| Settings, members and Git summary                    | `src/workspace/`                                               |
| Files, Changes and shared panel controls             | `src/panels/`                                                  |
| Project board                                        | `src/project/`                                                 |
| Shared surfaces and viewport handling                | `src/ui/`, `src/viewport/`                                     |
| Mock data and replay                                 | `src/dev/`                                                     |

## Themes

The host discovers trusted, built-in plugins via `src/themes/*/manifest.ts`. The folder name and ID should match. Each manifest exports a default `Theme` from `src/appearance.ts`. For a palette, import a small stylesheet scoped to `:root[data-theme="my-theme"]` and export the metadata.

```ts
import type { Theme } from "../../appearance";
import "./styles.css";

export default {
  id: "my-theme",
  name: "My Theme",
  defaults: { font: "system", size: 14 },
} satisfies Theme;
```

Use `devices` to restrict availability and `order` for menu placement. Keep One Dark first as the fallback. The pre-paint script in `index.html` selects the initial palette. `apply` can set custom properties and returns a cleanup function. Browser overrides take precedence over defaults. `src/workspace/Appearance.tsx` owns the common controls.

For larger themes, return a promise of `ThemeViews` from `load`. Bloom loads its stylesheet, controls, icons, activity indicators, meters and animated avatars this way. Its manifest selects the expressive layout. Plugins can replace `Sidebar`, `Message`, individual widgets or the whole `Root`. A root receives the default workspace as children and shares the connection, navigation, draft host and settings opener. Use the supplied navigation object for view changes. Keep theme imports within the plugin.

`src/ui/navigation/useDrawerSwipe.ts` selects desktop pointer dragging or mobile touch gestures. They share thresholds and resistance in `pull.ts`. `SentMessages.tsx` loads on demand. `landing.ts` manages return positioning.

## Navigation

Links use the current page and query string. The hash selects the view. Examples include `#/workspace/w1`, `#/workspace/w1/message/m1`, `#/workspace/w1/sent`, `#/workspace/w1/agents`, `#/workspace/w1/files/src/app.ts?line=5`, `#/workspace/w1/changes`, `#/project/p1/board` and `#/settings/appearance`. Encode IDs and path segments with `routeHash`. Use `nav.patch` for a new layer, `"replace"` for a tab change and `"close"` to return. Register temporary dialogs with `useTransient` and unsaved edits with `useLeaveGuard`. Draft text and search strings stay out of the URL.

## Checks

Run `npm run typecheck -w webview` and `npm test -w webview -- --maxWorkers=1`. Tests in `tests/` use jsdom. Check actual geometry in a browser at both desktop and phone sizes when changing layout or gestures.
