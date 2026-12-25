<h1 align="center">
  <img src="docs/images/sessiontobot-logo.svg" width="48" height="48" align="absmiddle" alt="">
  SessionToBot
</h1>

<p align="center"><strong>Resume coding sessions from DingTalk or Feishu.</strong></p>

<p align="center">
  <a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#why-sessiontobot">Why SessionToBot?</a> ·
  <a href="#preview">Preview</a> ·
  <a href="#download-and-install">Download</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#contributing-development-and-sources">Contributing</a> ·
  <a href="#license">License</a>
</p>

## Why SessionToBot?

You compared two rollout plans with Codex on your computer. On the way home, ask your DingTalk bot **“Which of those two plans is easier to roll back?”** It can answer using the discussion you already had. Back at your desk, pick up where you left off in the same Codex session.

- **Keep your working context.** The bot uses the session you selected, including its prior decisions, project directory and execution permissions. You don’t need to paste code or a transcript into your phone.
- **Give each task its own bot.** Connect a DingTalk release bot to a Codex review and a Feishu writing bot to a Claude Code editing session. Each bot has one destination.
- **Run it on one computer.** Start and stop the bridge from the tray and manage it in your default browser. DingTalk and Feishu use outbound connections. You don’t need a public server, domain or inbound port.

## Preview

The first screenshot shows Feishu setup with a demo QR code. The other three show a DingTalk release bot. All screenshots use simulated data. Select an image to enlarge it.

|                                                      ① Scan to add a Feishu bot                                                      |                                     ② Select an agent and check the project and session                                      |
| :----------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------: |
| [![Feishu QR code with a prompt to confirm authorization on your phone](docs/images/create-robot.png)](docs/images/create-robot.png) |   [![A rollout review selected in the Codex session list](docs/images/select-session.png)](docs/images/select-session.png)   |
|                                              **③ Test the connection before starting**                                               |                                        **④ Start the bridge and check the exchange**                                         |
|     [![Connection test passed while the bridge is stopped](docs/images/check-connection.png)](docs/images/check-connection.png)      | [![Connected bot with a question and reply about rollbacks](docs/images/robot-messages.png)](docs/images/robot-messages.png) |

## Download and install

