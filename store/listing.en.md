# RightHand

Publisher — RightHand

## Short description

Your go-to agent, right in your browser

## Detailed description

RightHand opens your coding agent’s terminal in a Chrome side panel or popup. Ask it to find the cause of an error in a build log, compare selected passages in the documentation, or follow a link. The agent works with the page you already have open, including sites where you’re signed in.

You’ll need macOS or Linux, the separately installed RightHand native host, Node.js 22.14 or later with npm, and at least one configured CLI agent: Codex, Claude Code, Pi, or OpenCode. Your model provider may require an account or charge for usage.

Choose an agent and start a session. Enter a project directory or leave the field blank to create a separate workspace. You can close the panel and return to the same session later. RightHand uses English by default and switches to Russian when your browser’s interface language is Russian.

The agent can read text and inspect elements on the active page. RightHand tracks the active tab’s title and URL so that when you switch tabs or windows, the next request uses the new page. Highlight text and choose Ask RightHand, or select several elements on the page. Click an element again to deselect it. Press Enter or choose Done to save your selection. Press Esc to cancel.

Screenshots and access to other tabs in the same window are off by default. RightHand asks before the agent clicks an element or invokes a site’s WebMCP tool. You can turn off each confirmation independently. Navigation to a URL happens immediately. Granting DevTools access lets the agent read console and network events and run JavaScript on the page for 15 minutes.

Your local agent receives your prompts, page content, screenshots, and tool results. Depending on your configuration, it may send this data to a model provider or other connected services. Keep this in mind when working with private sites or personal information. To stop the agent, end the session in the panel.
