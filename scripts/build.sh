#!/usr/bin/env bash
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
echo "[poe-copilot] Building core, ui, and server..."
pnpm build
echo "[poe-copilot] Running unit tests..."
pnpm test
echo "[poe-copilot] Done."