**[Latest stable release](https://github.com/baiyea/session-to-bot/releases/latest)** · [All releases and checksums](https://github.com/baiyea/session-to-bot/releases)

Under **Assets**, choose a file ending in the suffix below. Use its companion `.sha256` file to verify the download.

| Platform                | File suffix           | Installation                                                                |
| ----------------------- | --------------------- | --------------------------------------------------------------------------- |
| macOS · Apple silicon   | `darwin-arm64.dmg`    | Open the DMG, drag `SessionToBot.app` to Applications and launch it there.  |
| Windows x64 · Installer | `win32-x64-Setup.exe` | Run the installer and launch SessionToBot from the Start menu.              |
| Windows x64 · Portable  | `win32-x64.zip`       | Extract the entire archive to a writable folder and run `SessionToBot.exe`. |

**The desktop client includes the local server.** The management page listens only on `127.0.0.1`. Keep your computer awake, online and running SessionToBot. Prepare one of the following agents on that computer.

- **Codex** — You can bind a session whose status is unknown. Before exchanging messages, open the original session in the official Desktop app, keep it open and ensure the session is free.
- **Claude Code** — Install and sign in to the Claude Code CLI. Keep the original project folder in place and the target session idle.

> This page covers the interface and `stb` CLI introduced in 0.2.0. For v0.1.3, see the [matching guide in Chinese](https://github.com/baiyea/session-to-bot/blob/v0.1.3/README.md). When switching to the new format, quit the old client, install manually and start with an empty data directory. Old settings, credentials and history are not imported. Only one instance should connect to a bot at a time.

## Quick start

1. **Open the management page.** On macOS, double-click SessionToBot to start the bridge and open the page in your default browser. Double-clicking the running app opens the page again and leaves a manually stopped bridge off. You can also choose **打开管理后台** from the menu bar or Windows system tray.
2. **Add one bot.** For [DingTalk](src/channels/dingtalk/AGENTS.md), enter the App Key and App Secret, enable the bot, Stream and message sending permissions, then publish. To add a [Feishu](src/channels/feishu/AGENTS.md) app, scan the QR code or open the authorization page, enable the bot, subscribe to `im.message.receive_v1` over a persistent connection and complete your organization’s approval process. Editing and reauthorizing existing Feishu apps are currently unavailable.
3. **Bind an existing session.** Open Codex or Claude in the sidebar, select the original session and click **绑定已有机器人**. Check the session ID, folder and shared permissions, select an available bot and click **确认绑定**.
4. **Send a message.** If the bridge is stopped, click **启动桥接** in the status menu at the top right. Wait for **已连接**. Send “Reply only with OK” in a direct message. For DingTalk or Feishu, you can also add the bot to a group and @mention it with the same request. Look for `OK` in that chat.

> **Check who can message the bot before binding.** On DingTalk and Feishu, direct and group chats share the original session’s context and local execution permissions. Group members can read group replies. On WeChat, only the account that scans the code can use the session and its local execution permissions in a direct text chat.

## Features

| Feature              | What it does                                                                                                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing sessions    | Search by title, folder or ID. Codex checks Desktop ownership and matches the result to the submitted turn. Claude Code resumes in the original directory.                                                |
| One-to-one binding   | Each bot maps to one session and vice versa. Unbind before switching. An old task’s result cannot be routed to a new binding.                                                                             |
| Replies in context   | DingTalk replies to the original sender or group. Feishu replies to the original message and preserves the thread.                                                                                        |
| Independent controls | Opening the page, browsing sessions and testing a connection do not start the bridge. Only bound bots receive messages. **停止桥接** disconnects bots. **退出** also closes the local server.             |
| Local history        | Recent messages and the read-only conversation cover the current binding. Use **更多操作** → **机器人历史** to view earlier messages after unbinding.                                                                                                                 |
| Optional WeChat      | Set `SESSION_TO_BOT_WEIXIN=1` before starting the backend. Scan with your own account. Only text in direct chats with that account is supported. See [WeChat limitations](src/channels/weixin/AGENTS.md). |
| CLI and updates      | Use `stb` for JSON status, bindings and bridge controls. The tray checks for updates and verifies full packages.                                                                                          |

<details>
<summary>Local data and troubleshooting</summary>

- The default data directory is `~/.session-to-bot/`. Override it with `SESSION_TO_BOT_HOME`. The file `.session-to-bot.config.json` stores bot credentials **in plain text**. Restrict access to your OS account and keep the directory out of shared or synced folders.
- History in `channels/<platform>/<bot digest>/<chat digest>.jsonl` does not expire automatically. A failed history write does not stop the bridge. Verify delivery in the original chat.
- Duplicate events can run the same task more than once. Concurrent replies may arrive out of order. A failed or uncertain send stops further parts without automatic retries. In-flight tasks are not recovered on exit.
- A DingTalk bot bound to Codex acknowledges the message in the original chat. If the turn remains unfinished 10 seconds after Desktop accepts the message, the bot sends one progress summary or says it is still monitoring. It reports confirmed failures and interruptions as soon as it detects them.
- If a bot fails to connect, check credentials, permissions and publication scope. With the bridge running, choose **重试所有失败的连接** in the top-right menu or run `stb start`. Connections that are already reconnecting continue their automatic recovery.
- If the session list fails to load, choose **重试**. After a failed refresh, the page labels the last successfully loaded list and keeps your search and selection. If a selected bot is removed in another window, the page keeps your search and prompts you to choose again.
- Back up a damaged configuration before checking its format and permissions.

</details>

<details>
<summary>Updates and recovery</summary>

The tray checks GitHub Releases on startup and every six hours. If fetching the version index fails, it retries once via `https://gh-proxy.com/`. Failed checks or signature verification leave only the current version visible.

When an update appears, wait for messages, authorization and configuration writes to finish, then choose **立即更新**. The client verifies a cached package or downloads one from GitHub and checks its size and SHA-256. Messaging remains available during download. A failed download or verification leaves the old version running without an automatic retry.

The installer restarts the app and retains settings and history. After an interruption, reopen the tray or sign in to your computer again. After an update or rollback, click **启动桥接** or run `stb start`. On Windows portable installations, check personal files in the old folder when prompted.

</details>

<details>
<summary>CLI examples</summary>

Use `.\stb.cmd` from the Windows installation directory, `Contents/Resources/app/bin/stb` inside the macOS app bundle or `node dist/cli/main.js` after building from source. Substitute that command for `stb` below. Choose commands as needed and replace `R1` and `S1` with real bot and session IDs.

```sh
stb --version
stb status --json
stb channel list --json
stb agents list
stb agents session list --agent codex
stb agents session show --agent codex --session S1
stb channel robot add --platform dingtalk
stb channel robot list
stb channel robot show --robot R1
stb channel robot test --robot R1
stb channel bind --robot R1 --agent codex --session S1
stb channel binding list
stb start
stb channel message list --robot R1 --limit 50 --json
stb stop
stb channel unbind --robot R1
stb daemon shutdown
```

Use `stb channel robot add --platform dingtalk --config ./robot.json` to load a private file such as `{"appKey":"example","appSecret":"example-only","name":"Release bot"}`. Keep secrets out of command lines and version control. Use `stb channel robot update --robot R1 --platform dingtalk` for the same account only. Removing a bot with `stb channel robot remove --robot R1` also removes its binding. To paginate, pass the JSON-serialized `nextCursor` object to `--before`.

</details>

## Contributing, development and sources

Share use cases or report bugs in [Issues](https://github.com/baiyea/session-to-bot/issues). Include OS, app and agent versions, steps to reproduce and redacted errors. Keep secrets, authorization QR codes and private conversations out of reports.

SessionToBot is an independent open-source project. [Channel adapters](src/channels/) receive messages and send replies. [Agent adapters](src/agents/) resume sessions through the App Server bundled with Codex Desktop or the Claude Code CLI. See [package.json](package.json) and [pnpm-lock.yaml](pnpm-lock.yaml) for dependencies and versions.

### Run and package from source

Use the Node.js 24 version in [.node-version](.node-version) and pnpm 10.31.0. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run build:node
pnpm run build:web
pnpm run tray
```

On macOS, install Xcode Command Line Tools and run `pnpm run dist:mac` to build a DMG for the host architecture. On Windows x64, `pnpm run dist:win:setup` builds the installer and ZIP. Use `pnpm run dist:win` for the ZIP alone. Packages and checksums are written to `release/`.

### Notarized macOS DMG

Install your team's [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates) and matching private key in Keychain. Set `APPLE_ID`, `APPLE_TEAM_ID` and `APPLE_APP_SPECIFIC_PASSWORD` in the root `.env` or the environment. Environment variables take precedence. For multiple matching identities, set `APPLE_SIGNING_IDENTITY` to the SHA-1 fingerprint shown by `security find-identity -v -p codesigning`.

Run `pnpm run dist:mac:notarized` to sign the app and DMG, submit to Apple, staple the ticket and check the image with Gatekeeper. The verified DMG and its SHA-256 file go to `release-notarized/`. If interrupted after submission or after the 30-minute wait limit, keep the submission directory and run `pnpm run dist:mac:notarized --resume <submission-id>` with the same version and architecture.

Before opening a pull request, read the [developer guide](AGENTS.md) and [contribution workflow](docs/github-pr.md). See the [initial verification](docs/verification/stb-first.md) and [update checks](docs/verification/github-release-update.md) for test coverage.

## License

[MIT License](LICENSE). Copyright © 2026 德高. Retain the copyright and license notices when redistributing. Desktop packages include the Node.js license in `LICENSE-Node`.
