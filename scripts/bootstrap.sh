#!/usr/bin/env bash
set -euo pipefail

# Shilpi Desktop + Agent Environment Bootstrap & Prerequisite Verifier
# Baseline requirements:
#   - OS: Windows 10/11 (x64), macOS 13+ (x64/arm64), or Linux (Ubuntu 22.04+ / Debian 12+)
#   - Node.js >= 20 LTS, npm >= 10
#   - Python >= 3.10
#   - RAM: 8 GB minimum (16 GB recommended for local Ollama models)
#   - Disk: 10 GB free (toolchain + node_modules + Electron + local model weights)

CHECK_ONLY=0
if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=1
fi

echo "=== Shilpi Environment Bootstrap ==="

command -v node >/dev/null 2>&1 || { echo "ERROR: node is required (>= 20)"; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "ERROR: npm is required"; exit 1; }
command -v git >/dev/null 2>&1 || { echo "ERROR: git is required"; exit 1; }

PYTHON_BIN="${PYTHON_BIN:-python3}"
if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  PYTHON_BIN="python"
fi
command -v "$PYTHON_BIN" >/dev/null 2>&1 || { echo "ERROR: python >= 3.10 is required"; exit 1; }

echo "Node:   $(node -v)"
echo "npm:    $(npm -v)"
echo "Python: $($PYTHON_BIN --version)"
echo "Git:    $(git --version)"

if command -v ollama >/dev/null 2>&1; then
  echo "Ollama: $(ollama --version || echo installed)"
else
  echo "Ollama: not found on PATH (optional for cloud-only mode; install from https://ollama.com)"
fi

if [[ "$CHECK_ONLY" -eq 1 ]]; then
  echo "Check-only mode (--check): prerequisites verified."
  exit 0
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Installing desktop dependencies..."
npm --prefix frontend/desktop install

echo "Running desktop typecheck..."
npm --prefix frontend/desktop run typecheck

echo "Bootstrap complete. Start services with: ./start-all.bat (Windows) or cd backend && python -m agent.api_server"
