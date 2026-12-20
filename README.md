<p align="center">
  <img src="assets/icon.png" alt="Autonomous logo" width="120" height="120">
</p>

<h1 align="center">Autonomous</h1>

<p align="center">
  A desktop AI agent that chats with the model of your choice, works inside your project folders, and can drive your computer and your n8n workflows.
</p>

---

## What is Autonomous?

Autonomous is a cross-platform desktop app (Electron) that talks to any OpenAI-compatible chat API. You bring your own model, and an API key when the provider needs one. Out of the box it ships presets for Ollama, OpenAI, and Anthropic (through its OpenAI-compatible endpoint), and a *Custom* option for anything else, such as a local server.

Everything stays on your machine: chats are stored in a local SQLite database, and API keys never leave the app except in requests to the endpoint you configured.

## Features

- **Chat with streaming.** Responses stream token by token, with a stop button, per-chat history and a context meter.
- **Work mode.** Pick a working folder for a chat and the model can work with the files in it, staying inside that folder.
- **Permission levels.** Every chat has its own level:
  - **Ask:** every write or command needs your approval.
  - **Auto-edit:** file edits inside the working folder are allowed; commands, computer use and n8n changes still ask.
  - **Full access:** nothing asks. Use it only for work you trust.
- **Agent browser.** Built-in persistent browser that runs quietly in the background without touching your desktop, remembers logins, and can search your Chrome history. Open it anytime from the browser panel on the right side of the window to watch or sign in.
- **MCP servers.** Connect Model Context Protocol servers (stdio or HTTP) from Settings → Integrations, or import them from Claude Desktop / Cursor JSON, to give the assistant their tools. MCP tool use follows the chat's access level.
- **Terminal tab.** The right panel also has a persistent Terminal tab (PowerShell on Windows, your login shell on macOS/Linux) that both you and the assistant can use, following the chat's access level.
- **Computer use (Windows, macOS, Linux).** Turn on *Computer use* in Settings and the model can see the screen and use the mouse and keyboard for you. A small always-on-top pill shows what the agent is doing and has a Stop button. Actions that change things ask for approval first (unless the chat has Full access).
- **n8n integration.** Connect your n8n instance in Settings and manage your workflows from the **Workflows** view, or let the model help you review and edit them. The n8n API key is stored encrypted on your machine.
- **Internationalisation.** English and Persian (Farsi).

> On macOS, allow Autonomous under System Settings > Privacy & Security > Accessibility (and Screen Recording for screenshots). On Linux, install xdotool (X11) or ydotool (Wayland), plus python3 and python3-pyatspi for reading the screen.

## Tech stack

| Area | Technology |
| --- | --- |
| Shell | Electron 35, Electron Forge 8 |
| UI | React 19, TypeScript, Tailwind CSS 3, Lucide icons |
| State | zustand |
| Storage | better-sqlite3 + Drizzle ORM (SQL migrations in `drizzle/`) |
| i18n | i18next / react-i18next (en, fa) |
| Build | Vite 6 via the Forge Vite plugin |
| Packaging | Squirrel, Inno Setup, DMG, ZIP, deb, rpm |

## Requirements

