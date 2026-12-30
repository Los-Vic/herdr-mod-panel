# herdr-mod-panel

A management panel mod for [Herdr](https://herdr.dev) that lets you inspect, install, unlink/delete, update, check, and locate mods — plus switch layouts and edit personal layout mod references (such as `td.json`) directly from Herdr.

## Features

- **Mod Inventory & Classification**
  - Automatically separates **Linked (Git/Symlink)**, **Local**, and **Shipped** mods via `installed.json`.
  - Displays Git branch, remote, latest commit, dirty file count, and ahead/behind counts.
  - Surfaces errors from `herdr-app status`, invalid `mod.json`, and broken symlinks.
- **Add / Install Mods**
  - **Install from Git URL**: clones into `~/code/herdr-mods/<repo>` (configurable in Settings), auto-discovers `mod.json` / `main.js` / `link.js` in repo root, `mod/*`, or `mods/*`, and links into `~/.config/herdr-app/mods/`.
  - **Link Local Folder**: pick an existing directory with native folder picker and link via symlink (with automatic NTFS Junction fallback on Windows without admin privileges).
  - **New Blank Mod**: scaffold a starter `mod.json` + `main.js` following Herdr conventions (`checking()` guard, theme colors, palette entry).
  - **Clone Shipped Mods**: duplicate built-in Herdr mods safely via `mod.clone`.
- **Remove / Unlink Safely**
  - Warns if any personal layout still references the mod before removal.
  - Linked mods default to **unlink only** (keeping source files intact), with an explicit opt-in toggle to delete the source folder.
  - Shipped mods are protected against deletion.
- **Update & Validate**
  - Single-mod or **Fetch All** Git fetch + safe `git pull --ff-only` (blocked if working tree is dirty).
  - One-click `herdr-app check` with inline diagnostic output.
- **Locate & Quick Jump**
  - Open source folder or reveal symlink in Explorer / Finder / file manager.
  - Launch a Herdr terminal tab in the mod directory, open `main.js` / `mod.json`, or copy paths.
- **Layouts & Personal Mod Reference Editor**
  - One-click layout switching (`layout.switch`) and layout cloning (`layout.clone`).
  - Inspect and edit mod references (`block`, `pane_header`, `link_handlers`, `terminal_menu`, `toast`) in personal layouts like `td.json`: add a mod block to any stack/row/column container, replace a slot's mod, or remove unused blocks.

## Installation

### Windows (PowerShell)

```powershell
git clone https://github.com/Los-Vic/herdr-mod-panel.git ~/code/herdr-mod-panel
cd ~/code/herdr-mod-panel
.\scripts\install.ps1
```

### macOS / Linux

```bash
git clone https://github.com/Los-Vic/herdr-mod-panel.git ~/code/herdr-mod-panel
cd ~/code/herdr-mod-panel
./scripts/install.sh
```

## Usage

Open the Herdr command palette and run:

- **`Mod Panel: Open Mod Manager`** — opens as a centered dialog overlay (`mod.open`)
- **`Mod Panel: Open in Tab`** — opens as a full tab (`tab.new`)

Or bind a shortcut in `~/.config/herdr-app/keys.json`, or trigger from CLI:

```sh
herdr-app do mod.open '{"name":"herdr-mod-panel"}'
```

## License

MIT
