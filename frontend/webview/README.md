# Webview

Install dependencies at the repository root. Run `npm run dev:frontend -- --host 127.0.0.1` and add `?mock` to the printed address to use the local fixtures.

| Area                                                         | Entry points                                                                       |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Startup, themes and shared overlays                          | `src/main.tsx`, `src/ui/colorMode.ts`, `src/ui/neutral.css`, `src/ui/overlays.tsx` |
| App host, settings and hash routing                          | `src/App.tsx`, `src/workspace/SettingsDialog.tsx`, `src/core/navigation.ts`        |
| Rail, Explorer and Quick open                                | `src/shell/Explorer.tsx`, `src/shell/QuickOpen.tsx`                                |
| Chat and execution trajectory                                | `src/shell/StreamView.tsx`, `src/shell/Trajectory.tsx`, `src/chat/`                |
| Content Stage and tabs                                       | `src/shell/Stage.tsx`, `src/shell/StageBody.tsx`, `src/shell/stageTabs.ts`         |
| Server, drafts and conversation controllers                  | `src/state/`, `src/core/controllers/`                                              |
| Files, Changes, project data, plugin sandbox and Live Screen | `src/panels/`, `src/project/`, `src/plugin/`, `src/surface/`                       |
| Device registration, selection and browsing                  | `src/devices/`                                                                     |
| WebRTC connections and file transfer                         | `src/transport/`, `src/transfer/`, `src/core/file-target.ts`                       |
| Permission requests, grants and policy editor                | `src/permissions/Permissions.tsx`, `src/permissions/policy.ts`                     |

Settings → Appearance controls the Dark and Light palettes, the default stage side and agent command visibility. The side chosen with **Swap panes** or **Alt+S** is saved per conversation. The Explorer width and split ratio are shared. Below 900px, the rail and Explorer open in a drawer and Chat and Stage each take the full width.

The neutral theme uses a system UI font with 11–14 px controls, 16 px conversation text and 18 px main Markdown headings. The smallest size is for English metadata and durations. Use at least 12 pixels for text that can contain Chinese. Native code previews have Sarasa Mono SC available as a monospace fallback.

## Navigation

Examples include `#/workspace/w1`, `#/workspace/w1/message/m1`, `#/workspace/w1/sent`, `#/workspace/w1/agents`, `#/workspace/w1/files/src/app.ts?line=5`, `#/workspace/w1/changes`, `#/project/p1/board` and `#/settings/appearance`. Encode IDs and paths with `routeHash`. Use `nav.patch` for a new layer, `"replace"` for a tab change and `"close"` to return. Register temporary dialogs with `useTransient` and unsaved edits with `useLeaveGuard`. Draft text and search queries stay out of the URL.

## Checks

```sh
npm run typecheck -w frontend/webview
npm run test -w frontend/webview -- --maxWorkers=2
npm run build:frontend
node --import tsx --test frontend/webview/tests/web-ui-browser.mjs frontend/webview/tests/sandbox-browser.mjs
```

The browser checks use isolated headless Edge and Firefox profiles and loopback fixtures. Set `YOKE_EDGE` and `YOKE_FIREFOX` if either installation is in a custom location. The Web UI checks cover both modes at desktop and phone widths. Screenshots go to `.agent-team/web-ui-review` by default. Set `YOKE_UI_SCREENSHOTS` to use another folder.
