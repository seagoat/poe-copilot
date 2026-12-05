#!/usr/bin/env bash
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="$REPO_ROOT/plugin"
TARGET_DIR="${HOME}/.gemini/config/plugins/poe-copilot"

echo "[poe-copilot] Installing Antigravity plugin to $TARGET_DIR ..."
rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"
cp -R "$SOURCE_DIR/." "$TARGET_DIR/"
echo "[poe-copilot] Plugin installed."