- **Node.js 24** (or a recent LTS) and **Yarn 4** (`corepack enable` picks the right version from `package.json`).
- Git.
- No compiler is needed: better-sqlite3 ships prebuilt binaries for Windows, macOS and Linux (x64 and arm64).
- To build installers: see [Building](#building-installers) for the per-OS tools.

## Setup

```bash
git clone https://github.com/desmond4elf/Autonomous.git
cd Autonomous
corepack enable
yarn install
yarn start
```

On first launch open **Settings**, choose a provider preset (or Custom), enter the API key if that provider needs one, pick a model, and start chatting. Ollama can run with an empty API key, and **Use API key** can be turned off when a server does not need one.

## Scripts

| Command | What it does |
| --- | --- |
| `yarn start` | Run the app in development with hot reload. |
| `yarn package` | Build an unpacked app for the current OS into `out/`. |
| `yarn make` | Build the distributables for the current OS into `out/make/`. |
| `yarn installer` | Windows only: package the app and build the Inno Setup installer in `out/installer/`. |
| `yarn typecheck` | Type-check the whole project (`tsc --noEmit`). |

## Building installers

Installers are built **on the OS they target**; Electron Forge does not cross-compile them.

### Windows

- `yarn make` creates the Squirrel installer: `out/make/squirrel.windows/x64/Autonomous-<version>-Squirrel-Setup.exe`.
- `yarn installer` creates a classic wizard installer with [Inno Setup 6](https://jrsoftware.org/isinfo.php): `out/installer/Autonomous-Setup-<version>.exe`. Install Inno Setup with:

  ```powershell
  winget install JRSoftware.InnoSetup
  ```

### macOS

Run `yarn make` on a Mac. You get a DMG and a ZIP in `out/make/` (`Autonomous-<version>-arm64.dmg` on Apple silicon, `-x64.dmg` on Intel). Build on each architecture you want to ship.

### Linux

Run `yarn make` on Linux. You get a ZIP, a `.deb` and an `.rpm`. The packaging tools must be installed:

```bash
sudo apt-get install -y rpm fakeroot dpkg   # Debian / Ubuntu
```

## Release

Every push to `main` builds all platforms on GitHub Actions and attaches the installers to a GitHub Release (`.github/workflows/release.yml`). There are no tags to create by hand, and pushes that only change `.md` files are skipped.

1. Bump `version` in `package.json` (for example `1.0.1`).
2. Commit and run `git push origin main`.
3. The workflow builds Windows (Squirrel and Inno Setup), macOS (Apple silicon and Intel) and Linux (zip, deb, rpm), then publishes the release `v<version>` with generated notes. If the version was not bumped, the existing release for that version gets its files replaced. Versions with a hyphen (for example `1.1.0-beta.1`) are marked as pre-releases.

You can also start the workflow by hand from the **Actions** tab.

## Updates

Autonomous checks the latest GitHub Release at startup (after a short delay) and every 6 hours, and compares its version with the app's `version` in `package.json`. Settings > Updates shows the current version, an *Automatically check for updates* switch, a **Check now** button and the status.

- **Windows (Inno Setup install):** the matching `Autonomous-Setup-<version>.exe` is downloaded in the background; **Restart to update** runs it silently (same install mode as before) and the app starts again.
- **Windows (Squirrel install):** Electron's `autoUpdater` with `update.electronjs.org`.
- **macOS and Linux:** the app shows that a new version exists and **Download** opens it in your browser (the macOS build is unsigned and deb/rpm need root, so it cannot replace itself).
- Nothing happens in development (`yarn start`).

**Every release needs a bumped `version` in `package.json`.** The release tag is `v<version>` and the updater compares versions, so a release that reuses an old version is never offered as an update.

### macOS: unsigned builds and Gatekeeper

The macOS builds are **not signed or notarized**, so Gatekeeper will say the app is from an unidentified developer or "damaged". To open it anyway:

- Right-click the app, choose **Open**, then **Open** again; or
- Remove the quarantine flag: `xattr -cr /Applications/Autonomous.app`.

To ship signed builds, add an Apple Developer ID certificate and notarization credentials as repository secrets, configure `osxSign` / `osxNotarize` in `forge.config.ts`, and uncomment the placeholder environment variables in the workflow's *Make* step.

## Where your data is stored

Chats, settings and the n8n connection live in Electron's per-user data folder:

| OS | Folder |
| --- | --- |
| Windows | `%APPDATA%\Autonomous` |
| macOS | `~/Library/Application Support/Autonomous` |
| Linux | `~/.config/Autonomous` |

The chat database is `autonomous.db` in that folder. The n8n API key is stored encrypted there (using the OS keychain through Electron safeStorage) and is never logged. Delete the folder to reset the app.

## Project structure

```text
assets/        App icons (png, ico, icns)
drizzle/       SQL migrations for the local database
electron/      Main process
src/           React UI
installer/     Inno Setup script
scripts/       build-installer.cjs (runs Inno Setup)
splash/        Splash window
forge.config.ts  Electron Forge packaging config
.github/workflows/release.yml   Release automation
```

## Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- **Committers and reviewers:** project maintainers ([desmond4elf](https://github.com/desmond4elf)).
- **Approvers:** project maintainers ([desmond4elf](https://github.com/desmond4elf)).

**Privacy:** This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Autonomous sends chat requests only to the AI API endpoint you configure, connects to your n8n instance only if you configure one, and checks GitHub Releases for updates. See [PRIVACY.md](PRIVACY.md).

## License

Released under the [MIT License](LICENSE).
