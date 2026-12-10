# Shilpi ACP Extension for VS Code / VSCodium / Cursor

Connects any VS Code-compatible editor to the local **Shilpi** coding agent daemon over the open **Agent Client Protocol (ACP)** (`python -m agent.acp_server`).

## Features
- **Ask Agent** (`shilpiAcp.ask`): Send workspace-scoped coding instructions from the Command Palette.
- **Explain Selection** (`shilpiAcp.explainSelection`): Context-menu & Command Palette prompt for selected code.
- **Fix Selection** (`shilpiAcp.fixSelection`): Context-menu & Command Palette fix request with optional hint.
- **Reset ACP Session** (`shilpiAcp.resetSession`): Restart the underlying ACP stdio subprocess and clear session history.

## Settings
- `shilpiAcp.command` (default: `"python"`)
- `shilpiAcp.args` (default: `["-m", "agent.acp_server"]`)
- `shilpiAcp.agentRepoRoot` (optional path added to `PYTHONPATH` when workspace is outside Shilpi repo)
