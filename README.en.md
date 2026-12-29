# DSH Attention Popup

[简体中文](README.md) | English

When a DeepSeek Harness task pauses because it is waiting for your **approval, confirmation, or answer** and the DSH window is not in the foreground, a monochrome native card appears in the bottom-right corner of your Windows screen. You can read the prompt and choices, answer directly in the card, and submit the result back to the DSH page **without switching back to DSH**.

The popup only submits your explicit choice. It never answers automatically, changes permission policy, or lets the model approve on your behalf.

| Tool approval | Question and choices | Plan review |
| --- | --- | --- |
| ![Tool approval: allow running npm test](docs/screenshots/01-approval.png) | ![Question: choose a deployment environment](docs/screenshots/02-question.png) | ![Plan review: approve or request changes](docs/screenshots/03-plan.png) |

## Installation

Requirements: **Windows 10/11 Desktop** and **DeepSeek Harness 0.4.0-rc.2 or newer**. The plugin has no third-party runtime dependencies, ships its helper executable in the repository, and runs no install-time build scripts.

- **Plugin market** (once listed): open **Plugins → Plugin Market** (`dshmarket`) in DSH and search for “Attention popup” or “待处理提醒”.
- **In-app**: open the **Plugins** page in DSH, click **Add plugin**, and enter this in the package name or address field:
  ```text
  github:sahgnyi/dsh-attention-popup
  ```
- **Command line** (Web or a custom profile):
  ```sh
  dsh plugin --profile web add github:sahgnyi/dsh-attention-popup
  ```
  DSH Desktop manages its own profile through the in-app plugin manager; use the in-app method there. `web` in the command refers only to that Web profile.
- **Local source**: clone this repository and install the project directory from the **Plugins** page.

After enabling the plugin, refresh the DSH page to load the new Client module.

## Usage

