# Shilpi Architecture Decisions & Open Alternatives (`DECISIONS.md`)

This document records Shilpi's architectural choices, open protocol replacements for proprietary IDE services, and clean-room behavioral parity notes.

## 1. Core Architectural Decisions

| Topic | Decision | Rationale |
| --- | --- | --- |
| **Desktop Architecture** | Retain Shilpi's native Electron + React + Monaco + Tailwind UI shell paired with the Python FastAPI daemon (`backend/agent/api_server.py`). | Delivers IDE, agent orchestration, trading terminal, workflow builder, voice overlay, and browser subagent parity without altering Shilpi's visual identity or design. |
| **Privileged Subsystems in Main Process** | Run LSP, DAP, Git worktrees, OS keyring (`SecretVault`), tamper-evident audit logs, Ed25519 plugin verification, `AgentScheduler`, `BrowserController`, and `RemoteControlServer` in Electron Main (`frontend/desktop/src/main/`) behind narrow `contextBridge` preload APIs. | Keeps secrets, child processes, filesystem boundaries, and sandbox flags isolated from renderer code. |
| **Open Protocol Strategy** | Standardize agent/editor transport on **ACP** (`backend/agent/acp_server.py`, `AcpManager.ts`, `tools/extensions/vscode-shilpi-acp/`) and tool transport on **MCP** (`McpManager.ts`, `BrowserMcpServer.ts`). | Allows third-party editors (VS Code, VSCodium, Cursor, Zed, JetBrains) and headless CLIs/SDKs to share the exact same Shilpi agent daemon cleanly. |
| **Enterprise Policy & Audit Integrity** | Layer read-only `managed-policy.json` locks over user `security-policy.json`, enforce domain/issuer checks for SSO, support JSON/NDJSON/CSV audit exports, and re-anchor pruned chains via `audit_retention_checkpoint`. | Prevents accidental weakening of admin controls and keeps `verifyAuditIntegrity()` valid even after scheduled data retention sweeps. |
| **Zero-Dependency CLI & SDKs** | Build `tools/cli/shilpi.mjs`, `backend/agent/cli.py`, `tools/sdk/python/shilpi_sdk.py`, and `tools/sdk/typescript/shilpiSdk.ts` using strictly built-in runtime libraries (`node:*`, `fetch`, `urllib`, `threading`). | Enables SSH remote usage and agent scripting on clean hosts without virtualenv or `node_modules` overhead. |

## 2. Open Alternatives for Microsoft-Only & Proprietary Services

| Proprietary Feature | Open Alternative / Strategy in Shilpi | Status | Module(s) |
| --- | --- | --- | --- |
| **Visual Studio Marketplace** | Live Open VSX API search/download + local `.vsix` sideloading (`sideloadVsixPackage`). | Implemented | [extensions.ipc.ts](../frontend/desktop/src/main/ipc/extensions.ipc.ts), [ExtensionsPanel.tsx](../frontend/desktop/src/renderer/src/components/CodeEditor/ExtensionsPanel.tsx) |
| **GitHub Copilot & Tab FIM** | Local Ollama (`qwen2.5`, etc.) + BYOK cloud providers (`openai`, `anthropic`, `gemini`, `groq`, `openrouter`, Hugging Face) driving inline FIM completions, `Ctrl+K` streamed inline edit, and Next-Edit suggestions. | Implemented | [InlineCompletionProvider.tsx](../frontend/desktop/src/renderer/src/components/CodeEditor/InlineCompletionProvider.tsx), [InlineEditWidget.tsx](../frontend/desktop/src/renderer/src/components/CodeEditor/InlineEditWidget.tsx), [llmSettings.ts](../frontend/desktop/src/renderer/src/lib/llmSettings.ts) |
| **Pylance / C# Dev Kit / Closed Language Packs** | Standard `tsserver` adapter + configurable stdio LSP (`StdioLspClient`) + DAP (`node`, `debugpy`, generic adapters) + multi-framework test discovery (`pytest`, `vitest`, `cargo`, `go test`). | Implemented | [LspManager.ts](../frontend/desktop/src/main/lsp/LspManager.ts), [DapManager.ts](../frontend/desktop/src/main/dap/DapManager.ts), [testing.ipc.ts](../frontend/desktop/src/main/ipc/testing.ipc.ts) |
| **Settings Sync & Profile Cloud** | Local `MigrationImporter` importing VS Code, Cursor, Claude Code, and Antigravity configs + repo-scoped `.agents/` rules/skills + `.code-workspace` multi-root manifests. | Implemented | [MigrationImporter.ts](../frontend/desktop/src/main/services/MigrationImporter.ts), [ContextEngine.ts](../frontend/desktop/src/main/context/ContextEngine.ts), [workspace.ipc.ts](../frontend/desktop/src/main/ipc/workspace.ipc.ts) |
| **Live Share & Cloud Tunnels** | Authenticated local/LAN HTTP + SSE Remote Control server (`RemoteControlServer`) with temporary 6-char pairing codes, SHA-256 token hashes, per-device revocation, plus SSH-friendly CLI (`tools/cli/shilpi.mjs`). | Implemented | [RemoteControlServer.ts](../frontend/desktop/src/main/remote/RemoteControlServer.ts), [shilpi.mjs](../tools/cli/shilpi.mjs) |
| **Remote SSH / WSL / Dev Containers** | SSH headless CLI (`shilpi -p ...` / `--acp`) + Dev Container (`.devcontainer/devcontainer.json`) JSONC detection & `docker exec` args + WSL/Windows path mapping + SSH profile & tunnel command generator. | Implemented | [remoteWorkspace.ts](../frontend/desktop/src/main/services/remoteWorkspace.ts), [workspace.ipc.ts](../frontend/desktop/src/main/ipc/workspace.ipc.ts), [RemoteControlTab.tsx](../frontend/desktop/src/renderer/src/components/Settings/RemoteControlTab.tsx), [shilpi.mjs](../tools/cli/shilpi.mjs) |

## 3. Clean-Room Antigravity Behavioral Parity Notes

Antigravity-inspired capabilities—`@`-mentions, `/slash` prompts, turn checkpoints, `.agents/rules` + `.agents/skills` progressive disclosure, planning artifacts with inline comments, parallel git worktree agents, embedded browser subagent with takeover/stop controls, and lifecycle hooks/plugins—were designed and implemented cleanly from behavior principles without copying proprietary code, prompts, assets, or branding.

## 4. License & Dependency Hygiene

- All new TypeScript/Python Shilpi modules, CLI scripts, SDKs, and the `vscode-shilpi-acp` extension are dependency-free (`node:*` / Python stdlib + existing project Electron/React/FastAPI stack).
- Bundled third-party runtime dependencies remain isolated to `frontend/desktop/package.json` and `backend/requirements.txt`.
