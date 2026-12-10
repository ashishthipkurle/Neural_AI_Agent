# Shilpi Prompt Caching Developer Guide (`CACHING.md`)

**Verified Configuration Date:** `2026-12-03`  
**Architecture & Break-Even Analysis:** [DECISIONS.md](DECISIONS.md)  
**Single Source of Truth:** [agent/core/llm/cache_config.py](agent/core/llm/cache_config.py) & [desktop/src/main/services/promptBuilder.ts](desktop/src/main/services/promptBuilder.ts)

---

## 1. Golden Rules (`Rule 1` – `Rule 6`)

1. **Adapter-Only Caching (`Rule 2`)**: All provider-specific `cache_control` breakpoints, `prompt_cache_key`, Ollama `keep_alive`, kill switches, and telemetry belong **only** inside [agent/core/llm/](agent/core/llm/), [agent/core/llm_provider.py](agent/core/llm_provider.py), and [desktop/src/main/services/promptBuilder.ts](desktop/src/main/services/promptBuilder.ts). Never sprinkle `cache_control` or provider flags inside agent loops, tools, subagents, or React components.
2. **Official Doc Specs in Config Only (`Rule 1`)**: Pricing multipliers, minimum token floors (`1024`/`2048`/`4096`/`512`), TTL options (`5m`, `1h`), lookback windows (`20` blocks), and invalidator rules live in `PROVIDER_CACHE_SPECS` inside [cache_config.py](agent/core/llm/cache_config.py) and `DESKTOP_PROVIDER_CACHE_SPECS` inside [promptBuilder.ts](desktop/src/main/services/promptBuilder.ts).
3. **Secrets & Privacy (`Rule 6`)**: Never inject API keys, tokens, or credentials into cached prefixes, and never log raw prompt text. Telemetry logs SHA-256 segment hashes, token counts, latencies, USD costs, and divergence labels only.

---

## 2. Mandatory Prompt Layout (`PromptBuilder` Contract)

Every multi-turn call across Python and Electron must assemble requests strictly in this static-first, append-only order:

```
[1. tools]  ->  [2. system]  ->  [3. stable context]  ->  [4. conversation history]  ->  [5. new turn + <turn_context>]
```

- Python canonical builder: `PromptBuilder` / `PromptBundle` in [agent/core/llm/prompt_builder.py](agent/core/llm/prompt_builder.py)
- Desktop canonical builder: `DesktopPromptBuilder` in [desktop/src/main/services/promptBuilder.ts](desktop/src/main/services/promptBuilder.ts) and `ContextEngine.splitRulesAndContext`

---

## 3. What Breaks the Cache (Developer Checklist)

Avoid these anti-patterns — any one of them silently zeroes out Turn 2+ cache read hits:

1. **Volatile values in `[tools]`, `[system]`, or `[stable context]`**:
   - Never put `datetime.now()`, current clock time (`HH:MM`), UUIDs, Unix epoch timestamps, random IDs/nonces, `cwd`, `git status`, active file lists, live diagnostics, or changing memory snippets into `system` or `tools`.
   - Always pass volatile metadata inside `VolatileContext` / `<turn_context>` at the **end of the newest user turn**.
2. **Unstable tool serialization or mid-session tool mutations**:
   - Do not add, remove, rename, or edit tool schemas mid-session. Use `sort_tools_deterministically` / `serialize_tools_deterministically` so tool order and JSON keys are byte-for-byte identical.
   - When a session needs >12–16 tools on supported providers (`anthropic`), enable deferred/on-demand loading via `SessionToolCatalog` instead of altering the serialized tool array mid-session.
3. **Editing, rewriting, or compacting history frequently**:
   - Conversation history is **append-only** (`AppendOnlyHistory`). Never edit, re-order, or re-render earlier messages.
   - Truncate/summarize oversized tool outputs (`summarize_tool_output_before_history`) **before** inserting them into history (`tool_result_max_chars = 3500`).
   - Treat compaction as a rare event gated by token threshold (`compaction_token_threshold = 24000`, local `6000`) via `should_trigger_compaction(...)`, inserting summaries as a `user` turn and re-warming cleanly rather than modifying `system`.
4. **Mid-session model / effort / thinking parameter switches**:
   - Switching models, `thinking_enabled`, `thinking_budget_tokens`, `output_config.effort`, `tool_choice`, or `beta_headers` inside an active session invalidates provider caches. Use `SessionModelLock` (allow failover only before Turn 1 succeeds) and delegate cheaper subtasks to isolated **subagents** with their own frozen prefix.
5. **Parallel subagent write races**:
   - When fanning out identical workers (`afanout_subagents`), run a single sequential `prewarm` first before `asyncio.gather(...)` so workers share warm cache reads rather than racing on simultaneous writes.
6. **Anthropic breakpoint & mixed-TTL violations (`HTTP 400`)**:
   - Max **4 breakpoints** total; keep gaps between marked blocks within the **20-block lookback window**; never mark empty text, `thinking`, `redacted_thinking`, or `code_execution` blocks; ensure `1h` markers strictly precede `5m` markers. Always route requests through `AnthropicCacheStrategy` / `sanitize_anthropic_breakpoints` rather than adding manual markers.
7. **Prompts below provider minimum cacheable tokens**:
   - Prompts under `1024` tokens (`2048` on `Opus 4.7` / `Haiku 3.5` / `Gemini 2.5`; `4096` on `Haiku 4.5` / `Gemini 3.x`) are silently uncached by cloud providers. Keep static instructions/tools cohesive above the threshold (or monitor `below_min_cache_tokens` warnings).

