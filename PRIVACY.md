# RightHand privacy policy

[Русская версия](store/privacy.md)

Published by RightHand · Last updated January 2, 2027

RightHand connects your browser to a command-line agent running on your computer. **The agent can read the active page and send its contents, your prompts and tool results to a model provider.** This includes pages where you are signed in. Switching tabs or windows changes which page the agent can access next. Closing the panel leaves the agent running.

## What RightHand processes and why

- **Terminal.** The local host checks your PATH for supported agents, starts the agent you choose in the selected or newly created working directory, and relays terminal input and output. The agent inherits the host environment and may use existing credentials, files and integrations.
- **Active tab.** To display the page and direct tool calls, the extension tracks tab and window changes and reads the tab ID, title, URL and icon address. The browser may request the icon from the server specified by the site. The panel omits the Referer header for this request. If you enable access to other tabs, the agent can list the titles and IDs of regular HTTP(S) tabs in the same window and switch between them.
- **Page content.** On request, the page reader returns the title, address without the query string or fragment, visible text, element labels and CSS selectors. The agent can retrieve text snippets and elements you select. If screenshots are enabled, it can also capture the visible part of the active tab. These results may contain private messages, account information or other sensitive material.
- **Site styles.** The agent can inspect element selectors, classes, dimensions and computed styles, read the current draft and preview CSS in the active tab. For the active site (same scheme, host and port), it can read saved theme IDs, names, enabled status, URLs, scope and CSS, including rules for other paths. RightHand’s theme tools cannot access themes for other sites or those stored in Stylus or Stylebot. Styles can hide controls or important information.
- **WebMCP.** While the panel or popup is open, the extension automatically checks the active tab for site tools and shows their count. Click the badge to see tool names and descriptions without running any tools. These details stay in the extension. The agent receives the list with parameter definitions only when it calls `list_webmcp_tools`.
- **Actions.** The extension receives URLs to open, selectors to click and requests to use tools offered by the site. A WebMCP call sends arguments to the site and returns the result to the agent. Navigation and actions can change site data using your signed-in session.
- **DevTools.** With your approval, the extension processes console messages and network events. The network log records HTTP status codes, origins and paths. The agent can also run JavaScript on the page, read additional data available to the page and change its state. This access covers the entire approved interval without a separate prompt for each expression.

## Browser permissions and controls

| Permission | Purpose and controls |
|---|---|
| `sidePanel`, `nativeMessaging` | Display the terminal and communicate with the separately installed local host. The installer registers the extension ID allowed to connect. |
| `scripting`, `contextMenus` | Read pages, inspect and apply styles, select elements, click, access WebMCP and attach highlighted text through the context menu. |
| `<all_urls>` | Allow the extension to work across sites and capture the visible tab. RightHand targets regular HTTP(S) pages outside incognito mode. Screenshots and access to other tabs are off by default. |
| `debugger`, `alarms` | Enable DevTools for the current tab for up to 15 minutes after approval and schedule disconnection. |
| `storage` | Save site styles, each agent’s last working directory and settings for the popup, screenshots, tab access and confirmations locally in your browser profile. |

The agent can open an HTTP(S) URL without a username or password in the active tab (`navigate`) or in a new background tab in the same window (`open_tab`). Neither action requires DevTools access or a separate RightHand prompt. The setting for access to other tabs controls only listing and switching tabs.

RightHand asks before clicks and WebMCP calls by default. You can turn these prompts off independently in settings. The agent's other tools and access to your computer have their own permissions.

Your agent controls permissions for theme tools. It can create, save, edit, enable, disable, merge or delete RightHand themes immediately without a separate RightHand prompt. To review a change first, ask for a temporary preview and compare **Before** and **After** in the panel.

## Who receives the data

When you run the installation command, your computer downloads the installer and the host archive for your platform from GitHub Releases. The extension ID stays on your computer. The installer saves your terminal's `PATH` in the host launcher and registers only this extension ID in Chrome and Yandex Browser.

The extension communicates with the local host through Chrome Native Messaging. The agent's browser tools use a local Unix socket with a session identifier. RightHand does not operate a server for collecting your prompts or analytics.

You can download CSS or UserCSS from a preview or a saved style. UserCSS includes the theme name and its scope, including the path for a page or directory. Plain CSS contains only the rules. When you click **Open in Stylus**, the local host serves that UserCSS from memory at a random URL on `127.0.0.1` for up to two minutes. You confirm installation in Stylus. Other style managers handle imported styles under their own privacy and sync settings.

