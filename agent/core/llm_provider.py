"""
Unified LLM Provider — multi-model factory for Claude Code coding hooks & LangGraph nodes.

Supports Ollama (local & Ollama Cloud tags), Anthropic Claude, OpenAI / OpenAI-compatible
endpoints, and Google Gemini via a single model-agnostic resolution API.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, List, Optional, Tuple

import httpx
from langchain_ollama import ChatOllama

logger = logging.getLogger("LLMProvider")

# Ollama local/tiny models that fail with HTTP 400 if tools=[] are bound natively via Ollama API
_NO_NATIVE_TOOLS_PATTERNS = (
    "phi3",
    "phi-3",
    "qwen2.5:0.5b",
    "qwen2.5:1.5b",
    "qwen2.5:3b",
    "deepseek-coder:1.3b",
    "deepseek-coder:6.7b",
    "codellama",
    "starcoder",
    "tinyllama",
    "gemma:2b",
    "gemma2:2b",
    "llava",
)

_VISION_MODEL_TOKENS = (
    "llava",
    "vision",
    "-vl",
    "vl:",
    "qwen2.5vl",
    "qwen3-vl",
    "minicpm-v",
    "moondream",
    "bakllava",
    "gemma3",
    "pixtral",
    "kimi-k2",
)


def is_vision_capable_model(provider: str, model_name: str) -> bool:
    """Return True if the provider/model can accept multimodal image inputs natively."""
    low = (model_name or "").lower()
    if provider == "anthropic":
        return "claude-3" in low or "claude-sonnet-4" in low or "claude-opus-4" in low or "claude-4" in low
    if provider == "openai":
        return any(tok in low for tok in ("gpt-4o", "gpt-4.1", "gpt-4.5", "gpt-5", "o1", "o3", "o4", "vision")) and "mini" not in low.replace("gpt-4o-mini", "")
    if provider == "gemini":
        return "gemini" in low
    return any(tok in low for tok in _VISION_MODEL_TOKENS)


def infer_provider_and_model(
    model_name: Optional[str],
    config: Optional[Dict[str, Any]] = None,
    provider_override: Optional[str] = None,
) -> Tuple[str, str]:
    """Infer `(provider, clean_model_name)` from model identifier or config."""
    llm_cfg = (config or {}).get("llm", {}) or {}
    raw = (model_name or "").strip()
    if not raw or raw.lower() == "auto":
        raw = (
            llm_cfg.get("coding_model")
            or llm_cfg.get("model_name")
            or "deepseek-coder:6.7b"
        )

    if provider_override and provider_override.strip().lower() not in ("", "auto"):
        return provider_override.strip().lower(), raw

    low = raw.lower()
    for prefix in ("anthropic:", "openai:", "gemini:", "google:", "ollama:", "openrouter:", "groq:", "deepseek:"):
        if low.startswith(prefix):
            prov = prefix[:-1]
            if prov == "google":
                prov = "gemini"
            return prov, raw[len(prefix):].strip()

    # Explicit Ollama cloud tags like gpt-oss:20b-cloud, glm-5:cloud, minimax-m2:cloud stay on Ollama
    if low.endswith(":cloud") or "-cloud" in low or ":" in low:
        return "ollama", raw

    if low.startswith("claude") and (os.environ.get("ANTHROPIC_API_KEY") or llm_cfg.get("anthropic_api_key")):
        return "anthropic", raw
    if (low.startswith(("gpt-4", "gpt-5", "gpt-3.5", "o1", "o3", "o4"))) and (
        os.environ.get("OPENAI_API_KEY") or llm_cfg.get("openai_api_key")
    ):
        return "openai", raw
    if low.startswith("gemini") and (
        os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or llm_cfg.get("gemini_api_key")
    ):
        return "gemini", raw

    cfg_provider = (llm_cfg.get("provider") or "ollama").strip().lower()
    if cfg_provider in ("anthropic", "openai", "gemini", "openai_compatible") and not low.startswith(("phi", "qwen", "llama", "deepseek-coder", "codellama", "mistral", "llava")):
        return cfg_provider, raw

    return "ollama", raw


def _model_capabilities(provider: str, model_name: str) -> Dict[str, Any]:
    """Compute context limits, vision support, and native tool-calling capability heuristics."""
    low = model_name.lower()
    is_small_local = provider == "ollama" and any(
        tok in low for tok in ("1.5b", "0.5b", "1.3b", "3b", "3.8b", "phi3", "phi-3", ":mini", "tiny")
    )
    if provider == "ollama":
        if is_small_local:
            num_ctx, num_predict = 6144, 3072
        elif any(tok in low for tok in ("6.7b", "7b", "8b", "14b")):
            num_ctx, num_predict = 8192, 4096
        else:
            num_ctx, num_predict = 32768, 8192
        supports_native_tools = (
            not any(pat in low for pat in _NO_NATIVE_TOOLS_PATTERNS)
            and any(
                tok in low
                for tok in (
                    "qwen2.5-coder",
                    "qwen3",
                    "llama3.1",
                    "llama3.2",
                    "llama3.3",
                    "mistral",
                    "glm-5",
                    "minimax",
                    "gpt-oss",
                    "kimi",
                    "deepseek-v3",
                    "deepseek-r1",
                    "command-r",
                )
            )
        )
    else:
        num_ctx, num_predict = 32768, 8192
        supports_native_tools = True

    return {
        "provider": provider,
        "model_name": model_name,
        "is_small_local": is_small_local,
        "supports_native_tools": supports_native_tools,
        "supports_vision": is_vision_capable_model(provider, model_name),
        "num_ctx": num_ctx,
        "num_predict": num_predict,
    }


def resolve_coding_llm(
    config: Optional[Dict[str, Any]] = None,
    *,
    model_name: Optional[str] = None,
    tools: Optional[List[Any]] = None,
    temperature: float = 0.1,
    provider_override: Optional[str] = None,
    api_key_override: Optional[str] = None,
    base_url_override: Optional[str] = None,
) -> Tuple[Any, Any, Dict[str, Any]]:
    """Build `(raw_llm, bound_llm_or_raw, meta)` for any supported LLM provider & model."""
    cfg = config or {}
    llm_cfg = cfg.get("llm", {}) or {}
    provider, resolved_model = infer_provider_and_model(
        model_name or llm_cfg.get("model_name"),
        cfg,
        provider_override=provider_override,
    )
    meta = _model_capabilities(provider, resolved_model)

    raw_llm: Any = None
    if provider == "anthropic":
        from langchain_anthropic import ChatAnthropic

        api_key = api_key_override or llm_cfg.get("anthropic_api_key") or os.environ.get("ANTHROPIC_API_KEY", "")
        if not api_key:
            raise ValueError("ANTHROPIC_API_KEY is required for Claude models.")
        raw_llm = ChatAnthropic(
            model=resolved_model,
            api_key=api_key,
            temperature=temperature,
            max_tokens=meta["num_predict"],
            timeout=300,
        )
    elif provider in ("openai", "openai_compatible", "openrouter", "groq", "deepseek"):
        from langchain_openai import ChatOpenAI

        default_urls = {
            "openrouter": "https://openrouter.ai/api/v1",
            "groq": "https://api.groq.com/openai/v1",
            "deepseek": "https://api.deepseek.com/v1",
        }
        env_keys = {
            "openrouter": "OPENROUTER_API_KEY",
            "groq": "GROQ_API_KEY",
            "deepseek": "DEEPSEEK_API_KEY",
        }
        api_key = (
            api_key_override
            or llm_cfg.get(f"{provider}_api_key")
            or llm_cfg.get("openai_api_key")
            or llm_cfg.get("api_key")
            or os.environ.get(env_keys.get(provider, "OPENAI_API_KEY"), "")
        )
        base_url = base_url_override or llm_cfg.get("base_url") or default_urls.get(provider)
        if not api_key and not base_url:
            raise ValueError(f"API key is required for provider '{provider}'.")
        kwargs: Dict[str, Any] = {
            "model": resolved_model,
            "api_key": api_key or "not-needed",
            "temperature": temperature,
            "max_tokens": meta["num_predict"],
            "timeout": 300,
        }
        if base_url:
            kwargs["base_url"] = base_url
        raw_llm = ChatOpenAI(**kwargs)
    elif provider == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI

        api_key = (
            api_key_override
            or llm_cfg.get("gemini_api_key")
            or os.environ.get("GEMINI_API_KEY")
            or os.environ.get("GOOGLE_API_KEY")
            or ""
        )
        if not api_key:
            raise ValueError("GEMINI_API_KEY or GOOGLE_API_KEY is required for Gemini models.")
        raw_llm = ChatGoogleGenerativeAI(
            model=resolved_model,
            google_api_key=api_key,
            temperature=temperature,
            max_output_tokens=meta["num_predict"],
        )
    else:
        base_url = base_url_override or llm_cfg.get("ollama_url", "http://localhost:11434")
        raw_llm = ChatOllama(
            model=resolved_model,
            base_url=base_url,
            temperature=temperature,
            timeout=300,
            num_predict=meta["num_predict"],
            num_ctx=meta["num_ctx"],
        )

    bound_llm = raw_llm
    if tools and meta["supports_native_tools"]:
        try:
            bound_llm = raw_llm.bind_tools(tools)
        except Exception as exc:
            logger.warning(f"bind_tools failed for {provider}/{resolved_model} ({exc}) — falling back to prompt protocol")
            meta["supports_native_tools"] = False
            bound_llm = raw_llm

    logger.info(
        f"Resolved coding LLM: provider={provider} model={resolved_model} "
        f"native_tools={meta['supports_native_tools']} small_local={meta['is_small_local']}"
    )
    return raw_llm, bound_llm, meta


import asyncio as _asyncio
import re as _re
import time as _time

_CLOUD_PROBE_TTL_SEC = 600.0
_KNOWN_RETIRED_CLOUD_MODELS: Dict[str, Tuple[str, Optional[str]]] = {
    "minimax-m2:cloud": ("retired", "glm-5.3-flash:cloud"),
    "glm-5:cloud": ("retired", "glm-5.3-flash:cloud"),
    "qwen3-vl:235b-instruct-cloud": ("retired", "glm-5.3-flash:cloud"),
    "qwen3-coder:480b-cloud": ("retired", "glm-5.3-flash:cloud"),
    "kimi-k2.5:cloud": ("retired", "glm-5.3-flash:cloud"),
}
# model_id_lower -> (checked_at_monotonic, is_ok, reason, replacement)
_MODEL_STATUS_CACHE: Dict[str, Tuple[float, bool, str, Optional[str]]] = {}


def mark_coding_model_unavailable(
    model_id: str,
    reason: str = "unavailable",
    replacement: Optional[str] = None,
) -> None:
    """Cache runtime model failures (410 retired, 402 payment required, 404 missing) so Auto skips them."""
    key = (model_id or "").strip().lower()
    if not key:
        return
    _MODEL_STATUS_CACHE[key] = (_time.monotonic(), False, reason, replacement)


def _get_system_ram_gb() -> Tuple[float, float]:
    """Return (total_gb, available_gb) system memory, or (0.0, 0.0) if unavailable."""
    try:
        import psutil
        vm = psutil.virtual_memory()
        return round(vm.total / float(1024 ** 3), 2), round(vm.available / float(1024 ** 3), 2)
    except Exception:
        return 0.0, 0.0


def _extract_replacement_hint(text: str) -> Optional[str]:
    m = _re.search(r"\bTry\s+([a-zA-Z0-9._:/-]+:cloud|[a-zA-Z0-9._:/-]+-cloud)\b", text or "")
    return m.group(1) if m else None


async def _probe_ollama_cloud_tag(
    client: httpx.AsyncClient,
    ollama_url: str,
    model_name: str,
) -> Tuple[bool, str, Optional[str]]:
    """Lightweight cached probe for Ollama :cloud tags (uses 0 local RAM)."""
    key = (model_name or "").strip().lower()
    if not key:
        return False, "invalid", None
    if key in _KNOWN_RETIRED_CLOUD_MODELS:
        reason, repl = _KNOWN_RETIRED_CLOUD_MODELS[key]
        cached = _MODEL_STATUS_CACHE.get(key)
        if not cached:
            return False, reason, repl
    cached = _MODEL_STATUS_CACHE.get(key)
    now = _time.monotonic()
    if cached and (now - cached[0]) < _CLOUD_PROBE_TTL_SEC:
        return cached[1], cached[2], cached[3]

    try:
        resp = await client.post(
            f"{ollama_url}/api/chat",
            json={
                "model": model_name,
                "messages": [{"role": "user", "content": "ok"}],
                "stream": False,
                "options": {"num_predict": 1},
            },
            timeout=4.0,
        )
        if resp.status_code == 200:
            _MODEL_STATUS_CACHE[key] = (now, True, "ready", None)
            return True, "ready", None
        body = resp.text or ""
        repl = _extract_replacement_hint(body)
        if resp.status_code == 410 or "retired" in body.lower():
            _MODEL_STATUS_CACHE[key] = (now, False, "retired", repl)
            return False, "retired", repl
        if resp.status_code == 402 or "payment" in body.lower() or "credits" in body.lower():
            _MODEL_STATUS_CACHE[key] = (now, False, "payment_required", None)
            return False, "payment_required", None
        if resp.status_code in (401, 403):
            _MODEL_STATUS_CACHE[key] = (now, False, "auth_required", None)
            return False, "auth_required", None
        _MODEL_STATUS_CACHE[key] = (now, False, f"http_{resp.status_code}", repl)
        return False, f"http_{resp.status_code}", repl
    except Exception as exc:
        logger.debug(f"Cloud probe failed for {model_name}: {exc}")
        _MODEL_STATUS_CACHE[key] = (now, False, "unreachable", None)
        return False, "unreachable", None


async def discover_coding_models(
    config: Optional[Dict[str, Any]] = None,
    *,
    include_unavailable: bool = False,
) -> List[Dict[str, Any]]:
    """Discover genuinely runnable Ollama local/cloud models plus configured external API providers."""
    llm_cfg = (config or {}).get("llm", {}) or {}
    ollama_url = (llm_cfg.get("ollama_url") or "http://localhost:11434").rstrip("/")
    discovered: List[Dict[str, Any]] = []
    seen: set[str] = set()
    ram_total_gb, ram_avail_gb = _get_system_ram_gb()

    try:
        async with httpx.AsyncClient(timeout=2.5) as client:
            resp = await client.get(f"{ollama_url}/api/tags")
            if resp.status_code == 200:
                items = resp.json().get("models", []) or []
                cloud_names = []
                for item in items:
                    nm = (item.get("name") or "").strip()
                    low = nm.lower()
                    if nm and (low.endswith(":cloud") or "-cloud" in low):
                        cloud_names.append(nm)

                cloud_results: Dict[str, Tuple[bool, str, Optional[str]]] = {}
                if cloud_names:
                    probed = await _asyncio.gather(
                        *[_probe_ollama_cloud_tag(client, ollama_url, nm) for nm in cloud_names],
                        return_exceptions=True,
                    )
                    for nm, res in zip(cloud_names, probed):
                        if isinstance(res, tuple):
                            cloud_results[nm] = res
                        else:
                            cloud_results[nm] = (False, "probe_error", None)

                for item in items:
                    name = (item.get("name") or "").strip()
                    if not name or name in seen:
                        continue
                    seen.add(name)
                    details = item.get("details") or {}
                    param_size = (details.get("parameter_size") or "").strip()
                    size_bytes = int(item.get("size") or 0)
                    size_gb = size_bytes / float(1024 ** 3) if size_bytes > 0 else 0.0
                    low = name.lower()
                    tag = "cloud" if (low.endswith(":cloud") or "-cloud" in low) else "local"
                    cap = _model_capabilities("ollama", name)

                    if tag == "cloud":
                        st_ok, st_reason, st_repl = cloud_results.get(name, (False, "unavailable", None))
                        if not st_ok:
                            if include_unavailable:
                                reason_txt = (
                                    "Retired"
                                    if st_reason == "retired"
                                    else ("Cloud plan required" if st_reason == "payment_required" else "Unavailable")
                                )
                                discovered.append({
                                    "id": name,
                                    "name": name,
                                    "provider": "ollama",
                                    "tag": tag,
                                    "vision": cap["supports_vision"],
                                    "tools": cap["supports_native_tools"],
                                    "capacity": f"{param_size} • {reason_txt}".strip(" •"),
                                    "installed": False,
                                    "available": False,
                                    "retired": st_reason == "retired",
                                    "suggestedReplacement": st_repl,
                                    "unavailableReason": st_reason,
                                })
                            continue
                        discovered.append({
                            "id": name,
                            "name": name,
                            "provider": "ollama",
                            "tag": tag,
                            "vision": cap["supports_vision"],
                            "tools": cap["supports_native_tools"],
                            "capacity": f"{param_size} • Cloud Ready".strip(" •") if param_size else "Cloud Ready",
                            "installed": True,
                            "available": True,
                            "heavy": False,
                        })
                        continue

                    cached_local = _MODEL_STATUS_CACHE.get(low)
                    if cached_local and (_time.monotonic() - cached_local[0]) < _CLOUD_PROBE_TTL_SEC and not cached_local[1]:
                        if include_unavailable:
                            discovered.append({
                                "id": name,
                                "name": name,
                                "provider": "ollama",
                                "tag": tag,
                                "vision": cap["supports_vision"],
                                "tools": cap["supports_native_tools"],
                                "capacity": f"{param_size} • Unavailable".strip(" •"),
                                "installed": False,
                                "available": False,
                                "unavailableReason": cached_local[2],
                            })
                        continue

                    is_heavy = bool(
                        size_gb >= 3.2
                        and (
                            (ram_total_gb > 0 and ram_total_gb <= 9.0)
                            or (ram_avail_gb > 0 and ram_avail_gb < size_gb * 0.9)
                        )
                    )
                    is_vision_only = "llava" in low or "moondream" in low or "bakllava" in low
                    if is_heavy:
                        cap_label = f"{param_size} • Heavy ({size_gb:.1f}GB, Low RAM)".strip(" •")
                    elif is_vision_only:
                        cap_label = f"{param_size} • Vision".strip(" •") if param_size else "Vision"
                    else:
                        cap_label = f"{param_size} • Ready".strip(" •") if param_size else "Ready"

                    discovered.append({
                        "id": name,
                        "name": name,
                        "provider": "ollama",
                        "tag": tag,
                        "vision": cap["supports_vision"],
                        "tools": cap["supports_native_tools"],
                        "capacity": cap_label,
                        "installed": True,
                        "available": True,
                        "heavy": is_heavy,
                        "visionOnly": is_vision_only,
                        "sizeGb": round(size_gb, 2) if size_gb > 0 else None,
                    })
    except Exception as exc:
        logger.debug(f"Ollama /api/tags probe skipped: {exc}")

    if os.environ.get("ANTHROPIC_API_KEY") or llm_cfg.get("anthropic_api_key"):
        for cid, label in [
            ("claude-sonnet-4-20250514", "Claude Sonnet 4"),
            ("claude-3-7-sonnet-20250219", "Claude 3.7 Sonnet"),
        ]:
            if cid not in seen:
                seen.add(cid)
                discovered.append({"id": cid, "name": label, "provider": "anthropic", "tag": "cloud", "vision": True, "tools": True, "capacity": "Anthropic API", "installed": True, "available": True, "heavy": False})

    if os.environ.get("OPENAI_API_KEY") or llm_cfg.get("openai_api_key"):
        for oid, label in [("gpt-4o", "GPT-4o"), ("o3-mini", "o3-mini")]:
            if oid not in seen:
                seen.add(oid)
                discovered.append({"id": oid, "name": label, "provider": "openai", "tag": "cloud", "vision": oid == "gpt-4o", "tools": True, "capacity": "OpenAI API", "installed": True, "available": True, "heavy": False})

    if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or llm_cfg.get("gemini_api_key"):
        for gid, label in [("gemini-2.5-pro", "Gemini 2.5 Pro"), ("gemini-2.5-flash", "Gemini 2.5 Flash")]:
            if gid not in seen:
                seen.add(gid)
                discovered.append({"id": gid, "name": label, "provider": "gemini", "tag": "cloud", "vision": True, "tools": True, "capacity": "Google AI API", "installed": True, "available": True, "heavy": False})

    return discovered


async def pick_best_auto_coding_model(
    config: Optional[Dict[str, Any]] = None,
    *,
    has_images: bool = False,
) -> Optional[str]:
    """Select the strongest verified working coding (or vision) model when `auto` is active."""
    models = [m for m in await discover_coding_models(config) if m.get("installed", True) and m.get("available", True) and not m.get("retired")]
    if not models:
        return None
    if has_images:
        vision_prefs = (
            "qwen3-vl",
            "kimi-k2.5",
            "claude-sonnet-4",
            "gpt-4o",
            "gemini-2.5-pro",
            "gemini-2.5-flash",
            "llava",
        )
        for allow_heavy in (False, True):
            for pref in vision_prefs:
                for m in models:
                    if not allow_heavy and m.get("heavy"):
                        continue
                    if pref in m["id"].lower() and m.get("vision"):
                        return m["id"]
        for m in models:
            if m.get("vision"):
                return m["id"]

    cloud_or_api_prefs = (
        "claude-sonnet-4",
        "claude-3-7-sonnet",
        "gpt-4o",
        "o3-mini",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "qwen3-coder",
        "glm-5.3",
        "glm-5",
        "kimi-k2.5",
        "minimax-m2",
        "gpt-oss",
    )
    for pref in cloud_or_api_prefs:
        for m in models:
            if m.get("tag") == "cloud" and pref in m["id"].lower():
                return m["id"]

    # Prefer lightweight/fitting local coding models that reliably respond without RAM thrashing
    ready_local = [m for m in models if not m.get("heavy") and not m.get("visionOnly")]
    local_prefs = (
        "qwen2.5-coder:3b",
        "qwen2.5-coder",
        "qwen2.5:3b",
        "phi3:mini",
        "phi3",
        "qwen2.5:1.5b",
        "deepseek-coder:1.3b",
        "codellama",
        "deepseek-coder",
    )
    for pref in local_prefs:
        for m in ready_local:
            if pref in m["id"].lower():
                return m["id"]
    if ready_local:
        return ready_local[0]["id"]

    # Last resort: heavy local model only when no lightweight model is installed
    for m in models:
        if not m.get("visionOnly"):
            return m["id"]
    return models[0]["id"]


def get_llm(config: Dict[str, Any], *, temperature: float = 0.1, model_name: Optional[str] = None) -> Any:
    """Return the primary text/code LLM (supports any configured provider)."""
    raw_llm, _, _ = resolve_coding_llm(config, model_name=model_name, temperature=temperature)
    return raw_llm


def get_vision_llm(config: Dict[str, Any]) -> ChatOllama:
    """Return the vision/multimodal ChatOllama model."""
    llm_cfg = config.get("llm", {})
    model = llm_cfg.get("vision_model") or llm_cfg.get("model_name", "llava")
    base_url = llm_cfg.get("ollama_url", "http://localhost:11434")

    logger.info(f"Creating vision ChatOllama: model={model}  url={base_url}")
    return ChatOllama(
        model=model,
        base_url=base_url,
        temperature=0.2,
        num_ctx=2048,
        num_predict=1024,
    )


def get_llm_with_tools(
    config: Dict[str, Any],
    tools: List[Any],
    *,
    temperature: float = 0.1,
    model_name: Optional[str] = None,
) -> Any:
    """Return a model with tools bound when supported, else raw model."""
    _, bound_llm, _ = resolve_coding_llm(
        config, model_name=model_name, tools=tools, temperature=temperature
    )
    return bound_llm
