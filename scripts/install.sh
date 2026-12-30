#!/usr/bin/env bash
set -euo pipefail

APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$REPO_ROOT/mod/herdr-mod-panel"
MODS_DIR="$APP_HOME/mods"
DEST="$MODS_DIR/herdr-mod-panel"

if [[ ! -d "$SOURCE" ]]; then
  echo "Mod source not found: $SOURCE" >&2
  exit 1
fi

mkdir -p "$MODS_DIR"

if [[ -L "$DEST" ]]; then
  if [[ "${1:-}" == "--force" ]]; then
    rm "$DEST"
  else
    echo "Already linked: $DEST -> $(readlink "$DEST")"
    exit 0
  fi
elif [[ -e "$DEST" ]]; then
  echo "Destination already exists and is not a symlink: $DEST" >&2
  exit 1
fi

ln -s "$SOURCE" "$DEST"
echo "Linked: $DEST -> $SOURCE"
echo "Done! Open the Herdr command palette and run 'Mod Panel: Open Mod Manager'."