1. Use an asking permission policy (“Ask”) in sessions where you want approval reminders. Under “Never”, requests are rejected directly and never pause, so no popup appears.
2. When a task is waiting for you and DSH is not in the foreground, an interactive card appears in the bottom-right corner of the display that currently contains the mouse:
   - **Tool approval**: shows the tool name and reason, with “允许一次” (Allow once) and “拒绝” (Reject).
   - **App/system permission question** (a fixed approval question sent through DSH's question channel): shows the question, detail, and the corresponding allow/reject buttons.
   - **Plan review**: shows the question and plan summary, with “批准” (Approve) and “请求修改” (Request changes).
   - **Regular questions**: shows the prompt and all options; supports single choice, multiple choice, a custom “其他回答” (Other answer) text input, multi-question step-by-step forms, and free-text answers when there are no options.
3. When several sessions are waiting, use `‹ 1 / N ›` in the top-right corner to switch cards. The `×` in the top-left dismisses the current wait for now; a new wait re-arms reminders.
4. **在 DSH 中查看** (View in DSH) brings the existing DSH window to the foreground and hides the popup. Use it for page-only actions such as reading the full plan, choosing remembered options like “Always allow”, or skipping a question.
5. After submission, the popup waits for the DSH page to finish the original request. On success, the card is removed or moves to the next waiting item. Failures or timeouts show an error and can be retried or handled in DSH.

The first wait is debounced by 300 ms. The card hides automatically when DSH returns to the foreground and reappears if you switch away while the wait is still pending.

## Scope

- Requests exposed by DSH's `pendingInteractions` that still have an active `waterfall` channel: tool approvals, user questions, plan reviews, and fixed permission questions.
- Until the question text arrives, or while the page is disconnected, the original generic reminder (“task paused / go handle it”) remains.
- Windows Desktop only. The Host checks the actual runtime executable, and the Client requires the DSH page renderer to stay alive (minimized, occluded, or closed to the tray all count as running). Quitting DSH entirely stops tasks and is outside the reminder's scope.
- Does not notify for ordinary task completion, non-blocking notices, or requests auto-rejected under the “Never” permission policy.
- Exclusive full-screen apps and the UAC secure desktop may cover the topmost window; this is a Windows limitation.
- When DSH is accessed from an external browser, background-tab timer throttling may delay submission responses; DSH Desktop is recommended.
- The approval and plan actions in the popup do not offer remembered choices; fixed permission questions do not show “Always allow / Always deny”. Use DSH itself for those.
- Timed questions still follow DSH's original countdown; when they expire, the card is removed and reports that you can retry or handle them in DSH.
- The popup UI is currently Simplified Chinese only. There is no settings page; to disable the plugin temporarily, turn off the **待处理提醒** row on the DSH Plugins page.

## Privacy and security

- The Client syncs only the title, detail, questions, options, and status needed to display an interaction that the page has already created. It does not send session history, raw tool arguments, or workspace file contents.
- The Host and the local helper communicate over standard input/output. The Host listens on no port, makes no network requests, and does not log displayed content.
- The Host registers a same-origin sync endpoint, `/api/attention-popup/sync`, through `ctx.connection.fetch.register`, reusing DSH's host connection admission and authentication. The request body is capped at 128 KiB, and text and counts are truncated and validated.
- Answers are submitted through the page's original `PendingApproval` / `PendingQuestion` methods, preserving DSH's single-answer, cancellation, timeout, and page-sync semantics. If the popup and the DSH page are both open, answering in either one resolves the same request.
- The Host forwards actions and reports timeouts; it never calls DSH approval or question services directly and exposes no “approve” capability as a model tool.
- The helper runs with the current user's privileges (`asInvoker`), is topmost only while shown, and does not steal keyboard focus; it activates for text input only after you click the card.
- The helper is not code-signed. If a local security policy blocks unsigned executables, the plugin logs one warning and stays silent without affecting the task.

## Architecture

- `index.js`: DSH Host entry; registers wait observers, the Client sync route, helper lifecycle, and a 2-second expiry sweep.
- `client.js`: DSH Client module; subscribes to `ctx.uiSession.pendingInteractions`, converts pending cards into shared interaction items, polls Host actions, and calls the original `pending.answer()` / `pending.dismiss()`.
- `src/interaction-hub.js`: aggregates items from multiple Clients, deduplicates by identity, routes answers, and tracks failures, timeouts, and client TTL.
- `src/reminder-controller.js`: merges blocking waits with interaction items; handles 300 ms debounce, generic-notice fallback, dismissal suppression, and re-arming on new requests.
- `src/popup-process.js`: helper process lifecycle and newline-delimited JSON protocol, with state deduplication.
- `src/desktop-launcher.js`: relaunches the DSH executable without `ELECTRON_RUN_AS_NODE` when the page cannot bring the existing window forward.
- `native/AttentionPopup.cs`: WPF monochrome card; renders titles, options, step-by-step forms, custom answers, error states, and queue navigation, and restores/activates the existing DSH window.
- `bin/attention-popup.exe`: x64 helper built with the .NET Framework 4.x C# compiler that ships with Windows.

Helper protocol (newline-delimited JSON):

- Host → helper: `{"type":"state","items":[...],"suppressed":false,"canOpen":true}`.
- Helper → Host: `{"type":"action","action":"respond","key":"…","response":{"actionId":"allow"}}`, `{"type":"action","action":"respond","key":"…","response":{"answers":[...]}}`, `{"type":"action","action":"dismiss"}`, or `{"type":"action","action":"open"}`.

## Development and tests

Requirements: Windows, .NET Framework 4.x (included with Windows 10/11), and Node.js 20+.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/build-helper.ps1
npm test
```

Test coverage:

- Wait state machine, debounce, generic-notice fallback and anti-flicker behavior, dismissal suppression, multiple requests, and re-arming.
- Sync payload truncation and validation, action deduplication, retry/timeout/error retention, client expiry, and multi-client switching.
- Client normalization and answer mapping for approvals, fixed permission questions, plan reviews, single/multiple choice, custom text, and multi-question forms.
- Sync route registration, pre-auth validation, and plugin unload cleanup.
- Real helper show, hide, suppression, interaction list, and EOF exit.
- Market assets: raster icon, `screenshots.json`, and screenshot files exist and are valid.

## Market metadata

- Catalog entry: `sahgnyi/dsh-attention-popup`, category `notify` (maintained in [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) and synced automatically by dsh-market).
- Storefront icon: `assets/icon.png` (512×512 raster).
- Storefront screenshots: `screenshots.json` lists three real popup screenshots under `docs/screenshots/`.

## License

[MIT](LICENSE) © 2026 SHANG SHAOLONG (sahgnyi)