Run the prefix lint & determinism test suite before merging any prompt or tool change:

```powershell
& "D:\CLASS\Artificial Intelligence\Anaconda\python.exe" -m pytest -vv tests/unit/test_prompt_caching_phase5_suite.py
npm --prefix desktop test
```

---

## 4. Runtime Settings & Kill Switches

All runtime settings persist in `agent/data/llm_settings.json` under `"prompt_caching"`, are editable live in **Settings → Agent Routing → Prompt Caching & Cost Policy** ([UnifiedSettingsModal.tsx](desktop/src/renderer/src/components/Settings/UnifiedSettingsModal.tsx)), and hot-sync to both Python (`load_prompt_caching_policy`) and Electron (`opencode:setConfig` → `loadDesktopPromptCachingPolicy`).

| Setting Key | Env Kill Switch / Override | Default | Purpose |
|---|---|---|---|
| `enabled` | `SHILPI_PROMPT_CACHING_ENABLED` | `true` | Master feature flag (`false` disables all caching adapters) |
| `ttl_policy` | `SHILPI_PROMPT_CACHING_TTL` | `"5m"` | `"5m"`, `"1h"`, or `"auto"` (`1h` on long idle / shared prefix) |
| `disabled_providers` | `SHILPI_PROMPT_CACHING_DISABLED_PROVIDERS` | `[]` | Comma-separated provider IDs to mute individually |
| `ollama_keep_alive` | `SHILPI_OLLAMA_KEEP_ALIVE` | `"5m"` | Keeps Ollama KV prefix resident (`"5m"`, `"60m"`, `"-1"`) |
| `enable_prewarm` | `SHILPI_PROMPT_CACHING_PREWARM` | `false` | Optional session-start zero-generation pre-warm |
| `enable_keep_alive` | `SHILPI_PROMPT_CACHING_KEEP_ALIVE` | `false` | Cost-guarded background keep-alive pings |
| `prewarm_on_typing` | — | `true` | Lightweight pre-warm signal while user types in composer |
| `compaction_token_threshold` | — | `24000` | Input token threshold before deliberate history compaction |
| `tool_result_max_chars` | — | `3500` | Pre-history truncation/summarization cap for tool outputs |
| `low_hit_rate_threshold` | — | `0.50` | Turn 2+ cache hit ratio threshold that logs miss diagnostics |
| `max_keep_alive_cost_fraction` | — | `0.50` | Guardrail capping keep-alive cost vs projected hit savings |

---

## 5. Cost Report & Miss-Diagnosis Commands

- **Python CLI (local process metrics + saved eval benchmark comparison):**
  ```powershell
  python -m agent.core.llm.cost_report
  python -m agent.core.llm.cost_report --daemon http://127.0.0.1:8000 --json
  ```
- **FastAPI Backend Endpoint:**
  - `GET /api/llm/cache-report?session_id=...&task_id=...&limit=20` ([agent/api_server.py](agent/api_server.py))
- **Shilpi CLI:**
  - Headless: `node cli/shilpi.mjs cost-report` (or `--json`)
  - Interactive REPL: `/cost-report` or `/cost` ([cli/shilpi.mjs](cli/shilpi.mjs))
- **Shilpi Desktop IDE:**
  - Composer Slash Command: type `/cost-report` in the Agent panel
  - Command Palette (`Ctrl+Shift+P`): **Prompt Cache: Show Cost & Hit Report**
  - Settings Preview: **Settings → Agent Routing → Cost Report** button ([UnifiedSettingsModal.tsx](desktop/src/renderer/src/components/Settings/UnifiedSettingsModal.tsx))

---

## 6. Definition of Done Verification Summary

Recorded across [BASELINE.json](BASELINE.json) and [PHASE5_METRICS.json](PHASE5_METRICS.json):

- **Prefix Determinism:** Mean Turn 2+ prefix match rate improved from **`0.5452`** (`BASELINE.json`) to **`0.9433`** (`PHASE5_METRICS.json`), with `1.0` prefix match across `claude_hook_coding`, `jarvis_chat_brain`, `neural_agent_chat`, and `langgraph_coder_node`.
- **Eval Pass Rate & Latency:** Live 4-task `qwen2.5:1.5b` eval pass rate held at **`1.0` (`4/4`)** with total latency improving from **`43095.55 ms`** to **`42024.1 ms`** (**2.49% faster**).
- **Turn-2 Provider Cost Projections (`PHASE5_METRICS.json`):** Anthropic **`59.30%`** (`$0.015048` → `$0.0061245`), OpenAI **`52.56%`**, Gemini **`59.30%`**, DeepSeek **`51.67%`**, Groq **`35.04%`**, OpenRouter **`59.30%`**. Simulated Anthropic multi-turn observability measured `49.31%` overall hit rate (`27.18%` net savings including Turn 1 write) and diagnosed injected tool-schema mutations as `diverged_segments: ["tools"]`.
- **Live Cloud API Honesty Note:** Local Ollama does not expose token-level `cache_read_tokens` (`0` reported, verified via structural KV/latency reuse & wire integration tests); free-tier `groq/openai/gpt-oss-20b` returned `turn2 cache_read=0` with Turn 3 tool mutation cleanly diagnosed as `('tools',)`.
- **Call-Site Coverage:** All Python (`llm_provider.py`, `llm_interface.py`, `claude_hook.py`, `coder.py`, `local_runtime.py`, `/api/copilot/suggest`) and Electron Desktop (`opencode.ipc.ts` → `promptBuilder.ts`) LLM calls route exclusively through the adapter and observability layer.
