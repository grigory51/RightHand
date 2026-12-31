# ![RightHand — Your go-to agent, right in your browser](docs/righthand-banner.png)

[![Latest release](https://img.shields.io/github/v/release/grigory51/RightHand?label=release)](https://github.com/grigory51/RightHand/releases/latest)
[![CI and Release](https://github.com/grigory51/RightHand/actions/workflows/ci.yml/badge.svg)](https://github.com/grigory51/RightHand/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-ffc15c)](LICENSE)
![macOS and Linux](https://img.shields.io/badge/macOS_%C2%B7_Linux-343b44)
![Chrome and Yandex Browser](https://img.shields.io/badge/Chrome_%C2%B7_Yandex_Browser-24776c)

RightHand launches **Codex, Claude Code, Pi or OpenCode** from your computer and opens the agent’s **native terminal UI (TUI)** in the browser’s side panel. You keep your login, settings, commands and shortcuts. No extra chat interface to learn.

Ask about the page, compare selected passages or follow a link. When you switch tabs, your agent follows you. Each tab keeps its own selections until you navigate away or end the session.

[Install RightHand](#installation) · [Try it](#try-it) · [How it works](#how-it-works)

## Give a site the dark mode it’s missing

Open your favorite blog and tell your agent what you’d change.

> Give this blog a dark theme. Hide the sidebar, make the text bigger and keep the links blue.

| Before | After |
| :---: | :---: |
| ![Daybook with a light background, small text and a sidebar](docs/theme-before.png) | ![The same article in RightHand’s dark preview, with larger text, blue links and no sidebar](docs/theme-after.png) |

Your agent writes the CSS. RightHand previews it on the page you’re reading, in this tab only. Switch between **Before** and **After**, or ask for another change like “Make the background a little warmer.”

With **After** selected, click **Save** once. The theme applies across the site in your browser, even after you close the agent. Use the brush in the toolbar to turn it off or delete it.

<details>
<summary>Already use Stylus or Stylebot?</summary>

Open **CSS and export** (`</>`) on a preview or saved theme. Download `.css` for Stylebot or `.user.css` for Stylus.

With a compatible RightHand host connected, click **Open in Stylus** to install directly. Uncheck **Check for updates** and confirm within two minutes. Opening Stylus closes the preview.

You can export a saved theme with the agent off. It keeps its original scope. To use Stylus alone, turn off the RightHand copy after installation.

</details>

## Installation

Run this in the terminal where you use your agent. The [installer](install.sh) downloads both the extension and the local host from GitHub Releases. No npm or sudo required.

```sh
curl -fsSL --proto '=https' https://raw.githubusercontent.com/grigory51/RightHand/main/install.sh | sh
```

1. Open `chrome://extensions` in Google Chrome or `browser://extensions` in Yandex Browser.
2. Enable **Developer mode** and click **Load unpacked**.
3. Select `~/.local/righthand/extension`. Press **⌘⇧G** on macOS or **Ctrl+L** on Linux and paste the full path printed by the installer.

**To update** both the extension and the local host, run the same command and click **Reload** on RightHand. New agent tools require both updates.

Requires macOS or Linux (glibc) on ARM64 or x64, your CLI agent on `PATH`, `curl`, `unzip`, `tar` and either `shasum` (macOS) or `sha256sum` (Linux).

### Install from ZIP

[Download RightHand.zip](https://github.com/grigory51/RightHand/releases/latest/download/RightHand.zip). Extract it to a permanent folder and select that folder with **Load unpacked**. Open RightHand and copy the command from the panel. Run it in the terminal where you use your agent, then return to the panel. RightHand connects automatically.

Moving the folder changes the extension ID. Load the new folder and run the command from its panel to reconnect. Only the most recently registered ID can use the host.

## Try it

Open a website, click RightHand, choose an agent and click **Start**. Ask “What’s this page about?” Or use the crosshair to select two passages, click **Done** and ask “How do these compare?”

![Illustrative demo of Codex in the RightHand side panel explaining an error in the build log on the left](docs/righthand.png)

**Your agent may send page content to its model provider.** Closing the panel keeps the session running. Click **End session** to stop the agent.

## How it works

Chrome Native Messaging connects the extension to a local host. The host starts your CLI in a pseudoterminal and streams input and output to the panel. You choose the working directory or leave it blank for a fresh workspace.

RightHand’s **Model Context Protocol (MCP)** server gives Codex, Claude Code and OpenCode tools such as `read_page`, `get_selection` and `click`. Pi gets the same tools through a Pi extension, with names like `righthand_read_page` and `righthand_style_inspect`. They work with your active tab, including sites where you’re signed in.

`navigate` replaces the current page. `open_tab` opens a link in the background and keeps your current tab active. Only `list_tabs` and `switch_tab` need the **List and switch tabs** setting.

`style.inspect` reads element styles and dimensions. `style.preview` applies a draft to the current tab across reloads and same-site navigation. `style.discard` removes it. `style.save` asks you to click **Save** in the panel. RightHand stores the theme in your browser profile and applies it to pages with the same scheme, host and port.

The **WebMCP** badge shows how many tools the active page offers. Click it to see their names and descriptions without running them. Your agent can list tools and their parameters with `list_webmcp_tools` and run a tool with `call_webmcp_tool`. By default, RightHand asks before running a site tool. You can change this setting independently of click confirmations.

[Support](https://github.com/grigory51/RightHand/issues) · [Privacy policy](PRIVACY.md) · [Privacy policy (RU)](store/privacy.md)
