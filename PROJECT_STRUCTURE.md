# Sutra Project Structure Guide

Welcome! Everything in this project is separated cleanly into **Backend** (the Python AI brain), **Frontend** (the Desktop and Mobile apps you look at and click), **Tools** (CLI/SDK/Plugins), **Tests**, **Docs**, and **Scripts**.

---

## Top-Level Map

```
My AI Agent/
├── backend/                   <-- Everything Python & AI (runs behind the scenes)
│   ├── agent/                 <-- Main Python AI code
│   │   ├── api_server.py      <-- Web & WebSocket API entry point
│   │   ├── acp_server.py      <-- Editor ACP server entry point
│   │   ├── main.py            <-- Core NeuralAgent coordinator
│   │   ├── core/              <-- Orchestrator, LLM providers, intent routing, config loader
│   │   ├── trading/           <-- Kubera Trading Engine + YOLO/CNN chart models + training/
│   │   ├── voice/             <-- Wake word, Speech-to-Text, Text-to-Speech, audio stream
│   │   ├── vision/            <-- Camera, face recognition, desktop screen awareness
│   │   ├── skills/            <-- Action plugins (browser, coding, research, telegram, etc.)
│   │   ├── graph/             <-- LangGraph planning & tool-execution loop
│   │   ├── memory/            <-- Short-term, long-term & vector memory
│   │   ├── security/          <-- Permissions, PIN/face auth, prompt-injection guard
│   │   └── config/            <-- settings.yaml & safety profiles
│   ├── models/                <-- Local AI & Voice weights (piper/, voice_models/, yolov8n.pt)
│   ├── data/                  <-- Local databases, logs & training datasets (gitignored)
│   ├── libs/                  <-- External Python frameworks (e.g. TradingAgents/)
│   ├── requirements.txt       <-- Python libraries list
│   └── setup_models.py        <-- Downloads Vosk, YOLO & embedding weights
│
├── frontend/                  <-- Everything users see & interact with
│   ├── desktop/               <-- Sutra PC App (Electron + React + Monaco + Kubera UI)
│   │   ├── src/main/          <-- Electron desktop backend bridge (files, terminal, LSP, browser)
│   │   ├── src/preload/       <-- Safe bridge between Electron and React
│   │   ├── src/renderer/src/  <-- All UI screens (Chat, Sutra Code, Kubera, Vajra, Settings)
│   │   ├── scripts/           <-- Build, inventory & test runners
│   │   ├── tests/             <-- Automated Phase A-P & feature unit suites
│   │   └── package.json       <-- Node dependencies & npm scripts
│   └── mobile/                <-- Sutra Android App (Kotlin + Jetpack Compose + Wake Overlay)
│
├── tools/                     <-- Extra developer tools
│   ├── cli/                   <-- Terminal runner (`shilpi.mjs`)
│   ├── sdk/                   <-- Client SDKs (`python/`, `typescript/`)
│   └── extensions/            <-- External IDE plugin (`vscode-shilpi-acp/`)
│
├── tests/                     <-- Backend & integration test suites
│   ├── unit/                  <-- Fast offline unit & prompt-caching tests
│   ├── integration/           <-- Multi-module & live API tests
│   ├── evals/                 <-- Benchmark & caching evaluation scripts
│   └── legacy/                <-- Older manual test scripts
│
├── docs/                      <-- Architecture notes, CSV inventories & benchmarks/
├── scripts/                   <-- Setup bootstrap & database helper scripts
│
├── start-all.bat              <-- Double-click to start Backend + Desktop App
├── force-restart.bat          <-- Safe restart without killing Ollama
├── setup.bat                  <-- One-click Windows dependency installer
└── README.md                  <-- Main overview
```

---

## Common Tasks

- **Run the Python backend manually:**
  `cd backend && python -m agent.api_server`
- **Run the Desktop app manually:**
  `npm --prefix frontend/desktop run dev`
- **Run all Desktop checks & unit tests:**
  `npm --prefix frontend/desktop run typecheck`
  `npm --prefix frontend/desktop test`
- **Run Backend Python unit tests:**
  `pytest tests/unit`
- **Where are my databases, logs & secrets?**
  - Secrets stay ONLY in `.env` (gitignored, never pushed to Git).
  - Runtime SQLite DBs, logs, and screenshots stay inside `backend/data/runtime/` (gitignored).
