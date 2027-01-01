# ![RightHand — Your go-to agent, right in your browser](docs/righthand-banner.png)

[![Latest release](https://img.shields.io/github/v/release/grigory51/RightHand?label=release)](https://github.com/grigory51/RightHand/releases/latest)
[![CI and Release](https://github.com/grigory51/RightHand/actions/workflows/ci.yml/badge.svg)](https://github.com/grigory51/RightHand/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-ffc15c)](LICENSE)
![macOS and Linux](https://img.shields.io/badge/macOS_%C2%B7_Linux-343b44)
![Chrome and Yandex Browser](https://img.shields.io/badge/Chrome_%C2%B7_Yandex_Browser-24776c)

RightHand launches **Codex, Claude Code, Pi or OpenCode** from your computer and opens the agent’s **native terminal UI (TUI)** in the browser’s side panel. You keep your login, settings, commands and shortcuts. No extra chat interface to learn.

Ask about the page, compare selected passages or follow a link. When you switch tabs, your agent follows you. Each tab keeps its own selections until you navigate away or end the session.

[<img src="docs/chrome-web-store.png" alt="Get RightHand from the Chrome Web Store" width="204">][chrome-web-store]

[Install RightHand](#installation) · [Try it](#try-it) · [Resume a session](#resume-a-session) · [How it works](#how-it-works)

## Give a site the dark mode it’s missing

Open your favorite blog and tell your agent what you’d change.

> Preview a dark theme for this blog. Hide the sidebar, make the text bigger and keep the links blue.

| Before | After |
| :---: | :---: |
| ![Daybook with a light background, small text and a sidebar](docs/theme-before.png) | ![The same article in RightHand’s dark preview, with larger text, blue links and no sidebar](docs/theme-after.png) |

Your agent writes the CSS. The preview affects only this tab. Switch between **Before** and **After**, or ask for another change like “Make the background a little warmer.”

With **After** selected, click **Save** or ask the agent to save the preview. By default, the theme applies across the site, even after you close the agent. When you visit another page, ask the agent to extend the same theme.

For a change on just one page, ask for a separate rule that leaves the rest of the site alone.

> Make the text bigger on this page only.

Click the brush to see all themes for this site, including those saved for specific pages or directories. Use **Apply site-wide** to extend one to the whole site. Disabled themes stay disabled.

Your agent can also manage saved RightHand themes from any page on the same site.

> Merge my dark theme and header style from /whois into one theme for the whole site.

**Your agent’s theme changes take effect immediately.** Set tool permissions in your agent. RightHand doesn’t ask again, even for merges and deletions. When you use the trash button in the panel, RightHand asks you to confirm deletion.

<details>
<summary>Keep themes across reinstalls</summary>

If the brush menu shows **Update host**, run that command first. A compatible host automatically backs up saved themes to `~/.local/righthand/styles.json`. If a backup fails, your changes stay in the browser and RightHand retries when the host reconnects.

After a clean reinstall, connect the host to restore saved themes automatically, even if the extension ID changed. Browsers and profiles under the same OS account share one local backup. Existing profiles don’t sync with each other.

Uninstalling RightHand leaves the backup intact. Deleting a theme removes it from the next successful backup. RightHand keeps no older versions and can’t recover themes lost before the first backup.

</details>

<details>
<summary>Already use Stylus or Stylebot?</summary>

Open **CSS and export** (`</>`) on a preview or saved theme. Download `.css` for Stylebot or `.user.css` for Stylus.

With a compatible RightHand host connected, click **Open in Stylus** to install directly. Uncheck **Check for updates** and confirm within two minutes. Opening Stylus closes the preview.

You can export a saved theme with the agent off. It keeps its original scope. To use Stylus alone, turn off the RightHand copy after installation.

</details>

## Installation

### Chrome Web Store

Install [RightHand from the Chrome Web Store][chrome-web-store]. Open the extension and run the command shown in the panel once in the terminal where you use your agent. This installs the local host.

### Install from GitHub

Run this in the terminal where you use your agent. The [installer](install.sh) downloads both the extension and the local host from GitHub Releases. No npm or sudo required.

```sh
curl -fsSL --proto '=https' https://raw.githubusercontent.com/grigory51/RightHand/main/install.sh | sh
```

1. Open `chrome://extensions` in Google Chrome or `browser://extensions` in Yandex Browser.
2. Enable **Developer mode** and click **Load unpacked**.
3. Select `~/.local/righthand/extension`. Press **⌘⇧G** on macOS or **Ctrl+L** on Linux and paste the full path printed by the installer.

**To update** both the extension and the local host, run the same command and click **Reload** on the existing RightHand entry. No need to uninstall it. New agent tools require both updates.

If the brush menu shows **Update host**, run the command there. RightHand checks for the update when you return to the panel, or you can click **Check connection**. Your current session keeps running. New tools are available in your next session.

Requires macOS or Linux (glibc) on ARM64 or x64, your CLI agent on `PATH`, `curl`, `unzip`, `tar` and either `shasum` (macOS) or `sha256sum` (Linux).

### Install from ZIP

[Download RightHand.zip](https://github.com/grigory51/RightHand/releases/latest/download/RightHand.zip). Extract it to a permanent folder and select that folder with **Load unpacked**. Open RightHand and copy the command from the panel. Run it in the terminal where you use your agent, then return to the panel. RightHand connects automatically.

To update, extract the new ZIP into the same folder and click **Reload**. Moving the folder changes the extension ID. Load the new folder and run the command from its panel to reconnect. Only the most recently registered ID can use the host.

## Try it

Open a website, click RightHand, choose an agent and click **Start**. Ask “What’s this page about?” Or use the crosshair to select two passages, click **Done** and ask “How do these compare?”

![Illustrative demo of Codex in the RightHand side panel explaining an error in the build log on the left](docs/righthand.png)

**Your agent may send page content and theme CSS to its model provider.** Closing the panel keeps the session running. Click **End session** to stop the agent.

## Resume a session

Select **Resume** and choose the agent you used. If prompted, run the host update command from the panel in your terminal.

RightHand lists up to 100 recent saved sessions from its default workspaces under `~/.local/righthand/workspace/`. Search by ID or by the text shown for a session, usually its title or the start of your first prompt. Select a session to fill in its ID and working directory, then launch the agent.

For older conversations or other projects, enter the session ID yourself or leave the field blank to use the agent’s own controls.

- **Codex** searches all folders by default. Select **Last folder** or enter a path to narrow its search. Already in Codex? Enter `/resume` and press **→** to switch **Cwd** to **All** before typing a search.
- **Claude Code** and **Pi** open their session pickers. Press **Ctrl+A** in Claude Code or **Tab** in Pi to include other folders. Enter the original folder in RightHand if you need the same files.
- **OpenCode** continues the latest session in the folder you specify. Use `/sessions` to choose another or `opencode session list` to find an ID.

For Claude Code, Pi and OpenCode, RightHand suggests the folder where you last started a new session with that agent.

Your CLI restores the conversation if it saved one. RightHand reconnects the agent to your active tab. You’ll need to restart any interrupted commands.

## How it works

Chrome Native Messaging connects the extension to a local host. The host starts your CLI in a pseudoterminal and streams input and output to the panel. For a new session, choose the working directory or leave it blank for a fresh workspace.

RightHand’s **Model Context Protocol (MCP)** server gives Codex, Claude Code and OpenCode tools such as `read_page`, `get_selection` and `click`. Pi gets the same tools through a Pi extension, with names like `righthand_read_page` and `righthand_style_inspect`. They work with your active tab, including sites where you’re signed in.

`navigate` replaces the current page. `open_tab` opens a link in the background and keeps your current tab active. Only `list_tabs` and `switch_tab` need the **List and switch tabs** setting.

Theme tools work only with RightHand themes for the active site (same scheme, host and port). They cannot access themes in Stylus or Stylebot. New themes and merges default to `scope: "site"`. Use `scope: "page"` only on explicit request. It matches the current path regardless of query string or fragment.

- `style.list` and `style.inspect` show theme IDs, names, status, scope and URL, including rules for other paths on this site. `style.inspect` also reads element styles and dimensions. `style.get` returns the CSS by ID.
- `style.preview` applies a draft in this tab across reloads and navigation within its scope. `style.discard` removes it. Refinements and `style.save` keep the draft’s scope unless you specify another.
- `style.create` saves a new theme. To extend an existing theme, read its CSS with `style.get` and send the complete CSS to `style.update`, keeping rules for other paths. You can also rename the theme, toggle it or change its scope. Omitted fields stay unchanged. `style.delete` removes it.
- `style.merge` combines the selected themes’ CSS in saved order and replaces those themes with one theme.

The **WebMCP** badge shows how many tools the active page offers. Click it to see their names and descriptions without running them. Your agent can list tools and their parameters with `list_webmcp_tools` and run a tool with `call_webmcp_tool`. By default, RightHand asks before running a site tool. You can change this setting independently of click confirmations.

[Support](https://github.com/grigory51/RightHand/issues) · [Privacy policy](PRIVACY.md) · [Privacy policy (RU)](store/privacy.md)

[chrome-web-store]: https://chromewebstore.google.com/detail/righthand/hpjpdjbidmmfakecpckjopbgmioeglcl
