# RightHand

**Your local coding agent, right in your browser.**

[![Latest release](https://img.shields.io/github/v/release/grigory51/RightHand?label=release)](https://github.com/grigory51/RightHand/releases/latest)
[![Build](https://github.com/grigory51/RightHand/actions/workflows/chrome-web-store.yml/badge.svg)](https://github.com/grigory51/RightHand/actions/workflows/chrome-web-store.yml)
![macOS and Linux](https://img.shields.io/badge/macOS_%C2%B7_Linux-343b44)
![Chrome and Yandex Browser](https://img.shields.io/badge/Chrome_%C2%B7_Yandex_Browser-24776c)

RightHand launches **Codex, Claude Code, Pi or OpenCode** from your computer and opens the agent’s **native terminal UI (TUI)** in the browser’s side panel. You keep your login, settings, commands and shortcuts. No extra chat interface to learn.

Ask about the page, compare selected passages or follow a link. When you switch tabs, your agent follows you.

![Illustrative demo of Codex in the RightHand side panel explaining an error in the build log on the left](docs/righthand.png)

## Installation

RightHand supports macOS and Linux (glibc) on x64 and ARM64. Make sure your agent (`codex`, `claude`, `pi` or `opencode`) is configured and on your terminal's `PATH`.

1. Install RightHand from the **Chrome Web Store** when available, or [load the GitHub release](#install-from-github).
2. Open RightHand. If prompted, copy the command from the panel and run it in the terminal where you use your agent.
3. Return to the panel. RightHand checks the connection automatically. You can also click **Check connection**.

The command installs the local host and its own copy of Node.js in `~/.local/righthand/host`. It requires no source checkout, npm or sudo. The browser starts the host automatically.

### Install from GitHub

[Download RightHand.zip](https://github.com/grigory51/RightHand/releases/latest/download/RightHand.zip) and extract it to a permanent folder. Open `chrome://extensions` or `browser://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`. Continue with step 2 above.

Keep the same folder when updating. Loading the extension from a different folder changes its ID. Run the new command from the panel to reconnect. Only the most recently registered ID can access the host in Chrome and Yandex Browser.

## Try it

Open a website, click RightHand, choose an agent and click **Start**. Ask “What’s this page about?” Or use the crosshair to select two passages, click **Done** and ask “How do these compare?”

**Your agent may send page content to its model provider.** Closing the panel keeps the session running. Click **End session** to stop the agent.

## How it works

Chrome Native Messaging connects the extension to a local host. The host starts your CLI in a pseudoterminal and streams input and output to the panel. You choose the working directory or leave it blank for a fresh workspace.

RightHand’s **Model Context Protocol (MCP)** server gives Codex, Claude Code and OpenCode tools such as `read_page`, `get_selection` and `click`. Pi gets the same tools through a Pi extension. They work with your active tab, including sites where you’re signed in.

On sites that support **WebMCP**, your agent can discover the site's tools with `list_webmcp_tools` and run them with `call_webmcp_tool`. By default, RightHand asks before each WebMCP call. You can change this setting independently of click confirmations.

[Support](https://github.com/grigory51/RightHand/issues) · [Privacy policy](PRIVACY.md) · [Privacy policy (RU)](store/privacy.md)
