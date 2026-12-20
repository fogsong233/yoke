# Webview

The React client lives here. Use the repository root for npm commands. Run `npm run dev:frontend -- --host 127.0.0.1` and open the printed address with `?mock` to work against local fixtures. Install dependencies at the repository root only.

## Entry points

| Area                                                 | Start here                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------- |
| Startup and appearance                               | `src/main.tsx`, `src/appearance.ts`                            |
| Application host, drafts, global settings            | `src/App.tsx`                                                  |
| Hash routing and browser history                     | `src/core/navigation.ts`                                       |
| Shared session, composer, tree and inspector logic   | `src/core/controllers/`                                        |
| Workbench and shared legacy workspace                | `src/themes/workbench/Shell.tsx`, `src/WorkspaceUI.tsx`        |
| Server connection, message delivery and local drafts | `src/state/`                                                   |
| Conversation rendering and Markdown                  | `src/chat/`                                                    |
| Session groups and usage                             | `src/sidebar/Sidebar.tsx`, `src/sidebar/SystemStatusPanel.tsx` |
| Settings, members and Git summary                    | `src/workspace/`                                               |
| Files, Changes and shared panel controls             | `src/panels/`                                                  |
| Project board                                        | `src/project/`                                                 |
| Shared surfaces and viewport handling                | `src/ui/`, `src/viewport/`                                     |
| Mock data and replay                                 | `src/dev/`                                                     |

## Themes

The host discovers trusted, built-in plugins via `src/themes/*/manifest.ts`. The folder name and ID should match. Each manifest exports a default `Theme` from `src/appearance.ts`. For a palette, import a stylesheet as `?inline`, scope it to `:root[data-theme="my-theme"]`, and export it as `stylesheet`.

```ts
import type { Theme } from "../../appearance";
import stylesheet from "./styles.css?inline";

export default {
  id: "my-theme",
  name: "My Theme",
  stylesheet,
  defaults: { font: "system", size: 14 },
} satisfies Theme;
```

Use `devices` to restrict availability, `defaultFor` to set a device default and `order` for menu placement. Workbench defaults to desktop and Bloom defaults to mobile. The saved theme applies where supported. The device default takes over on incompatible devices, and the saved choice returns when compatible. One Dark is the fallback when a theme fails to load. `apply` can set custom properties and returns a cleanup function. `themeColor` can set the browser's theme color for a standalone root. `src/workspace/Appearance.tsx` owns the common controls.

For larger themes, return a promise of `ThemeViews` from `load`. A theme with `standalone: true` renders its own `Root` directly. Workbench scopes its styles to `.wb-root` and uses the shared controllers for chat, drafts, navigation and panels. Legacy roots receive `WorkspaceUI` as children, and the appearance runtime mounts `src/styles.css` with the legacy styles. It removes the previous theme's sheets on a switch. Bloom uses the expressive layout, including animated avatars. Use the supplied navigation object for view changes and keep theme imports within the plugin.

The visible app name is defined in `src/core/brand.ts`. Vite uses it for the HTML title and generated PWA manifest. Workbench and Bloom load the shared Google Sans Flex font from `src/fonts/google-sans-flex/`. Sarasa Mono SC stays under `src/fonts/sarasa-mono-sc/`.

`src/ui/navigation/useDrawerSwipe.ts` selects desktop pointer dragging or mobile touch gestures. They share thresholds and resistance in `pull.ts`. `SentMessages.tsx` loads on demand. `landing.ts` manages return positioning.

## Navigation

Links use the current page and query string. The hash selects the view. Examples include `#/workspace/w1`, `#/workspace/w1/message/m1`, `#/workspace/w1/sent`, `#/workspace/w1/agents`, `#/workspace/w1/files/src/app.ts?line=5`, `#/workspace/w1/changes`, `#/project/p1/board` and `#/settings/appearance`. Encode IDs and path segments with `routeHash`. Use `nav.patch` for a new layer, `"replace"` for a tab change and `"close"` to return. Register temporary dialogs with `useTransient` and unsaved edits with `useLeaveGuard`. Draft text and search strings stay out of the URL.

## Checks

Run `npm run typecheck -w frontend/webview` and `npm test -w frontend/webview -- --maxWorkers=1`. Tests in `tests/` use jsdom. Check actual geometry in a browser at both desktop and phone sizes when changing layout or gestures.
