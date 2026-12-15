# Webview

The React client lives here. Use the repository root for npm commands. Run `npm run dev -w webview -- --host 127.0.0.1` and open the printed address with `?mock` to work against local fixtures. Install dependencies at the repository root only.

## Entry points

| Area                                                 | Start here                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------- |
| Startup, global CSS and fonts                        | `src/main.tsx`, `src/styles.css`                               |
| Workspace routing, chat layout and composer          | `src/App.tsx`                                                  |
| Server connection, message delivery and local drafts | `src/state/`                                                   |
| Conversation rendering and Markdown                  | `src/chat/`                                                    |
| Session groups and usage                             | `src/sidebar/Sidebar.tsx`, `src/sidebar/SystemStatusPanel.tsx` |
| Settings, members and Git summary                    | `src/workspace/`                                               |
| Files, Changes and shared panel controls             | `src/panels/`                                                  |
| Project board                                        | `src/project/`                                                 |
| Shared surfaces and viewport handling                | `src/ui/`, `src/viewport/`                                     |
| Mock data and replay                                 | `src/dev/`                                                     |

## Themes

`src/appearance.ts` registers themes and resolves local preferences. The pre-paint script in `index.html` selects the initial palette. The Appearance tab lives in `src/workspace/Appearance.tsx`.

Bloom shares the application and its data with the other themes. `src/bloom/theme.css` orders the palette, shared rules, feature styles and desktop overrides. Component styles for sprites, activity and navigation load with their owning modules.

`src/bloom/navigation/useDrawerSwipe.ts` selects desktop pointer dragging or mobile touch gestures. The two use the same thresholds and resistance in `pull.ts`. `SentMessages.tsx` loads on demand. `landing.ts` manages the return position and temporary scroll space.

## Checks

Run `npm run typecheck -w webview` and `npm test -w webview -- --maxWorkers=1`. Tests in `tests/` use jsdom. Check actual geometry in a browser at both desktop and phone sizes when changing layout or gestures.
