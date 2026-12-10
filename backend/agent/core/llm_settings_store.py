"""
Persistent User LLM Settings Store.

Stores user-configured Local & Cloud LLM providers (Ollama, Hugging Face API & Local,
LM Studio, llama.cpp / vLLM, OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Groq,
plus unlimited user-defined custom providers) and per-agent role routing in
`agent/data/llm_settings.json`, keeping `config["llm"]` hot-synced cleanly.
"""

from __future__ import annotations

import copy
import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from agent.core.data_paths import resolve_config_file, resolve_writable_data_file

logger = logging.getLogger("LLMSettingsStore")

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_SETTINGS_PATH = Path(resolve_writable_data_file("llm_settings.json", PROJECT_ROOT / "agent" / "data" / "llm_settings.json"))

VALID_DRIVERS = (
    "ollama",
    "openai",
    "openai_compatible",
    "anthropic",
    "gemini",
    "openrouter",
    "deepseek",
    "groq",
    "huggingface_api",
    "huggingface_local",
    "llamacpp",
)

ROLE_KEYS = ("general", "coding", "vision", "cybersecurity", "trading", "fast")


def _clean_model_list(raw: Any) -> List[str]:
    """Normalize either a list or comma/newline-separated string of model IDs."""
    if isinstance(raw, list):
        items = [str(x).strip() for x in raw]
    elif isinstance(raw, str):
        items = [p.strip() for chunk in raw.replace("\r", "\n").split("\n") for p in chunk.split(",")]
    else:
        return []
    seen = set()
    out: List[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out


def default_provider_entries(llm_yaml: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    """Build default built-in provider entries pre-populated from env / YAML defaults."""
    cfg = llm_yaml or {}
    ollama_url = str(cfg.get("ollama_url") or os.environ.get("OLLAMA_HOST") or "http://127.0.0.1:11434").strip()
    available = _clean_model_list(cfg.get("available_models"))
    return [
        {
            "id": "ollama",
            "name": "Ollama (Local & Cloud)",
            "kind": "local",
            "driver": "ollama",
            "enabled": True,
            "baseUrl": ollama_url,
            "apiKey": "",
            "models": available,
            "isBuiltin": True,
            "description": "Auto-discovers installed local Ollama models and signed-in :cloud tags.",
        },
        {
            "id": "huggingface_api",
            "name": "Hugging Face Inference API",
            "kind": "cloud",
            "driver": "huggingface_api",
            "enabled": bool(cfg.get("huggingface_api_key") or os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACEHUB_API_TOKEN")),
            "baseUrl": str(cfg.get("huggingface_base_url") or "https://router.huggingface.co/v1"),
            "apiKey": str(cfg.get("huggingface_api_key") or os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACEHUB_API_TOKEN") or ""),
            "models": _clean_model_list(cfg.get("huggingface_models")) or [
                "Qwen/Qwen2.5-Coder-32B-Instruct",
                "meta-llama/Llama-3.3-70B-Instruct",
                "deepseek-ai/DeepSeek-R1",
                "Qwen/Qwen2.5-VL-7B-Instruct",
            ],
            "isBuiltin": True,
            "description": "Cloud inference via Hugging Face Router (OpenAI-compatible /v1 API) with your HF token.",
        },
        {
            "id": "huggingface_local",
            "name": "Hugging Face Local (Transformers)",
            "kind": "local",
            "driver": "huggingface_local",
            "enabled": False,
            "baseUrl": str(cfg.get("huggingface_local_device") or "auto"),
            "apiKey": str(cfg.get("huggingface_api_key") or ""),
            "models": _clean_model_list(cfg.get("huggingface_local_models")) or [
                "Qwen/Qwen2.5-1.5B-Instruct",
            ],
            "isBuiltin": True,
            "description": "Run local Hugging Face Hub models or local directories directly with PyTorch Transformers.",
        },
        {
            "id": "lm_studio",
            "name": "LM Studio / Local /v1 Server",
            "kind": "local",
            "driver": "openai_compatible",
            "enabled": bool(cfg.get("custom_server_url")),
            "baseUrl": str(cfg.get("custom_server_url") or "http://127.0.0.1:1234/v1"),
            "apiKey": str(cfg.get("custom_server_key") or "local"),
            "models": _clean_model_list(cfg.get("custom_models")),
            "isBuiltin": True,
            "description": "LM Studio, llama.cpp server, vLLM, SGLang, Jan, or any local /v1 server.",
        },
        {
            "id": "llamacpp_local",
            "name": "Local GGUF File (llama.cpp)",
            "kind": "local",
            "driver": "llamacpp",
            "enabled": False,
            "baseUrl": str(cfg.get("llamacpp_model_path") or ""),
            "apiKey": "",
            "models": _clean_model_list(cfg.get("llamacpp_models")),
            "isBuiltin": True,
            "description": "Direct local .gguf file execution via llama-cpp-python (enter full path to .gguf in Base URL/Path).",
        },
        {
            "id": "openai",
            "name": "OpenAI",
            "kind": "cloud",
            "driver": "openai",
            "enabled": bool(cfg.get("openai_api_key") or os.environ.get("OPENAI_API_KEY")),
            "baseUrl": str(cfg.get("openai_base_url") or "https://api.openai.com/v1"),
            "apiKey": str(cfg.get("openai_api_key") or os.environ.get("OPENAI_API_KEY") or ""),
            "models": ["gpt-4o", "gpt-4.1", "o4-mini", "o3-mini"],
            "isBuiltin": True,
            "description": "OpenAI GPT-4o / GPT-4.1 / o-series API or compatible proxy.",
        },
        {
            "id": "anthropic",
            "name": "Anthropic Claude",
            "kind": "cloud",
            "driver": "anthropic",
            "enabled": bool(cfg.get("anthropic_api_key") or os.environ.get("ANTHROPIC_API_KEY")),
            "baseUrl": "https://api.anthropic.com",
            "apiKey": str(cfg.get("anthropic_api_key") or os.environ.get("ANTHROPIC_API_KEY") or ""),
            "models": ["claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219", "claude-3-5-haiku-20241022"],
            "isBuiltin": True,
            "description": "Anthropic Claude Messages API.",
        },
        {
            "id": "gemini",
            "name": "Google Gemini",
            "kind": "cloud",
            "driver": "gemini",
            "enabled": bool(cfg.get("gemini_api_key") or os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")),
            "baseUrl": "https://generativelanguage.googleapis.com",
            "apiKey": str(cfg.get("gemini_api_key") or os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""),
            "models": ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.1-pro-preview", "gemini-2.5-pro"],
            "isBuiltin": True,
            "description": "Google Gemini AI Studio API.",
        },
        {
            "id": "openrouter",
            "name": "OpenRouter",
            "kind": "cloud",
            "driver": "openrouter",
            "enabled": bool(cfg.get("openrouter_api_key") or os.environ.get("OPENROUTER_API_KEY")),
            "baseUrl": "https://openrouter.ai/api/v1",
            "apiKey": str(cfg.get("openrouter_api_key") or os.environ.get("OPENROUTER_API_KEY") or ""),
            "models": ["anthropic/claude-sonnet-4", "qwen/qwen3-coder", "google/gemini-2.5-pro"],
            "isBuiltin": True,
            "description": "Unified gateway to 300+ models through OpenRouter.",
        },
        {
            "id": "deepseek",
            "name": "DeepSeek",
            "kind": "cloud",
            "driver": "deepseek",
            "enabled": bool(cfg.get("deepseek_api_key") or os.environ.get("DEEPSEEK_API_KEY")),
            "baseUrl": "https://api.deepseek.com/v1",
            "apiKey": str(cfg.get("deepseek_api_key") or os.environ.get("DEEPSEEK_API_KEY") or ""),
            "models": ["deepseek-chat", "deepseek-reasoner"],
            "isBuiltin": True,
            "description": "DeepSeek V3 / R1 official API.",
        },
        {
            "id": "groq",
            "name": "Groq",
            "kind": "cloud",
            "driver": "groq",
            "enabled": bool(cfg.get("groq_api_key") or os.environ.get("GROQ_API_KEY")),
            "baseUrl": "https://api.groq.com/openai/v1",
            "apiKey": str(cfg.get("groq_api_key") or os.environ.get("GROQ_API_KEY") or ""),
            "models": ["llama-3.3-70b-versatile", "qwen-qwq-32b"],
            "isBuiltin": True,
            "description": "Ultra-fast Groq LPU inference API.",
        },
    ]


def default_llm_settings(llm_yaml: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Return complete default user LLM settings structure."""
    cfg = llm_yaml or {}
    default_prov = str(cfg.get("provider") or "ollama").strip().lower() or "ollama"
    if default_prov == "openai_compatible":
        default_prov = "lm_studio"
    return {
        "version": 2,
        "providers": default_provider_entries(cfg),
        "roles": {
            "general": {
                "providerId": default_prov,
                "model": str(cfg.get("model_name") or "qwen2.5:1.5b"),
            },
            "coding": {
                "providerId": "auto",
                "model": str(cfg.get("coding_model") or "auto"),
            },
            "vision": {
                "providerId": default_prov,
                "model": str(cfg.get("vision_model") or "llava:latest"),
            },
            "cybersecurity": {
                "providerId": "inherit",
                "model": "",
            },
            "trading": {
                "providerId": "inherit",
                "model": "",
            },
            "fast": {
                "providerId": "inherit",
                "model": "",
            },
        },
        "customPresets": [],
        "prompt_caching": {
            "enabled": True,
            "ttl_policy": "5m",
            "disabled_providers": [],
            "anthropic_automatic_caching": True,
            "anthropic_pin_prefix_breakpoint": True,
            "ollama_keep_alive": "5m",
            "openai_prompt_cache_mode": "auto",
            "enable_prewarm": False,
            "enable_keep_alive": False,
            "prewarm_on_typing": True,
            "compaction_token_threshold": 24000,
            "tool_result_max_chars": 3500,
            "low_hit_rate_threshold": 0.50,
            "max_keep_alive_cost_fraction": 0.50,
        },
    }


def _normalize_prompt_caching_settings(raw: Dict[str, Any], base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged = {**(base or {}), **(raw or {})}
    ttl = str(merged.get("ttl_policy") or "5m").strip().lower()
    if ttl not in ("5m", "1h", "auto"):
        ttl = "5m"
    mode = str(merged.get("openai_prompt_cache_mode") or "auto").strip().lower()
    if mode not in ("auto", "implicit", "explicit"):
        mode = "auto"

    def _to_int(val: Any, default: int, lo: int, hi: int) -> int:
        try:
            return max(lo, min(hi, int(val)))
        except (TypeError, ValueError):
            return default

    def _to_float(val: Any, default: float, lo: float, hi: float) -> float:
        try:
            return max(lo, min(hi, float(val)))
        except (TypeError, ValueError):
            return default

    return {
        "enabled": bool(merged.get("enabled", True)),
        "ttl_policy": ttl,
        "disabled_providers": _clean_model_list(merged.get("disabled_providers")),
        "anthropic_automatic_caching": bool(merged.get("anthropic_automatic_caching", True)),
        "anthropic_pin_prefix_breakpoint": bool(merged.get("anthropic_pin_prefix_breakpoint", True)),
        "ollama_keep_alive": str(merged.get("ollama_keep_alive") or "5m").strip() or "5m",
        "openai_prompt_cache_mode": mode,
        "enable_prewarm": bool(merged.get("enable_prewarm", False)),
        "enable_keep_alive": bool(merged.get("enable_keep_alive", False)),
        "prewarm_on_typing": bool(merged.get("prewarm_on_typing", True)),
        "compaction_token_threshold": _to_int(merged.get("compaction_token_threshold"), 24000, 2000, 500000),
        "tool_result_max_chars": _to_int(merged.get("tool_result_max_chars"), 3500, 400, 50000),
        "low_hit_rate_threshold": round(_to_float(merged.get("low_hit_rate_threshold"), 0.50, 0.0, 1.0), 4),
        "max_keep_alive_cost_fraction": round(_to_float(merged.get("max_keep_alive_cost_fraction"), 0.50, 0.05, 1.0), 4),
    }


def normalize_provider_entry(raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Sanitize a single provider configuration entry."""
    if not isinstance(raw, dict):
        return None
    pid = str(raw.get("id") or "").strip()
    if not pid:
        return None
    driver = str(raw.get("driver") or "openai_compatible").strip().lower()
    if driver == "google":
        driver = "gemini"
    if driver not in VALID_DRIVERS:
        driver = "openai_compatible"

    kind = str(raw.get("kind") or ("local" if driver in ("ollama", "huggingface_local", "llamacpp") else "cloud")).strip().lower()
    if kind not in ("local", "cloud"):
        kind = "cloud"

    return {
        "id": pid,
        "name": str(raw.get("name") or pid).strip() or pid,
        "kind": kind,
        "driver": driver,
        "enabled": bool(raw.get("enabled", True)),
        "baseUrl": str(raw.get("baseUrl") or raw.get("base_url") or "").strip(),
        "apiKey": str(raw.get("apiKey") or raw.get("api_key") or "").strip(),
        "models": _clean_model_list(raw.get("models")),
        "isBuiltin": bool(raw.get("isBuiltin", False)),
        "description": str(raw.get("description") or "").strip(),
    }


def merge_llm_settings(base: Dict[str, Any], incoming: Dict[str, Any]) -> Dict[str, Any]:
    """Deep-merge incoming partial settings onto normalized defaults, preserving custom providers."""
    out = copy.deepcopy(base)
    by_id: Dict[str, Dict[str, Any]] = {p["id"]: p for p in out.get("providers", []) if isinstance(p, dict) and p.get("id")}

    # Apply legacy flat keys if supplied (e.g. from Shilpi settings dialog or OpenCode)
    legacy_key_map = {
        "ollama_url": ("ollama", "baseUrl"),
        "ollamaUrl": ("ollama", "baseUrl"),
        "anthropic_api_key": ("anthropic", "apiKey"),
        "anthropicKey": ("anthropic", "apiKey"),
        "openai_api_key": ("openai", "apiKey"),
        "openaiKey": ("openai", "apiKey"),
        "gemini_api_key": ("gemini", "apiKey"),
        "geminiKey": ("gemini", "apiKey"),
        "openrouter_api_key": ("openrouter", "apiKey"),
        "openrouterKey": ("openrouter", "apiKey"),
        "deepseek_api_key": ("deepseek", "apiKey"),
        "deepseekKey": ("deepseek", "apiKey"),
        "groq_api_key": ("groq", "apiKey"),
        "groqKey": ("groq", "apiKey"),
        "huggingface_api_key": ("huggingface_api", "apiKey"),
        "huggingfaceKey": ("huggingface_api", "apiKey"),
        "custom_server_url": ("lm_studio", "baseUrl"),
        "customServerUrl": ("lm_studio", "baseUrl"),
        "custom_server_key": ("lm_studio", "apiKey"),
        "customServerKey": ("lm_studio", "apiKey"),
    }
    for flat_k, (pid, field_name) in legacy_key_map.items():
        if flat_k in incoming and incoming[flat_k] is not None and pid in by_id:
            val = str(incoming[flat_k]).strip()
            by_id[pid][field_name] = val
            if field_name == "apiKey" and val:
                by_id[pid]["enabled"] = True
            elif field_name == "baseUrl" and pid == "lm_studio" and val:
                by_id[pid]["enabled"] = True

    for models_k, pid in (
        ("custom_models", "lm_studio"),
        ("customModels", "lm_studio"),
        ("huggingfaceModels", "huggingface_api"),
        ("huggingface_models", "huggingface_api"),
        ("huggingfaceLocalModels", "huggingface_local"),
        ("huggingface_local_models", "huggingface_local"),
    ):
        if models_k in incoming and pid in by_id:
            parsed = _clean_model_list(incoming[models_k])
            if parsed or incoming[models_k] == "" or incoming[models_k] == []:
                by_id[pid]["models"] = parsed

    if isinstance(incoming.get("providers"), list):
        incoming_ids = set()
        rebuilt: List[Dict[str, Any]] = []
        for raw_p in incoming["providers"]:
            norm = normalize_provider_entry(raw_p)
            if not norm:
                continue
            incoming_ids.add(norm["id"])
            if norm["id"] in by_id:
                merged_p = {**by_id[norm["id"]], **norm}
                if (
                    norm["id"] == "gemini"
                    and merged_p.get("models") == ["gemini-2.5-pro", "gemini-2.5-flash"]
                ):
                    merged_p["models"] = list(by_id["gemini"]["models"])
                if not merged_p.get("description") and by_id[norm["id"]].get("description"):
                    merged_p["description"] = by_id[norm["id"]]["description"]
                rebuilt.append(merged_p)
            else:
                rebuilt.append(norm)
        # Keep any missing built-ins so user never loses built-in cards if older schema loaded
        for b_p in out.get("providers", []):
            if b_p["id"] not in incoming_ids and b_p.get("isBuiltin"):
                rebuilt.append(b_p)
        out["providers"] = rebuilt
    else:
        out["providers"] = list(by_id.values())

    # Role updates
    roles_in = incoming.get("roles")
    if isinstance(roles_in, dict):
        for rkey in ROLE_KEYS:
            rval = roles_in.get(rkey)
            if isinstance(rval, dict):
                pid = str(rval.get("providerId") or out["roles"][rkey]["providerId"]).strip() or "ollama"
                model = str(rval.get("model") if rval.get("model") is not None else out["roles"][rkey]["model"]).strip()
                out["roles"][rkey] = {"providerId": pid, "model": model}

    # Legacy role keys if passed directly
    if incoming.get("model_name"):
        out["roles"]["general"]["model"] = str(incoming["model_name"]).strip()
    if incoming.get("coding_model"):
        out["roles"]["coding"]["model"] = str(incoming["coding_model"]).strip()
    if incoming.get("vision_model"):
        out["roles"]["vision"]["model"] = str(incoming["vision_model"]).strip()

    if isinstance(incoming.get("prompt_caching"), dict):
        base_pc = out.get("prompt_caching") if isinstance(out.get("prompt_caching"), dict) else {}
        out["prompt_caching"] = _normalize_prompt_caching_settings(incoming["prompt_caching"], base_pc)

    return out


def flatten_settings_to_llm_config(settings: Dict[str, Any], base_llm_cfg: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Project rich user settings back into flat `config['llm']` keys for full backwards compatibility."""
    merged = copy.deepcopy(base_llm_cfg or {})
    providers = settings.get("providers") or []
    by_id = {p.get("id"): p for p in providers if isinstance(p, dict) and p.get("id")}
    roles = settings.get("roles") or {}

    gen_role = roles.get("general") or {}
    coding_role = roles.get("coding") or {}
    vision_role = roles.get("vision") or {}

    gen_prov_id = str(gen_role.get("providerId") or "ollama").strip()
    gen_prov = by_id.get(gen_prov_id, {})
    gen_driver = str(gen_prov.get("driver") or gen_prov_id or "ollama")

    merged["providers"] = providers
    merged["roles"] = roles
    if isinstance(settings.get("prompt_caching"), dict):
        merged["prompt_caching"] = copy.deepcopy(settings["prompt_caching"])
    merged["provider"] = gen_driver
    merged["provider_id"] = gen_prov_id
    merged["model_name"] = str(gen_role.get("model") or merged.get("model_name") or "qwen2.5:1.5b")

    coding_prov_raw = str(coding_role.get("providerId") or "auto").strip()
    coding_model_raw = str(coding_role.get("model") or "").strip()
    if coding_prov_raw.lower() == "inherit":
        merged["coding_provider_id"] = gen_prov_id
        merged["coding_model"] = merged["model_name"]
    elif coding_prov_raw.lower() == "auto" or coding_model_raw.lower() == "auto" or not coding_model_raw:
        merged["coding_provider_id"] = coding_prov_raw or "auto"
        merged["coding_model"] = coding_model_raw or "auto"
    else:
        merged["coding_provider_id"] = coding_prov_raw
        merged["coding_model"] = coding_model_raw

    vision_prov_raw = str(vision_role.get("providerId") or gen_prov_id).strip()
    vision_model_raw = str(vision_role.get("model") or "").strip()
    if vision_prov_raw.lower() == "inherit":
        merged["vision_provider_id"] = gen_prov_id
        merged["vision_model"] = merged["model_name"]
    else:
        merged["vision_provider_id"] = vision_prov_raw or gen_prov_id
        merged["vision_model"] = vision_model_raw or str(merged.get("vision_model") or "llava:latest")

    # Populate convenience provider keys
    ollama_p = by_id.get("ollama", {})
    if ollama_p.get("enabled", True) and ollama_p.get("baseUrl"):
        merged["ollama_url"] = ollama_p["baseUrl"]

    lm_p = by_id.get("lm_studio", {})
    if lm_p.get("enabled") and lm_p.get("baseUrl"):
        merged["custom_server_url"] = lm_p["baseUrl"]
        merged["custom_server_key"] = lm_p.get("apiKey") or "local"
        merged["custom_models"] = ", ".join(lm_p.get("models") or [])
    else:
        merged["custom_server_url"] = ""
        merged["custom_server_key"] = ""
        merged["custom_models"] = ""

    key_mapping = {
        "openai": "openai_api_key",
        "anthropic": "anthropic_api_key",
        "gemini": "gemini_api_key",
        "openrouter": "openrouter_api_key",
        "deepseek": "deepseek_api_key",
        "groq": "groq_api_key",
        "huggingface_api": "huggingface_api_key",
    }
    for pid, flat_key in key_mapping.items():
        if pid in by_id:
            p = by_id[pid]
            merged[flat_key] = p["apiKey"] if (p.get("enabled", True) and p.get("apiKey")) else ""

    hf_api = by_id.get("huggingface_api", {})
    if hf_api.get("baseUrl"):
        merged["huggingface_base_url"] = hf_api["baseUrl"]
    merged["huggingface_models"] = hf_api.get("models") or []

    # Active general provider api_key / base_url convenience fields
    if gen_prov:
        merged["api_key"] = (gen_prov.get("apiKey") if gen_prov.get("enabled", True) else "") or "ollama"
        if gen_prov.get("baseUrl"):
            merged["base_url"] = gen_prov["baseUrl"]
        else:
            merged.pop("base_url", None)

    return merged


def load_llm_settings(
    base_yaml_cfg: Optional[Dict[str, Any]] = None,
    settings_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Load persistent user LLM settings, merged over defaults & settings.yaml."""
    path = settings_path or DEFAULT_SETTINGS_PATH
    llm_yaml = (base_yaml_cfg or {}).get("llm", {}) or {}
    defaults = default_llm_settings(llm_yaml)
    if path.exists():
        try:
            with open(path, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                return merge_llm_settings(defaults, saved)
        except Exception as exc:
            logger.warning(f"Could not read user LLM settings at {path}: {exc}")
    return defaults


def save_llm_settings(
    incoming: Dict[str, Any],
    base_yaml_cfg: Optional[Dict[str, Any]] = None,
    settings_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Merge, persist atomically, and return normalized user LLM settings."""
    path = settings_path or DEFAULT_SETTINGS_PATH
    current = load_llm_settings(base_yaml_cfg=base_yaml_cfg, settings_path=path)
    updated = merge_llm_settings(current, incoming)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(updated, f, indent=2, ensure_ascii=False)
    os.replace(tmp_path, path)
    return updated


def apply_user_llm_settings_to_config(
    app_config: Optional[Dict[str, Any]],
    settings_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Load persisted user LLM settings and inject them into `app_config['llm']`."""
    cfg = app_config if isinstance(app_config, dict) else {}
    base_llm = cfg.get("llm", {}) or {}
    settings = load_llm_settings(base_yaml_cfg=cfg, settings_path=settings_path)
    cfg["llm"] = flatten_settings_to_llm_config(settings, base_llm)
    return settings


def get_runtime_llm_config(app_config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Return latest merged `llm` dict (safe even outside FastAPI server lifecycle)."""
    cfg = copy.deepcopy(app_config) if isinstance(app_config, dict) else {}
    if "llm" not in cfg or not isinstance(cfg.get("llm"), dict):
        yaml_path = resolve_config_file("agent/config/settings.yaml")
        if yaml_path.exists():
            try:
                import yaml
                with open(yaml_path, "r", encoding="utf-8") as f:
                    loaded = yaml.safe_load(os.path.expandvars(f.read())) or {}
                if isinstance(loaded, dict):
                    cfg = {**loaded, **cfg}
            except Exception:
                pass
    apply_user_llm_settings_to_config(cfg)
    return cfg