Your chosen agent may send data, including theme details and CSS, to a model provider or other connected services. Websites receive requests when you or the agent interact with them. Which services receive data, how they use it and how long they keep it depend on your configuration and their policies. Review those policies before using RightHand with confidential information.

## Retention and your choices

- The extension keeps terminal state and recent output in memory so you can reopen the panel. Ending the session stops the agent and clears this buffer.
- When you start a new session, the extension saves its working directory in `chrome.storage.local` for **Resume**. It keeps one path per agent. Your local CLI receives any session ID you enter and manages conversation history. RightHand keeps no separate transcript. DevTools access requires fresh approval in a resumed session.
- When you select **Resume** for an installed agent, the local host looks up recent sessions in RightHand workspaces. It calls `thread/list` through `codex app-server`, runs `opencode session list` or reads limited portions of local Claude Code or Pi JSONL files. If you resume OpenCode without a session ID, the host also runs `opencode session list` in the chosen folder to find its latest session.
- The picker receives up to 100 entries from `~/.local/righthand/workspace/`. Browser profiles under the same OS account share these workspaces. Each entry contains only a session ID, working directory, last update time and up to 180 characters of the session title or first prompt. RightHand keeps the list in memory, sends no full transcripts to the picker and makes no model requests to summarize sessions.
- The extension keeps each tab’s selections in memory. The panel and `get_selection` show only the active tab’s selections. You can remove individual items from the panel. Closing a tab or changing its URL clears that tab’s selections. Ending the session clears all selections.
- RightHand keeps each style draft in memory for one tab. The draft and your **Before** or **After** selection survive reloads and navigation within its scope. Leaving the site, leaving the path of a page-only draft or closing the tab clears its draft. RightHand clears all drafts when you end the session or close the last panel or popup.
- RightHand stores saved theme names, CSS, scope, URLs and enabled status locally in your browser profile. New themes apply to the whole site (same scheme, host and port) by default. Page-only themes also store the exact path. Both omit the query string and fragment. Edits preserve the current scope unless explicitly changed. Merging replaces the selected themes with one theme in saved CSS order, site-wide by default.
- A compatible local host automatically backs up saved themes to `~/.local/righthand/styles.json`. The file preserves theme order, IDs, names, CSS, URLs, scope and enabled status. It excludes drafts, settings, sessions and permissions. Browsers and profiles under the same OS account share one local backup. RightHand does not upload it to the cloud or sync existing profiles.
- On a fresh installation with no stored theme data, RightHand restores the backup when the host connects, even if the extension ID changed. Deleting a theme removes it from the next successful backup. RightHand keeps no previous versions. If a backup fails, browser changes persist and RightHand retries on reconnection.
- Enabled themes apply automatically to matching HTTP(S) tabs outside incognito mode, even with the panel closed and the agent stopped. The brush shows all themes for the active site, including rules for other paths. You can toggle or delete a theme there. **Apply site-wide** preserves its enabled status. The trash button asks you to confirm deletion. Exported copies remain separate.
- DevTools stays connected across pages in the same active tab while the URL scheme, host and port stay the same. Access ends 15 minutes after approval or sooner if you switch tabs, leave that origin, disconnect the debugger or end the session. The extension keeps up to 100 console entries and 100 network entries in memory and clears them on disconnection.
- You can change saved settings in the panel or remove the extension to clear its browser storage. The host in `~/.local/righthand/host`, its Native Messaging registration files, your workspaces and the theme backup remain on your computer. You can delete `~/.local/righthand/styles.json` separately.
- New workspaces under `~/.local/righthand/workspace/<id>` remain on disk until you remove them. Check for files you need before deleting a workspace. Changes to a directory you chose also persist.
- Clearing local data does not delete copies already sent to an agent, provider or website. For access, correction or deletion of records held by those services, use their controls or contact them directly.

## Limited Use and contact

RightHand uses browser data to let your chosen agent work with the browser. RightHand does not sell user data or use it for advertising. RightHand's use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use).

For privacy questions or requests about your data, contact RightHand through [GitHub Issues](https://github.com/grigory51/RightHand/issues). **Issues are public. Do not post personal data, secrets, credentials, private URLs, screenshots or session logs.** Describe the request in general terms and ask for a private way to follow up if needed.
