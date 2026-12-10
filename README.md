# Sutra (Multi-Agent AI Workbench & OS)

> **New to this project?** Check [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) for a plain-English map that anyone can understand in 30 seconds!

Sutra is a local-first AI assistant, coding IDE (**Sutra Code**), trading workbench (**Kubera**), security console (**Vajra**), workflow studio (**Setu**), mobile companion (**Android**), and standalone CLI/SDK suite powered by Electron, React, Monaco, FastAPI, Jetpack Compose, and Ollama / BYOK LLM providers.

---

## Clean Folder Map (Backend vs Frontend)

Everything is organized into **6 simple folders**:

| Folder | What Lives Here |
| --- | --- |
| **`backend/`** | **The Brain & Server (Python)** — FastAPI API server (`agent/`), AI voice/vision models (`models/`), runtime databases & datasets (`data/`, gitignored), external libs (`libs/`), and `requirements.txt`. |
| **`frontend/`** | **All User Apps** — `frontend/desktop/` (Windows/macOS/Linux Electron + React app) and `frontend/mobile/` (Android Kotlin + Jetpack Compose app). |
| **`tools/`** | **CLI, SDKs & Editor Plugins** — Terminal CLI (`cli/shilpi.mjs`), Python & TypeScript SDKs (`sdk/`), and VS Code ACP extension (`extensions/vscode-shilpi-acp/`). |
| **`tests/`** | **Automated Python Tests** — Unit (`unit/`), integration (`integration/`), prompt-caching evals (`evals/`), and older manual test scripts (`legacy/`). |
| **`docs/`** | **Guides & Inventories** — Architecture notes (`PARITY.md`, `DECISIONS.md`), CSV inventories, and LLM caching benchmarks (`benchmarks/`). |
| **`scripts/`** | **Setup & Helper Scripts** — Environment checks (`bootstrap.*`), database helpers, and demo runner (`demo.mjs`). |

---

## Quick Start (Windows)

1. **First-time setup / verify tools:**
   - `.\setup.bat` or `powershell -ExecutionPolicy Bypass -File scripts/bootstrap.ps1`
2. **Start Sutra (Python Backend + Desktop App):**
   - `.\start-all.bat`
   - Fast safe restart (keeps Ollama warm): `.\force-restart.bat`
3. **Run manually:**
   - Backend server: `cd backend && python -m agent.api_server`
   - Desktop app: `npm --prefix frontend/desktop run dev`
4. **Run checks & tests:**
   - `npm --prefix frontend/desktop run typecheck`
   - `npm --prefix frontend/desktop test` (offline unit suites across Phases A–P)
   - `npm --prefix frontend/desktop run test:ui` (headless UI smoke checks)
   - `node frontend/desktop/scripts/generate-inventories.mjs --verify`
   - `node scripts/demo.mjs`
   - `pytest tests/unit`

---

## Documentation
- [Beginner Project Structure Guide](PROJECT_STRUCTURE.md)
- [Parity Matrix & Live Source Inventories](docs/PARITY.md) ([IPC](docs/IPC_INVENTORY.csv), [Settings](docs/SETTINGS_INVENTORY.csv), [Commands](docs/COMMANDS_INVENTORY.csv), [Contributions](docs/CONTRIBUTIONS_INVENTORY.csv), [UI](docs/UI_INVENTORY.md))
- [Feature & Subsystem Architecture](docs/PARITY_AND_ARCHITECTURE.md)
- [Design Decisions & Open Alternatives](docs/DECISIONS.md)
- [Prompt Caching Guide & Benchmarks](docs/benchmarks/CACHING.md)

---

## Known Non-Goals

- **Not a multi-tenant SaaS server:** Sutra runs local-first on your machine with BYOK cloud keys or local Ollama models rather than hosting shared multi-user sandboxes.
- **No proprietary VS Code closed binaries:** **Sutra Code** uses Monaco, Open VSX extensions, and ACP bridges without bundling proprietary cloud telemetry.
