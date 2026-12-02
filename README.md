# Shilpi (Neural AI Agent)

Local-first AI-native desktop IDE, coding agent daemon, trading workbench, workflow studio, CLI, SDKs, and external editor ACP companion powered by Electron, React, Monaco, FastAPI, and Ollama / BYOK LLM providers.

## Key Capabilities
- **AI-Native Code IDE**: Monaco editor with TypeScript/stdio LSP intelligence, Node/Python DAP debugging, 3-way merge conflict resolution, multi-root `.code-workspace` & Dev Container / WSL / SSH workspace support, `.ipynb` interactive notebooks, OSC 633/133 terminal shell integration & task runner, customizable keybindings, IDE profiles, localization & accessibility toggles, `@`-mentions, `/slash` commands, turn checkpoints, inline `Ctrl+K` edits, debounced FIM autocomplete, chat search/fork, extension theme conversion, and Open VSX + `.vsix` sideloading.
- **Autonomous Coding & Agent Orchestration**: Planning mode & artifacts with inline review comments, parallel Git worktree subagents with PR creation & OS notifications, token/cost telemetry, `.agents` rules/skills/knowledge engine, lifecycle hooks (`PreToolUse`, `PostToolUse`, `OnStop`, `OnError`), Ed25519-signed plugin registry, and cron scheduler.
- **Embedded Browser Subagent & MCP/ACP**: Visible embedded Chromium/CDP guest view with domain allowlists, untrusted web content fencing, instant takeover/stop, stdio/SSE MCP client, and stdio ACP agent server (`python -m agent.acp_server`) + [vscode-shilpi-acp](extensions/vscode-shilpi-acp/README.md).
- **Security & Enterprise Governance**: OS keyring secret vault, execution presets, Sandbox Network-Off mode, prompt-injection guard, tamper-evident SHA-256 audit log (JSON/NDJSON/CSV export), admin `managed-policy.json` locks, OIDC/SSO domain policy, and data retention sweeps.
- **Standalone Interfaces**: Headless/REPL CLI (`cli/shilpi.mjs`, `agent/cli.py`), Python/TypeScript SDKs (`sdk/python/shilpi_sdk.py`, `sdk/typescript/shilpiSdk.ts`), and paired Remote Control web UI.

## Environment Bootstrap & Running
1. Verify prerequisites:
   - Windows: `powershell -ExecutionPolicy Bypass -File scripts/bootstrap.ps1`
   - macOS / Linux: `bash scripts/bootstrap.sh`
2. Start backend + desktop app (Windows):
   - Fresh startup: `.\start-all.bat`
   - Safe restart (keeps Ollama warm unless `/all` is passed): `.\force-restart.bat`
3. Verify tests & inventories:
   - `npm --prefix desktop run typecheck`
   - `npm --prefix desktop test` (offline unit suites across Phases A–O)
   - `npm --prefix desktop run test:live` (full live LSP/DAP + unit suites across Phases A–O)
   - `node desktop/scripts/generate-inventories.mjs --verify`
   - `node scripts/demo.mjs` (offline parity smoke demo; pass `--live` when backend `:8000` is running)

## Architecture & Parity Documentation
- [Parity Matrix & Live Source Inventories](docs/PARITY.md) ([IPC](docs/IPC_INVENTORY.csv), [Settings](docs/SETTINGS_INVENTORY.csv), [Commands](docs/COMMANDS_INVENTORY.csv), [Contributions](docs/CONTRIBUTIONS_INVENTORY.csv), [UI](docs/UI_INVENTORY.md))
- [Feature & Subsystem Architecture](docs/PARITY_AND_ARCHITECTURE.md)
- [Design Decisions & Open Alternatives](docs/DECISIONS.md)

## Known Non-Goals
Shilpi deliberately excludes closed proprietary services and trademarks in favor of open, local-first alternatives:
- **No Microsoft Marketplace or MS-proprietary extensions** — uses **Open VSX** and local `.vsix` sideloading.
- **No GitHub Copilot or Microsoft/Google cloud telemetry & Settings Sync backends** — uses **Ollama**, bring-your-own API keys, open **MCP/ACP** protocols, and local file-based config migration.
- **No copying of proprietary code, prompts, assets, or branding** from VS Code / Copilot / Antigravity.
