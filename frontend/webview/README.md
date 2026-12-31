# Studio web client

Run `npm ci` at the repository root, then `npm run dev:frontend -- --host 127.0.0.1`. Append `?mock` to the printed URL to work with local fixtures.

## Source map

| Area                                                | Entry points under `src/`                                                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Startup, routing and settings                       | `main.tsx`, `App.tsx`, `core/navigation.ts`, `workspace/SettingsDialog.tsx`                        |
| Server messages, reconciliation and drafts          | `state/useServer.ts`, `state/reconcile.ts`, `state/drafts.ts`, `core/controllers/`                 |
| Projects, agent following and destinations          | `studio/Studio.tsx`, `studio/useProjects.ts`, `studio/Follow.tsx`, `studio/useDestinations.ts`     |
| Navigation and search                               | `studio/Navigation.tsx`, `studio/QuickOpen.tsx`, `panels/Projects.tsx`, `panels/Sessions.tsx`      |
| Panel arrangement and resizing                      | `layout/workbench.ts`, `layout/Divider.tsx`                                                        |
| Tab identity, splits and persistence                | `layout/content.ts`, `layout/model.ts`, `layout/geometry.ts`, `layout/storage.ts`                  |
| Tab rendering and drag targets                      | `layout/Canvas.tsx`, `layout/TabBar.tsx`, `layout/gestures.ts`, `layout/useCanvas.ts`              |
| Conversations and execution steps                   | `studio/Conversation.tsx`, `chat/Composer.tsx`, `chat/StreamView.tsx`, `chat/Trajectory.tsx`       |
| Multi-root Files and Changes                        | `panels/Resources.tsx`, `panels/FileTree.tsx`, `panels/ChangesTree.tsx`, `panels/fileResources.ts` |
| Content, previews, boards and sandboxed plugins     | `panels/ContentView.tsx`, `panels/PreviewPanes.tsx`, `project/`, `plugin/`                         |
| Devices, screens and permissions                    | `devices/`, `surface/SurfaceProvider.tsx`, `surface/LiveViewport.tsx`, `permissions/`              |
| Shared WebRTC connections and file transfer         | `transport/browser-peer-pool.ts`, `transfer/file-transfer.ts`, `core/file-target.ts`               |
| Quota windows, account selection and device metrics | `usage/quota.ts`, `usage/UsagePanel.tsx`                                                           |
| Design tokens, themes and shared controls           | `ui/design.css`, `ui/colorMode.ts`, `ui/icons.tsx`, `ui/Tool.tsx`, `ui/overlays.tsx`               |

## Working in Studio

- Click the Yoke logo to reopen closed panels. Use **Layout and panels** to reset the layout or follow an agent. Following shows the latest resource. Screen input always requires a separate control request.
- **Projects**, **Devices**, **Files**, **Git Changes**, **Sessions** and **Model usage** are peers. Drag any tab to the center of a group to join it, an edge to split it, or a divider to insert a row or column. Double-click a tab bar to maximize or restore its group. Narrow windows show one scrollable tab strip and restore the splits when widened.
- Select a session to replace the current chat. Pin a chat or drag another session into a group to keep both. Ctrl/Cmd-click a project to open a separate browser tab.
- Open **Model usage** for quota windows, resets, default account selection and token trends from loaded messages. **Devices** shows CPU and memory for the selected device. Unavailable metrics are left empty.
- **Settings → Appearance** controls the Dark and Light palettes, independent interface, chat, list, source and hint sizes and built-in agent command visibility. Use **Ctrl+K** for Quick open, **Ctrl+B** to toggle navigation and **Ctrl+Shift+F** for message history. On macOS use **Cmd** instead of **Ctrl**.

## State and refresh

- The browser saves pinned and recent projects. Navigation panel placement, size and visibility follow you between projects. Each project keeps its own open resources, chats, filters and scroll positions. Closing and reopening a panel restores its location.
- The project view and each followed agent have separate layouts within the project. The layout stores validated content references, pinned and selected tabs, group focus, split ratios and maximization. The in-memory reader in panels/reading.ts retains a file or diff, scroll position and selected lines by perspective and open tab. A changed source invalidates the selection. Closing the tab releases the reader. File contents, plugin state, trace output, search results and screen control leases stay out of layout storage.
- Draft text, recipient and quote use local storage per workspace. Draft images use IndexedDB. The [shared runtime](../../wire/rust/README.md) and [center](../../server/core/panel-clients.ts) handle device state and permissions independently of the layout.
- Reconnects, completed turns and manual refreshes reuse existing rows while new data arrives. Reconcile sessions by workspace ID and tree entries within their resource scope. Keep stable React keys so unchanged nodes retain expansion, selection and scroll position. Show initial loading feedback only when no cached data exists.
- File and diff previews revalidate on return from another tab or project. Selecting a hidden preview from the compact tab strip, Files or Changes also starts validation, even when the preview was still active in its own group. Resizing, maximizing and following an agent preserve a valid preview. During validation, cached lines remain visible and **Ask in chat** stays disabled. If the read fails temporarily, choose **Retry** to verify the selection before quoting it.

## Navigation

Examples include `#/workspace/w1`, `#/workspace/w1/message/m1`, `#/workspace/w1/sent`, `#/workspace/w1/agents`, `#/workspace/w1/files/src/app.ts?line=5`, `#/workspace/w1/changes`, `#/project/p1/board` and `#/settings/appearance`. Encode IDs and paths with `routeHash`. Use `nav.patch` for a new layer, `"replace"` for a tab change and `"close"` to return. Register temporary dialogs with `useTransient` and unsaved edits with `useLeaveGuard`. Draft text and search queries stay out of the URL.

## Checks

Run from the repository root.

```sh
npm run typecheck -w frontend/webview
npm run test -w frontend/webview -- --maxWorkers=2
npm run build:frontend
node --import tsx --test frontend/webview/tests/web-ui-browser.mjs frontend/webview/tests/sandbox-browser.mjs
```

The browser checks use isolated headless Edge and Firefox profiles and loopback fixtures. Set `YOKE_EDGE` and `YOKE_FIREFOX` for custom installations. The Studio checks exercise both themes, desktop and phone layouts, following, panel arrangements, tab groups, model usage and remote screen decoding at actual size. They delay file and Git responses and observe the DOM for removed rows, lost selection or scroll jumps. Screenshots go to `.yoke/web-ui-review` by default. Set `YOKE_UI_SCREENSHOTS` to choose another folder.

For a live check, [run a separate local instance](../../README.md#development) with its own loopback port and data directory. Use test devices to verify OS permission prompts, screen takeover and return, and interrupted transfers over WebRTC and relay connections.
