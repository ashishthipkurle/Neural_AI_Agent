"""
Unified LLM Provider — universal multi-model factory & runtime invoker.

Supports:
- Local runners: Ollama (local & :cloud tags), LM Studio / llama.cpp / vLLM / SGLang (/v1),
  Hugging Face Local (Transformers + PyTorch), and Local GGUF files (llama-cpp-python)
- Cloud APIs: Hugging Face Inference Router/API, OpenAI, Anthropic Claude, Google Gemini,
  OpenRouter, DeepSeek, Groq, plus arbitrary user-defined custom providers
"""

from __future__ import annotations

import asyncio as _asyncio
import base64 as _base64
import logging
import os
import re as _re
import time as _time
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
    "qwen2.5-vl",
    "qwen3-vl",
    "minicpm-v",
    "moondream",
    "bakllava",
    "gemma3",
    "pixtral",
    "kimi-k2",
)

_DEFAULT_OPENAI_URLS: Dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "groq": "https://api.groq.com/openai/v1",
    "deepseek": "https://api.deepseek.com/v1",
    "huggingface_api": "https://router.huggingface.co/v1",
}

_ENV_API_KEYS: Dict[str, Tuple[str, ...]] = {
    "openai": ("OPENAI_API_KEY",),
    "anthropic": ("ANTHROPIC_API_KEY",),
    "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
    "openrouter": ("OPENROUTER_API_KEY",),
    "deepseek": ("DEEPSEEK_API_KEY",),
    "groq": ("GROQ_API_KEY",),
    "huggingface_api": ("HF_TOKEN", "HUGGINGFACEHUB_API_TOKEN"),
}

_LOCAL_HF_PIPELINE_CACHE: Dict[str, Tuple[Any, Any]] = {}
_LLAMACPP_CACHE: Dict[str, Any] = {}


class _LocalAdapterChatModel:
    """Minimal LangChain-compatible chat model adapter for local Transformers / GGUF runners."""

    def __init__(self, driver: str, model_id: str, base_url: str = "", api_key: str = "", temperature: float = 0.2, max_tokens: int = 2048):
        self.driver = driver
        self.model = model_id
        self.base_url = base_url
        self.api_key = api_key
        self.temperature = temperature
        self.max_tokens = max_tokens

    def invoke(self, messages: Any, **_kwargs: Any) -> Any:
        from langchain_core.messages import AIMessage

        prompt_msgs = _normalize_lc_messages(messages)
        if self.driver == "huggingface_local":
            text = _run_huggingface_local(
                model_id=self.model,
                messages=prompt_msgs,
                device_pref=self.base_url or "auto",
                token=self.api_key or None,
                temperature=self.temperature,
                max_tokens=self.max_tokens,
            )
        elif self.driver == "llamacpp":
            text = _run_llamacpp_local(
                model_path=self.base_url or self.model,
                messages=prompt_msgs,
                temperature=self.temperature,
                max_tokens=self.max_tokens,
            )
        else:
            raise ValueError(f"Unsupported local adapter driver: {self.driver}")
        return AIMessage(content=text)

    async def ainvoke(self, messages: Any, **kwargs: Any) -> Any:
        return await _asyncio.to_thread(self.invoke, messages, **kwargs)


def _normalize_lc_messages(messages: Any) -> List[Dict[str, str]]:
    """Convert LangChain BaseMessage list or dict list or string into role/content dicts."""
    if isinstance(messages, str):
        return [{"role": "user", "content": messages}]
    out: List[Dict[str, str]] = []
    for msg in messages or []:
        if isinstance(msg, dict):
            role = str(msg.get("role") or "user")
            content = msg.get("content")
        else:
            msg_type = getattr(msg, "type", "") or msg.__class__.__name__.lower()
            if "system" in msg_type:
                role = "system"
            elif "ai" in msg_type or "assistant" in msg_type:
                role = "assistant"
            else:
                role = "user"
            content = getattr(msg, "content", "")
        if isinstance(content, list):
            parts = [str(p.get("text", "")) for p in content if isinstance(p, dict) and p.get("type") == "text"]
            text = "\n".join(parts)
        else:
            text = str(content or "")
        out.append({"role": role, "content": text})
    return out


def _format_messages_as_prompt(messages: List[Dict[str, Any]]) -> str:
    """Format chat messages cleanly for plain-text local generators."""
    chunks: List[str] = []
    for m in messages:
        role = str(m.get("role") or "user").capitalize()
        content = m.get("content")
        if isinstance(content, list):
            content = "\n".join(str(p.get("text", "")) for p in content if isinstance(p, dict) and p.get("type") == "text")
        chunks.append(f"{role}: {content}")
    chunks.append("Assistant:")
    return "\n\n".join(chunks)


def _run_huggingface_local(
    model_id: str,
    messages: List[Dict[str, Any]],
    device_pref: str = "auto",
    token: Optional[str] = None,
    temperature: float = 0.2,
    max_tokens: int = 1024,
) -> str:
    """Execute text generation using locally installed Hugging Face Transformers + PyTorch."""
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer
    except ImportError as exc:
        raise RuntimeError(
            "Local Hugging Face execution requires `transformers` and `torch` installed in this Python environment."
        ) from exc

    cache_key = f"{model_id}::{device_pref}"
    if cache_key not in _LOCAL_HF_PIPELINE_CACHE:
        tok_kwargs: Dict[str, Any] = {}
        mdl_kwargs: Dict[str, Any] = {}
        if token:
            tok_kwargs["token"] = token
            mdl_kwargs["token"] = token
        tokenizer = AutoTokenizer.from_pretrained(model_id, **tok_kwargs)
        has_cuda = torch.cuda.is_available()
        if device_pref == "cpu":
            mdl_kwargs["torch_dtype"] = torch.float32
        elif device_pref == "cuda" or (device_pref == "auto" and has_cuda):
            mdl_kwargs["torch_dtype"] = torch.float16
            mdl_kwargs["device_map"] = "auto"
        else:
            mdl_kwargs["torch_dtype"] = torch.float32
        model = AutoModelForCausalLM.from_pretrained(model_id, **mdl_kwargs)
        if device_pref == "cuda" and "device_map" not in mdl_kwargs and has_cuda:
            model = model.to("cuda")
        _LOCAL_HF_PIPELINE_CACHE[cache_key] = (tokenizer, model)

    tokenizer, model = _LOCAL_HF_PIPELINE_CACHE[cache_key]
    clean_msgs = []
    for m in messages:
        c = m.get("content", "")
        if isinstance(c, list):
            c = "\n".join(str(p.get("text", "")) for p in c if isinstance(p, dict) and p.get("type") == "text")
        clean_msgs.append({"role": m.get("role", "user"), "content": str(c)})

    if hasattr(tokenizer, "apply_chat_template") and getattr(tokenizer, "chat_template", None):
        prompt_text = tokenizer.apply_chat_template(clean_msgs, tokenize=False, add_generation_prompt=True)
    else:
        prompt_text = _format_messages_as_prompt(clean_msgs)

    inputs = tokenizer(prompt_text, return_tensors="pt")
    target_device = next(model.parameters()).device
    inputs = {k: v.to(target_device) for k, v in inputs.items()}
    gen_kwargs: Dict[str, Any] = {
        "max_new_tokens": max(32, int(max_tokens)),
        "pad_token_id": tokenizer.eos_token_id,
    }
    if temperature and temperature > 0:
        gen_kwargs["do_sample"] = True
        gen_kwargs["temperature"] = float(temperature)
    else:
        gen_kwargs["do_sample"] = False

    with torch.no_grad():
        output_ids = model.generate(**inputs, **gen_kwargs)
    prompt_len = inputs["input_ids"].shape[1]
    generated_ids = output_ids[0][prompt_len:]
    return tokenizer.decode(generated_ids, skip_special_tokens=True).strip()


def _run_llamacpp_local(
    model_path: str,
    messages: List[Dict[str, Any]],
    temperature: float = 0.2,
    max_tokens: int = 1024,
) -> str:
    """Execute a local `.gguf` file using llama-cpp-python when installed."""
    if not model_path or not os.path.exists(model_path):
        raise ValueError(f"GGUF model file not found: '{model_path}'. Set a valid .gguf path or use LM Studio / Ollama / llama.cpp server.")
    try:
        from llama_cpp import Llama
    except ImportError as exc:
        raise RuntimeError(
            "`llama-cpp-python` is not installed in this Python environment. "
            "Either install `llama-cpp-python`, or run `llama-server` / LM Studio / Ollama and configure its /v1 URL."
        ) from exc

    if model_path not in _LLAMACPP_CACHE:
        _LLAMACPP_CACHE[model_path] = Llama(model_path=model_path, n_ctx=4096, n_gpu_layers=-1, verbose=False)
    llm = _LLAMACPP_CACHE[model_path]
    clean_msgs = []
    for m in messages:
        c = m.get("content", "")
        if isinstance(c, list):
            c = "\n".join(str(p.get("text", "")) for p in c if isinstance(p, dict) and p.get("type") == "text")
        clean_msgs.append({"role": m.get("role", "user"), "content": str(c)})
    if hasattr(llm, "create_chat_completion"):
        res = llm.create_chat_completion(messages=clean_msgs, temperature=float(temperature), max_tokens=int(max_tokens))
        return str(res["choices"][0]["message"]["content"] or "").strip()
    out = llm(_format_messages_as_prompt(clean_msgs), max_tokens=int(max_tokens), temperature=float(temperature))
    return str(out["choices"][0]["text"] or "").strip()


def _get_provider_entries(config: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Return configured provider dictionaries from `config['llm']['providers']`."""
    llm_cfg = (config or {}).get("llm", {}) or {}
    provs = llm_cfg.get("providers")
    if isinstance(provs, list):
        return [p for p in provs if isinstance(p, dict) and p.get("id")]
    return []


def _find_provider_entry(config: Optional[Dict[str, Any]], provider_id: str) -> Optional[Dict[str, Any]]:
    """Find a configured provider entry matching `provider_id` (case-insensitive)."""
    pid_low = (provider_id or "").strip().lower()
    if not pid_low:
        return None
    for p in _get_provider_entries(config):
        if str(p.get("id", "")).strip().lower() == pid_low:
            return p
    return None


def _normalize_v1_url(raw_url: str, fallback: str = "") -> str:
    clean = (raw_url or fallback or "").strip().rstrip("/")
    if not clean:
        return ""
    if _re.search(r"/v\d+$", clean, _re.IGNORECASE):
        return clean
    return f"{clean}/v1"


def _strip_trailing_api_version(raw_url: str, fallback: str) -> str:
    """Normalize root API URLs by removing accidental trailing /v1 or /v1beta suffixes."""
    clean = (raw_url or fallback or "").strip().rstrip("/")
    clean = _re.sub(r"/v\d+(?:alpha|beta)?$", "", clean, flags=_re.IGNORECASE).rstrip("/")
    return clean or fallback.rstrip("/")


def is_vision_capable_model(provider: str, model_name: str) -> bool:
    """Return True if the provider/model can accept multimodal image inputs natively."""
    low = (model_name or "").lower()
    prov = (provider or "").lower()
    if prov == "anthropic":
        return "claude-3" in low or "claude-sonnet-4" in low or "claude-opus-4" in low or "claude-4" in low
    if prov == "openai":
        return any(tok in low for tok in ("gpt-4o", "gpt-4.1", "gpt-4.5", "gpt-5", "o1", "o3", "o4", "vision")) and "mini" not in low.replace("gpt-4o-mini", "")
    if prov in ("gemini", "google"):
        return "gemini" in low
    return any(tok in low for tok in _VISION_MODEL_TOKENS)


def _strip_known_prefix(raw: str, providers: List[Dict[str, Any]]) -> Tuple[Optional[str], str]:
    """Parse `<provider_id>:<model>` or `<provider_id>/<model>` when prefix names a known provider/driver."""
    known_drivers = {
        "anthropic",
        "openai",
        "gemini",
        "google",
        "ollama",
        "openrouter",
        "groq",
        "deepseek",
        "huggingface_api",
        "huggingface_local",
        "huggingface",
        "hf",
        "local_custom",
        "custom",
        "lm_studio",
        "llamacpp",
        "llamacpp_local",
        "openai_compatible",
    }
    prov_ids = {str(p.get("id", "")).strip().lower(): str(p.get("id", "")).strip() for p in providers}

    for sep in (":", "/"):
        if sep in raw:
            prefix, rest = raw.split(sep, 1)
            plow = prefix.strip().lower()
            # Keep Ollama repo tags like qwen2.5:1.5b or openrouter org/model intact if prefix isn't a provider ID
            if plow in prov_ids or plow in known_drivers:
                mapped = prov_ids.get(plow, plow)
                if mapped == "google":
                    mapped = "gemini"
                elif mapped in ("huggingface", "hf"):
                    mapped = "huggingface_api"
                elif mapped in ("local_custom", "custom"):
                    mapped = "lm_studio" if "lm_studio" in prov_ids else "openai_compatible"
                return mapped, rest.strip()
    return None, raw


def infer_provider_and_model(
    model_name: Optional[str],
    config: Optional[Dict[str, Any]] = None,
    provider_override: Optional[str] = None,
) -> Tuple[str, str]:
    """Infer `(provider_or_driver, clean_model_name)` from model identifier, configured providers, or config."""
    llm_cfg = (config or {}).get("llm", {}) or {}
    providers = _get_provider_entries(config)

    raw = (model_name or "").strip()
    if not raw or raw.lower() == "auto":
        raw = (
            llm_cfg.get("coding_model")
            or llm_cfg.get("model_name")
            or "deepseek-coder:6.7b"
        )

    if provider_override and provider_override.strip().lower() not in ("", "auto", "inherit"):
        p_ov = provider_override.strip()
        p_low = p_ov.lower()
        if p_low == "google":
            p_ov = "gemini"
        elif p_low in ("huggingface", "hf"):
            p_ov = "huggingface_api"
        pref_prov, stripped = _strip_known_prefix(raw, providers)
        # Only strip when prefix names this exact overridden provider (keep vendor slashes like `openai/gpt-oss-20b` on Groq/OpenRouter)
        if pref_prov and pref_prov.lower() == p_ov.lower():
            return p_ov, stripped
        return p_ov, raw

    low = raw.lower()
    if ":" in raw and not low.endswith(":cloud"):
        prefixed_prov, stripped_model = _strip_known_prefix(raw, providers)
        if prefixed_prov:
            return prefixed_prov, stripped_model

    # Explicit Ollama cloud tags like gpt-oss:20b-cloud, glm-5:cloud, minimax-m2:cloud or local repo:tag stay Ollama
    if low.endswith(":cloud") or "-cloud" in low:
        return "ollama", raw

    # Match against explicitly listed models inside enabled user/custom providers before slash-prefix fallback
    for p in providers:
        if not p.get("enabled", True):
            continue
        p_models = [str(m).strip() for m in (p.get("models") or [])]
        if raw in p_models or any(pm.lower() == low for pm in p_models):
            return str(p["id"]), raw

    prefixed_prov, stripped_model = _strip_known_prefix(raw, providers)
    if prefixed_prov:
        return prefixed_prov, stripped_model

    if ":" in low and "/" not in low:
        return "ollama", raw

    if low.startswith("claude") and (
        os.environ.get("ANTHROPIC_API_KEY")
        or llm_cfg.get("anthropic_api_key")
        or (_find_provider_entry(config, "anthropic") or {}).get("apiKey")
    ):
        return "anthropic", raw
    if low.startswith(("gpt-4", "gpt-5", "gpt-3.5", "o1", "o3", "o4")) and (
        os.environ.get("OPENAI_API_KEY")
        or llm_cfg.get("openai_api_key")
        or (_find_provider_entry(config, "openai") or {}).get("apiKey")
    ):
        return "openai", raw
    if low.startswith("gemini") and (
        os.environ.get("GEMINI_API_KEY")
        or os.environ.get("GOOGLE_API_KEY")
        or llm_cfg.get("gemini_api_key")
        or (_find_provider_entry(config, "gemini") or {}).get("apiKey")
    ):
        return "gemini", raw

    # HuggingFace repo ID heuristic (`org/model`) when HF API or local is enabled
    if "/" in raw and not low.startswith(("anthropic/", "openai/", "google/", "openrouter/")):
        hf_api_p = _find_provider_entry(config, "huggingface_api")
        if hf_api_p and hf_api_p.get("enabled") and (hf_api_p.get("apiKey") or llm_cfg.get("huggingface_api_key")):
            return "huggingface_api", raw
        hf_local_p = _find_provider_entry(config, "huggingface_local")
        if hf_local_p and hf_local_p.get("enabled"):
            return "huggingface_local", raw

    cfg_provider = (llm_cfg.get("provider_id") or llm_cfg.get("provider") or "ollama").strip()
    cfg_entry = _find_provider_entry(config, cfg_provider)
    cfg_driver = str(cfg_entry.get("driver") if cfg_entry else cfg_provider).lower()
    if cfg_driver != "ollama" and not (":" in low and "/" not in low):
        return cfg_provider, raw

    return "ollama", raw


def resolve_provider_connection(
    config: Optional[Dict[str, Any]] = None,
    *,
    model_name: Optional[str] = None,
    role: Optional[str] = None,
    provider_override: Optional[str] = None,
    api_key_override: Optional[str] = None,
    base_url_override: Optional[str] = None,
) -> Dict[str, Any]:
    """Resolve complete provider connection metadata `(provider_id, driver, model_name, api_key, base_url)`."""
    cfg = config or {}
    llm_cfg = cfg.get("llm", {}) or {}
    roles = llm_cfg.get("roles") or {}

    chosen_model = (model_name or "").strip()
    chosen_provider = (provider_override or "").strip()

    if role and isinstance(roles, dict):
        role_cfg = roles.get(role)
        if isinstance(role_cfg, dict):
            rp = str(role_cfg.get("providerId") or "").strip()
            rm = str(role_cfg.get("model") or "").strip()
            if rp.lower() == "inherit" or (not rm and rp.lower() != "auto" and role != "general"):
                gen_cfg = roles.get("general") or {}
                eff_rp = str(gen_cfg.get("providerId") or llm_cfg.get("provider_id") or llm_cfg.get("provider") or "ollama").strip()
                eff_rm = str(gen_cfg.get("model") or llm_cfg.get("model_name") or "qwen2.5:1.5b").strip()
            else:
                eff_rp = rp
                eff_rm = rm

            wants_role_default = (not chosen_model) or chosen_model.lower() in ("auto", "inherit")
            matches_role_model = bool(eff_rm and chosen_model and chosen_model.strip() == eff_rm.strip())
            if wants_role_default and eff_rm and eff_rm.lower() != "auto":
                chosen_model = eff_rm
            if not chosen_provider and eff_rp and eff_rp.lower() not in ("auto", "inherit"):
                if wants_role_default or matches_role_model:
                    chosen_provider = eff_rp

    if not chosen_model:
        if role == "vision":
            chosen_model = str(llm_cfg.get("vision_model") or llm_cfg.get("model_name") or "llava:latest")
        elif role == "coding":
            chosen_model = str(llm_cfg.get("coding_model") or llm_cfg.get("model_name") or "deepseek-coder:6.7b")
        else:
            chosen_model = str(llm_cfg.get("model_name") or "qwen2.5:1.5b")

    prov_or_driver, resolved_model = infer_provider_and_model(
        chosen_model,
        cfg,
        provider_override=chosen_provider or None,
    )

    entry = _find_provider_entry(cfg, prov_or_driver)
    if entry is None and prov_or_driver in ("openai_compatible", "local_custom", "custom"):
        entry = _find_provider_entry(cfg, "lm_studio")

    driver = str(entry.get("driver") if entry else prov_or_driver).strip().lower()
    if driver == "google":
        driver = "gemini"
    if driver in ("huggingface", "hf"):
        driver = "huggingface_api"

    provider_id = str(entry.get("id") if entry else prov_or_driver).strip()

    # Resolve API key
    api_key = (api_key_override or "").strip()
    entry_enabled = True if entry is None else bool(entry.get("enabled", True))
    if not api_key and entry and entry_enabled:
        api_key = str(entry.get("apiKey") or "").strip()
    if not api_key and entry_enabled:
        if driver == "anthropic":
            api_key = str(llm_cfg.get("anthropic_api_key") or "")
        elif driver == "openai":
            api_key = str(
                llm_cfg.get("openai_api_key")
                or (llm_cfg.get("api_key") if str(llm_cfg.get("provider") or "").lower() == "openai" else "")
                or ""
            )
        elif driver in ("openrouter", "deepseek", "groq", "huggingface_api"):
            api_key = str(llm_cfg.get(f"{driver}_api_key") or "")
        elif driver == "gemini":
            api_key = str(llm_cfg.get("gemini_api_key") or "")
        elif driver == "openai_compatible":
            api_key = str(llm_cfg.get("custom_server_key") or "")
    if not api_key and entry_enabled:
        for env_name in _ENV_API_KEYS.get(driver, ()):
            env_val = os.environ.get(env_name, "").strip()
            if env_val:
                api_key = env_val
                break
    if driver == "ollama" and api_key == "ollama":
        api_key = ""

    # Resolve Base URL / local path
    base_url = (base_url_override or "").strip()
    if not base_url and entry:
        base_url = str(entry.get("baseUrl") or "").strip()
    if not base_url:
        if driver == "ollama":
            base_url = str(llm_cfg.get("ollama_url") or "http://127.0.0.1:11434")
        elif driver == "openai_compatible":
            base_url = str(llm_cfg.get("custom_server_url") or llm_cfg.get("base_url") or "")
        elif driver in _DEFAULT_OPENAI_URLS:
            base_url = _DEFAULT_OPENAI_URLS[driver]

    is_local = (
        str(entry.get("kind", "")).lower() == "local"
        if entry and entry.get("kind")
        else driver in ("ollama", "huggingface_local", "llamacpp")
        or ("127.0.0.1" in base_url or "localhost" in base_url)
    )

    return {
        "provider_id": provider_id,
        "driver": driver,
        "model_name": resolved_model,
        "api_key": api_key,
        "base_url": base_url,
        "is_local": is_local,
        "display_name": str(entry.get("name") if entry else provider_id),
    }


def is_thinking_capable_model(provider: str, model_name: str) -> bool:
    """Return True if the model supports explicit chain-of-thought / thinking reasoning."""
    low = (model_name or "").lower()
    if provider == "anthropic":
        return any(tok in low for tok in ("claude-3-7", "claude-3.7", "claude-sonnet-4", "claude-opus-4", "claude-4"))
    if provider == "openai":
        return any(tok in low for tok in ("o1", "o3", "o4", "gpt-5"))
    if provider in ("gemini", "google"):
        return "gemini-2.5" in low or "gemini-3" in low or "thinking" in low
    return any(
        tok in low
        for tok in (
            "deepseek-r1",
            "deepseek-reasoner",
            "qwq",
            "qwen3",
            "gpt-oss",
            "kimi-k2",
            "glm-5",
            "minimax-m2",
            "cogito",
            "magistral",
            "thinking",
        )
    )


def _infer_param_label(model_name: str, param_size: str = "") -> Optional[str]:
    """Return clean parameter badge (e.g. '3.8B', '480B', '230B MoE') from Ollama details or model ID."""
    clean = (param_size or "").strip().upper()
    if clean:
        return clean
    low = (model_name or "").lower()
    if "minimax-m2" in low:
        return "230B MoE"
    if "phi3:mini" in low or "phi-3-mini" in low:
        return "3.8B"
    if "deepseek-coder:6.7b" in low:
        return "6.7B"
    m = _re.search(r"(\d+(?:\.\d+)?[bm])(?=$|[^a-z0-9])", low)
    if m:
        return m.group(1).upper()
    return None


def _model_capabilities(provider: str, model_name: str, *, is_local: Optional[bool] = None) -> Dict[str, Any]:
    """Compute context limits, vision, thinking, and native tool-calling capability heuristics."""
    low = model_name.lower()
    prov_low = (provider or "").lower()
    is_small_local = (
        (prov_low in ("ollama", "huggingface_local", "llamacpp") or bool(is_local))
        and any(tok in low for tok in ("1.5b", "0.5b", "1.3b", "3b", "3.8b", "phi3", "phi-3", ":mini", "tiny"))
    )
    if prov_low == "ollama":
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
    elif prov_low in ("huggingface_local", "llamacpp"):
        num_ctx, num_predict = 4096, 2048
        supports_native_tools = False
    else:
        num_ctx, num_predict = 32768, 8192
        supports_native_tools = prov_low not in ("huggingface_api",) or any(
            tok in low for tok in ("qwen", "llama-3.1", "llama-3.3", "mistral", "deepseek")
        )

    return {
        "provider": prov_low,
        "model_name": model_name,
        "is_small_local": is_small_local,
        "supports_native_tools": supports_native_tools,
        "supports_vision": is_vision_capable_model(prov_low, model_name),
        "supports_thinking": is_thinking_capable_model(prov_low, model_name),
        "num_ctx": num_ctx,
        "num_predict": num_predict,
    }


def resolve_coding_llm(
    config: Optional[Dict[str, Any]] = None,
    *,
    model_name: Optional[str] = None,
    tools: Optional[List[Any]] = None,
    temperature: float = 0.1,
    timeout: Optional[int] = None,
    provider_override: Optional[str] = None,
    api_key_override: Optional[str] = None,
    base_url_override: Optional[str] = None,
    role: Optional[str] = None,
    session_id: Optional[str] = None,
) -> Tuple[Any, Any, Dict[str, Any]]:
    """Build `(raw_llm, bound_llm_or_raw, meta)` for any supported LLM provider & model."""
    from agent.core.llm.cache_config import load_prompt_caching_policy
    from agent.core.llm.cache_strategy import CachingChatModelWrapper, resolve_model_init_cache_kwargs
    from agent.core.llm.prompt_builder import _extract_tool_schema, sort_tools_deterministically

    conn = resolve_provider_connection(
        config,
        model_name=model_name,
        role=role,
        provider_override=provider_override,
        api_key_override=api_key_override,
        base_url_override=base_url_override,
    )
    driver = conn["driver"]
    resolved_model = conn["model_name"]
    api_key = conn["api_key"]
    base_url = conn["base_url"]
    meta = _model_capabilities(driver, resolved_model, is_local=conn["is_local"])
    meta["provider_id"] = conn["provider_id"]

    caching_policy = load_prompt_caching_policy(config)
    init_cache_kw = resolve_model_init_cache_kwargs(
        driver,
        resolved_model,
        config=config,
        policy=caching_policy,
        session_id=session_id,
    )

    provider_transport = "auto"
    raw_llm: Any = None
    if driver == "anthropic":
        from langchain_anthropic import ChatAnthropic

        if not api_key:
            raise ValueError("Anthropic API key is required for Claude models (configure it in Settings).")
        req_timeout = int(timeout) if timeout and int(timeout) > 0 else 300
        kw: Dict[str, Any] = {
            "model": resolved_model,
            "api_key": api_key,
            "temperature": temperature,
            "max_tokens": meta["num_predict"],
            "timeout": req_timeout,
        }
        if base_url and base_url.rstrip("/") != "https://api.anthropic.com":
            kw["base_url"] = base_url.rstrip("/")
            provider_transport = "openrouter" if "openrouter" in base_url.lower() else "auto"
        else:
            provider_transport = "direct_anthropic"
        raw_llm = ChatAnthropic(**kw)
    elif driver in ("openai", "openai_compatible", "openrouter", "groq", "deepseek", "huggingface_api"):
        from langchain_openai import ChatOpenAI

        effective_url = base_url or _DEFAULT_OPENAI_URLS.get(driver, "")
        if driver == "openai_compatible" and effective_url:
            effective_url = _normalize_v1_url(effective_url)
        elif driver == "huggingface_api":
            effective_url = _normalize_v1_url(effective_url or "https://router.huggingface.co/v1")

        if not api_key and driver != "openai_compatible":
            label = "Hugging Face API token" if driver == "huggingface_api" else f"API key for '{conn['display_name']}'"
            raise ValueError(f"{label} is required (configure it in Settings).")
        if driver == "openai_compatible" and not effective_url:
            raise ValueError(f"Base URL is required for custom provider '{conn['display_name']}'.")

        req_timeout = int(timeout) if timeout and int(timeout) > 0 else 300
        kwargs: Dict[str, Any] = {
            "model": resolved_model,
            "api_key": api_key or "not-needed",
            "temperature": temperature,
            "max_tokens": meta["num_predict"],
            "timeout": req_timeout,
            # Avoid `br` Content-Encoding with httpx2/brotli decoder mismatch on Windows Python 3.13
            "default_headers": {"Accept-Encoding": "gzip, deflate"},
        }
        if effective_url:
            kwargs["base_url"] = effective_url
        if driver == "openai":
            if "prompt_cache_options" in init_cache_kw:
                kwargs["prompt_cache_options"] = init_cache_kw["prompt_cache_options"]
            elif "model_kwargs" in init_cache_kw:
                kwargs["model_kwargs"] = init_cache_kw["model_kwargs"]
        provider_transport = driver
        raw_llm = ChatOpenAI(**kwargs)
    elif driver == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI

        if not api_key:
            raise ValueError("Google Gemini API key is required (configure it in Settings).")
        # Google Gemini v1beta rejects manually set deadlines below 10s with HTTP 400 INVALID_ARGUMENT
        gemini_timeout = max(10, int(timeout)) if timeout and int(timeout) > 0 else 45
        gemini_kw: Dict[str, Any] = {
            "model": resolved_model,
            "google_api_key": api_key,
            "temperature": temperature,
            "max_output_tokens": meta["num_predict"],
            "max_retries": 0 if timeout and int(timeout) <= 20 else 1,
            "timeout": gemini_timeout,
        }
        if init_cache_kw.get("cached_content"):
            gemini_kw["cached_content"] = init_cache_kw["cached_content"]
        provider_transport = "gemini"
        raw_llm = ChatGoogleGenerativeAI(**gemini_kw)
    elif driver in ("huggingface_local", "llamacpp"):
        raw_llm = _LocalAdapterChatModel(
            driver=driver,
            model_id=resolved_model,
            base_url=base_url,
            api_key=api_key,
            temperature=temperature,
            max_tokens=meta["num_predict"],
        )
    else:
        eff_ollama = (base_url or "http://127.0.0.1:11434").rstrip("/")
        ollama_timeout = int(timeout) if timeout and int(timeout) > 0 else 300
        ollama_kw: Dict[str, Any] = {
            "model": resolved_model,
            "base_url": eff_ollama,
            "temperature": temperature,
            "timeout": ollama_timeout,
            "num_predict": meta["num_predict"],
            "num_ctx": meta["num_ctx"],
        }
        if init_cache_kw.get("keep_alive"):
            ollama_kw["keep_alive"] = init_cache_kw["keep_alive"]
        provider_transport = "ollama"
        raw_llm = ChatOllama(**ollama_kw)

    ordered_tools: List[Any] = []
    tools_snapshot: Optional[List[Dict[str, Any]]] = None
    bound_llm = raw_llm
    tools_bound_ok = False
    if tools and meta["supports_native_tools"] and hasattr(raw_llm, "bind_tools"):
        try:
            ordered_tools = sort_tools_deterministically(tools)
            tools_snapshot = [_extract_tool_schema(t) for t in ordered_tools]
            bound_llm = raw_llm.bind_tools(ordered_tools)
            tools_bound_ok = True
        except Exception as exc:
            logger.warning(f"bind_tools failed for {driver}/{resolved_model} ({exc}) — falling back to prompt protocol")
            meta["supports_native_tools"] = False
            bound_llm = raw_llm

    wrapped_raw = CachingChatModelWrapper(
        raw_llm,
        provider_id=driver,
        model_name=resolved_model,
        config=config,
        policy=caching_policy,
        tools_are_bound=False,
        provider_transport=provider_transport,
        session_id=session_id,
    )
    wrapped_bound = (
        CachingChatModelWrapper(
            bound_llm,
            provider_id=driver,
            model_name=resolved_model,
            config=config,
            policy=caching_policy,
            tools_snapshot=tools_snapshot,
            tools_are_bound=tools_bound_ok,
            provider_transport=provider_transport,
            session_id=session_id,
        )
        if bound_llm is not raw_llm
        else wrapped_raw
    )

    logger.info(
        f"Resolved LLM: provider={conn['provider_id']} ({driver}) model={resolved_model} "
        f"native_tools={meta['supports_native_tools']} small_local={meta['is_small_local']} "
        f"caching={'enabled' if caching_policy.is_enabled_for(driver) else 'disabled'}"
    )
    return wrapped_raw, wrapped_bound, meta


def _image_to_data_url(img: str) -> str:
    """Normalize a base64 payload, data URI, or file path into a `data:image/...;base64,...` URL."""
    raw = (img or "").strip()
    if raw.startswith("data:"):
        return raw
    if os.path.isfile(raw):
        ext = os.path.splitext(raw)[1].lower().lstrip(".") or "png"
        if ext == "jpg":
            ext = "jpeg"
        with open(raw, "rb") as f:
            b64 = _base64.b64encode(f.read()).decode("utf-8")
        return f"data:image/{ext};base64,{b64}"
    return f"data:image/png;base64,{raw}"


def _image_to_base64(img: str) -> str:
    raw = (img or "").strip()
    if raw.startswith("data:") and "," in raw:
        return raw.split(",", 1)[1]
    if os.path.isfile(raw):
        with open(raw, "rb") as f:
            return _base64.b64encode(f.read()).decode("utf-8")
    return raw


def invoke_llm_chat(
    config: Optional[Dict[str, Any]] = None,
    *,
    system_prompt: str = "",
    stable_context: str = "",
    user_input: str = "",
    volatile_context: Optional[Any] = None,
    prompt_bundle: Optional[Any] = None,
    messages: Optional[List[Dict[str, Any]]] = None,
    images: Optional[List[str]] = None,
    role: str = "general",
    model_override: Optional[str] = None,
    provider_override: Optional[str] = None,
    api_key_override: Optional[str] = None,
    base_url_override: Optional[str] = None,
    temperature: float = 0.4,
    max_tokens: int = 1024,
    timeout: int = 120,
    json_mode: bool = False,
    session_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Execute a synchronous chat completion across ANY configured local or cloud provider.

    Returns `{ "text": str, "provider": str, "model": str, "tps": float }`.
    """
    from agent.core.llm.cache_strategy import apply_cache_strategy

    conn = resolve_provider_connection(
        config,
        model_name=model_override,
        role=role,
        provider_override=provider_override,
        api_key_override=api_key_override,
        base_url_override=base_url_override,
    )
    driver = conn["driver"]
    model_name = conn["model_name"]
    base_url = conn["base_url"]
    api_key = conn["api_key"]

    prefix_hash: Optional[str] = None
    if prompt_bundle is not None:
        norm_msgs = prompt_bundle.to_dict_messages()
        prefix_hash = (prompt_bundle.segment_hashes or {}).get("system")
    elif messages:
        norm_msgs = list(messages)
    else:
        from agent.core.llm.prompt_builder import PromptBuilder

        built = PromptBuilder.build(
            system=system_prompt,
            stable_context=stable_context,
            user_input=user_input,
            volatile_context=volatile_context,
        )
        norm_msgs = built.to_dict_messages()
        prefix_hash = (built.segment_hashes or {}).get("system")

    # Native Ollama path supports num_ctx caps, TPS metrics, keep_alive KV retention, images, and RAM-limit retry cleanly
    if driver == "ollama":
        import requests

        ollama_url = (base_url or "http://127.0.0.1:11434").rstrip("/")
        api_msgs = []
        for idx, m in enumerate(norm_msgs):
            entry: Dict[str, Any] = {"role": m.get("role", "user"), "content": str(m.get("content", ""))}
            if images and idx == len(norm_msgs) - 1 and entry["role"] == "user":
                entry["images"] = [_image_to_base64(im) for im in images if im]
            api_msgs.append(entry)

        cache_plan = apply_cache_strategy(
            provider_id="ollama",
            model_name=model_name,
            messages=api_msgs,
            config=config,
            session_id=session_id,
            prefix_hash=prefix_hash,
        )
        payload: Dict[str, Any] = {
            "model": model_name,
            "messages": cache_plan.messages,
            "stream": False,
            "options": {
                "num_ctx": 4096 if not images else 2048,
                "temperature": temperature,
                "num_predict": max_tokens,
            },
        }
        if cache_plan.applied and cache_plan.invoke_kwargs.get("keep_alive"):
            payload["keep_alive"] = cache_plan.invoke_kwargs["keep_alive"]
        if json_mode:
            payload["format"] = "json"

        t0_ollama = _time.monotonic()
        resp = requests.post(f"{ollama_url}/api/chat", json=payload, timeout=timeout)
        if resp.status_code != 200 and "requires more system memory" in resp.text.lower() and model_name != "qwen2.5:1.5b":
            logger.warning(f"Ollama RAM limit hit for '{model_name}', retrying with 'qwen2.5:1.5b'...")
            payload["model"] = "qwen2.5:1.5b"
            payload["options"]["num_ctx"] = 2048
            resp = requests.post(f"{ollama_url}/api/chat", json=payload, timeout=timeout)

        if resp.status_code != 200:
            raise RuntimeError(f"Ollama returned HTTP {resp.status_code}: {resp.text[:300]}")
        dt_ollama_ms = (_time.monotonic() - t0_ollama) * 1000.0
        data = resp.json()
        txt = str(data.get("message", {}).get("content", "") or "").strip()
        eval_count = data.get("eval_count", 0) or 0
        eval_dur = data.get("eval_duration", 0) or 0
        tps = (eval_count / (eval_dur / 1e9)) if eval_dur > 0 else 0.0
        tel_rec = None
        try:
            from agent.core.llm.cache_observability import get_default_cache_observer
            from agent.core.llm.session_cache_manager import ttl_to_seconds

            tel_rec = get_default_cache_observer().record_call(
                provider_id="ollama",
                model_name=payload["model"],
                ttl=cache_plan.effective_ttl,
                latency_ms=dt_ollama_ms,
                messages=norm_msgs,
                tools=getattr(prompt_bundle, "tools", None) if prompt_bundle is not None else None,
                prompt_bundle=prompt_bundle,
                response_or_usage=data,
                fallback_input_tokens=cache_plan.estimated_prefix_tokens,
                fallback_output_tokens=max(1, (len(txt) + 3) // 4) if txt else 0,
                below_min_cache_tokens=cache_plan.below_min_cache_tokens,
                session_id=session_id,
                call_started_monotonic=t0_ollama,
                ttl_seconds=ttl_to_seconds(cache_plan.effective_ttl),
            )
        except Exception:
            pass
        return {
            "text": txt,
            "provider": conn["provider_id"],
            "model": payload["model"],
            "tps": tps,
            **({"cache_telemetry": tel_rec} if tel_rec is not None else {}),
        }

    # All other local & cloud providers route through LangChain ChatModel cleanly
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    raw_llm, _, _ = resolve_coding_llm(
        config,
        model_name=model_name,
        temperature=temperature,
        timeout=timeout,
        provider_override=conn["provider_id"],
        api_key_override=api_key,
        base_url_override=base_url,
        session_id=session_id,
    )

    lc_msgs: List[Any] = []
    for idx, m in enumerate(norm_msgs):
        r = str(m.get("role") or "user").lower()
        c = str(m.get("content") or "")
        if r == "system":
            lc_msgs.append(SystemMessage(content=c))
        elif r == "assistant":
            lc_msgs.append(AIMessage(content=c))
        else:
            if images and idx == len(norm_msgs) - 1:
                blocks: List[Dict[str, Any]] = [{"type": "text", "text": c}]
                for im in images:
                    if im:
                        blocks.append({"type": "image_url", "image_url": {"url": _image_to_data_url(im)}})
                lc_msgs.append(HumanMessage(content=blocks))
            else:
                lc_msgs.append(HumanMessage(content=c))

    t0 = _time.monotonic()
    res = raw_llm.invoke(lc_msgs)
    dt = max(0.01, _time.monotonic() - t0)
    txt_out = getattr(res, "content", res)
    if isinstance(txt_out, list):
        txt_out = "\n".join(str(p.get("text", "")) for p in txt_out if isinstance(p, dict))
    txt_str = str(txt_out or "").strip()
    approx_tps = (len(txt_str.split()) * 1.3) / dt if txt_str else 0.0
    tel_rec = getattr(raw_llm, "last_telemetry", None)
    return {
        "text": txt_str,
        "provider": conn["provider_id"],
        "model": model_name,
        "tps": approx_tps,
        **({"cache_telemetry": tel_rec} if tel_rec is not None else {}),
    }


async def ainvoke_llm_chat(
    config: Optional[Dict[str, Any]] = None,
    **kwargs: Any,
) -> Dict[str, Any]:
    """Async wrapper around `invoke_llm_chat`."""
    return await _asyncio.to_thread(invoke_llm_chat, config, **kwargs)


def stream_llm_chat(
    config: Optional[Dict[str, Any]] = None,
    *,
    system_prompt: str = "",
    stable_context: str = "",
    user_input: str = "",
    volatile_context: Optional[Any] = None,
    prompt_bundle: Optional[Any] = None,
    messages: Optional[List[Dict[str, Any]]] = None,
    images: Optional[List[str]] = None,
    role: str = "general",
    model_override: Optional[str] = None,
    provider_override: Optional[str] = None,
    api_key_override: Optional[str] = None,
    base_url_override: Optional[str] = None,
    temperature: float = 0.2,
    max_tokens: int = 1024,
    timeout: int = 60,
    session_id: Optional[str] = None,
):
    """
    Synchronous token-delta generator across local (Ollama) and cloud providers.
    Yields string text deltas as they arrive so streaming parsers can execute lines immediately.
    """
    conn = resolve_provider_connection(
        config,
        model_name=model_override,
        role=role,
        provider_override=provider_override,
        api_key_override=api_key_override,
        base_url_override=base_url_override,
    )
    driver = conn["driver"]
    model_name = conn["model_name"]
    base_url = conn["base_url"]
    api_key = conn["api_key"]

    if prompt_bundle is not None:
        norm_msgs = prompt_bundle.to_dict_messages()
    elif messages:
        norm_msgs = list(messages)
    else:
        from agent.core.llm.prompt_builder import PromptBuilder

        norm_msgs = PromptBuilder.build(
            system=system_prompt,
            stable_context=stable_context,
            user_input=user_input,
            volatile_context=volatile_context,
        ).to_dict_messages()

    if driver == "ollama":
        import json as _json
        import requests

        ollama_url = (base_url or "http://127.0.0.1:11434").rstrip("/")
        api_msgs = []
        for idx, m in enumerate(norm_msgs):
            entry: Dict[str, Any] = {"role": m.get("role", "user"), "content": str(m.get("content", ""))}
            if images and idx == len(norm_msgs) - 1 and entry["role"] == "user":
                entry["images"] = [_image_to_base64(im) for im in images if im]
            api_msgs.append(entry)

        payload: Dict[str, Any] = {
            "model": model_name,
            "messages": api_msgs,
            "stream": True,
            "options": {
                "num_ctx": 4096 if not images else 2048,
                "temperature": temperature,
                "num_predict": max_tokens,
            },
        }
        with requests.post(f"{ollama_url}/api/chat", json=payload, stream=True, timeout=timeout) as resp:
            if resp.status_code != 200:
                raise RuntimeError(f"Ollama returned HTTP {resp.status_code}: {resp.text[:300]}")
            for raw_line in resp.iter_lines(decode_unicode=True):
                if not raw_line:
                    continue
                try:
                    chunk = _json.loads(raw_line)
                except Exception:
                    continue
                delta = str((chunk.get("message") or {}).get("content") or "")
                if delta:
                    yield delta
                if chunk.get("done"):
                    break
        return

    try:
        from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

        raw_llm, _, _ = resolve_coding_llm(
            config,
            model_name=model_name,
            temperature=temperature,
            timeout=timeout,
            provider_override=conn["provider_id"],
            api_key_override=api_key,
            base_url_override=base_url,
            session_id=session_id,
        )
        lc_msgs: List[Any] = []
        for idx, m in enumerate(norm_msgs):
            r = str(m.get("role") or "user").lower()
            c = str(m.get("content") or "")
            if r == "system":
                lc_msgs.append(SystemMessage(content=c))
            elif r == "assistant":
                lc_msgs.append(AIMessage(content=c))
            else:
                if images and idx == len(norm_msgs) - 1:
                    blocks: List[Dict[str, Any]] = [{"type": "text", "text": c}]
                    for im in images:
                        if im:
                            blocks.append({"type": "image_url", "image_url": {"url": _image_to_data_url(im)}})
                    lc_msgs.append(HumanMessage(content=blocks))
                else:
                    lc_msgs.append(HumanMessage(content=c))

        if hasattr(raw_llm, "stream"):
            for part in raw_llm.stream(lc_msgs):
                content = getattr(part, "content", part)
                if isinstance(content, list):
                    content = "".join(str(p.get("text", "")) for p in content if isinstance(p, dict))
                if content:
                    yield str(content)
            return
    except Exception as exc:
        err_low = str(exc).lower()
        if any(
            tok in err_low
            for tok in (
                "400", "bad request", "invalid_argument", "invalid argument",
                "404", "not_found", "not found", "401", "403", "api key", "permission_denied",
                "timed out", "timeout", "503", "504", "unavailable", "deadline_exceeded", "overloaded", "429",
            )
        ):
            raise
        logger.debug(f"Streaming fallback to non-streaming invoke ({exc})")

    res = invoke_llm_chat(
        config,
        messages=norm_msgs,
        images=images,
        role=role,
        model_override=model_override,
        provider_override=provider_override,
        api_key_override=api_key_override,
        base_url_override=base_url_override,
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=timeout,
        session_id=session_id,
    )
    txt = str((res or {}).get("text") or "")
    if txt:
        yield txt


async def ainvoke_ollama_fim(
    config: Optional[Dict[str, Any]] = None,
    *,
    model_name: str,
    base_url: str = "http://127.0.0.1:11434",
    prefix: str,
    suffix: str,
    temperature: float = 0.1,
    num_predict: int = 128,
    stop: Optional[List[str]] = None,
    timeout: float = 10.0,
    session_id: Optional[str] = "copilot:suggest",
) -> Dict[str, Any]:
    """Route Ollama FIM `/api/generate` completions through CacheStrategy & observability."""
    from agent.core.llm.cache_strategy import apply_cache_strategy

    ollama_url = (base_url or "http://127.0.0.1:11434").rstrip("/")
    prompt = f"<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>"
    cache_plan = apply_cache_strategy(
        provider_id="ollama",
        model_name=model_name,
        messages=[{"role": "user", "content": prompt}],
        config=config,
        session_id=session_id,
    )
    payload: Dict[str, Any] = {
        "model": model_name,
        "prompt": prompt,
        "stream": False,
        "options": {
            "temperature": temperature,
            "num_predict": num_predict,
            "stop": stop or ["\n\n", "}", "```"],
        },
    }
    if cache_plan.applied and cache_plan.invoke_kwargs.get("keep_alive"):
        payload["keep_alive"] = cache_plan.invoke_kwargs["keep_alive"]

    t0 = _time.monotonic()
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.post(f"{ollama_url}/api/generate", json=payload)
    dt_ms = (_time.monotonic() - t0) * 1000.0
    if response.status_code != 200:
        raise RuntimeError(f"Ollama FIM returned HTTP {response.status_code}: {response.text[:200]}")

    data = response.json()
    text = str(data.get("response", "") or "").strip("\n")
    try:
        from agent.core.llm.cache_observability import get_default_cache_observer
        from agent.core.llm.session_cache_manager import ttl_to_seconds

        get_default_cache_observer().record_call(
            provider_id="ollama",
            model_name=model_name,
            ttl=cache_plan.effective_ttl,
            latency_ms=dt_ms,
            messages=[{"role": "user", "content": prompt}],
            response_or_usage=data,
            fallback_input_tokens=cache_plan.estimated_prefix_tokens,
            fallback_output_tokens=max(1, (len(text) + 3) // 4) if text else 0,
            below_min_cache_tokens=cache_plan.below_min_cache_tokens,
            session_id=session_id or "copilot:suggest",
            task_id="inline_suggest",
            call_started_monotonic=t0,
            ttl_seconds=ttl_to_seconds(cache_plan.effective_ttl),
        )
    except Exception:
        pass
    return {"text": text, "model": model_name, "latency_ms": dt_ms}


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


async def _fetch_openai_v1_models(client: httpx.AsyncClient, base_url: str, api_key: str = "") -> List[str]:
    """Query OpenAI-compatible `/models` endpoint cleanly (works for LM Studio, vLLM, OpenRouter, etc.)."""
    eff_url = _normalize_v1_url(base_url)
    if not eff_url:
        return []
    headers: Dict[str, str] = {}
    if api_key and api_key not in ("local", "not-needed"):
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        resp = await client.get(f"{eff_url}/models", headers=headers, timeout=2.0)
        if resp.status_code == 200:
            data = resp.json()
            items = data.get("data") if isinstance(data, dict) else data
            if isinstance(items, list):
                out: List[str] = []
                for item in items:
                    mid = str(item.get("id") or item.get("name") or "").strip() if isinstance(item, dict) else ""
                    if mid:
                        out.append(mid)
                return out[:40]
    except Exception:
        pass
    return []


async def _discover_ollama_instance(
    client: httpx.AsyncClient,
    ollama_url: str,
    provider_id: str,
    *,
    include_unavailable: bool,
    seen: set[str],
    ram_total_gb: float,
    ram_avail_gb: float,
) -> List[Dict[str, Any]]:
    """Discover local and :cloud models on a specific Ollama server URL."""
    discovered: List[Dict[str, Any]] = []
    try:
        resp = await client.get(f"{ollama_url.rstrip('/')}/api/tags")
        if resp.status_code != 200:
            return discovered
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
                *[_probe_ollama_cloud_tag(client, ollama_url.rstrip("/"), nm) for nm in cloud_names],
                return_exceptions=True,
            )
            for nm, res in zip(cloud_names, probed):
                cloud_results[nm] = res if isinstance(res, tuple) else (False, "probe_error", None)

        for item in items:
            name = (item.get("name") or "").strip()
            if not name:
                continue
            entry_id = name if provider_id == "ollama" else f"{provider_id}:{name}"
            if entry_id in seen:
                continue
            seen.add(entry_id)
            details = item.get("details") or {}
            param_size = (details.get("parameter_size") or "").strip()
            size_bytes = int(item.get("size") or 0)
            size_gb = size_bytes / float(1024 ** 3) if size_bytes > 0 else 0.0
            low = name.lower()
            tag = "cloud" if (low.endswith(":cloud") or "-cloud" in low) else "local"
            cap = _model_capabilities("ollama", name)
            param_label = _infer_param_label(name, param_size)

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
                            "id": entry_id,
                            "name": name,
                            "provider": provider_id,
                            "driver": "ollama",
                            "tag": tag,
                            "params": param_label,
                            "vision": cap["supports_vision"],
                            "tools": cap["supports_native_tools"],
                            "thinking": cap["supports_thinking"],
                            "capacity": f"{param_size} • {reason_txt}".strip(" •"),
                            "installed": False,
                            "available": False,
                            "retired": st_reason == "retired",
                            "suggestedReplacement": st_repl,
                            "unavailableReason": st_reason,
                        })
                    continue
                discovered.append({
                    "id": entry_id,
                    "name": name,
                    "provider": provider_id,
                    "driver": "ollama",
                    "tag": tag,
                    "params": param_label,
                    "vision": cap["supports_vision"],
                    "tools": cap["supports_native_tools"],
                    "thinking": cap["supports_thinking"],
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
                        "id": entry_id,
                        "name": name,
                        "provider": provider_id,
                        "driver": "ollama",
                        "tag": tag,
                        "params": param_label,
                        "vision": cap["supports_vision"],
                        "tools": cap["supports_native_tools"],
                        "thinking": cap["supports_thinking"],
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
                "id": entry_id,
                "name": name,
                "provider": provider_id,
                "driver": "ollama",
                "tag": tag,
                "params": param_label,
                "vision": cap["supports_vision"],
                "tools": cap["supports_native_tools"],
                "thinking": cap["supports_thinking"],
                "capacity": cap_label,
                "installed": True,
                "available": True,
                "heavy": is_heavy,
                "visionOnly": is_vision_only,
                "sizeGb": round(size_gb, 2) if size_gb > 0 else None,
            })
    except Exception as exc:
        logger.debug(f"Ollama /api/tags probe skipped for {ollama_url}: {exc}")
    return discovered


async def discover_coding_models(
    config: Optional[Dict[str, Any]] = None,
    *,
    include_unavailable: bool = False,
) -> List[Dict[str, Any]]:
    """Discover runnable models across ALL enabled local & cloud providers (built-in + custom)."""
    llm_cfg = (config or {}).get("llm", {}) or {}
    providers = _get_provider_entries(config)
    discovered: List[Dict[str, Any]] = []
    seen: set[str] = set()
    ram_total_gb, ram_avail_gb = _get_system_ram_gb()

    async with httpx.AsyncClient(timeout=2.5) as client:
        # 1) Probe Ollama (default or configured providers)
        ollama_entries = [p for p in providers if p.get("driver") == "ollama" and p.get("enabled", True)]
        if not ollama_entries:
            ollama_entries = [{"id": "ollama", "baseUrl": llm_cfg.get("ollama_url") or "http://127.0.0.1:11434"}]

        for op in ollama_entries:
            url = str(op.get("baseUrl") or llm_cfg.get("ollama_url") or "http://127.0.0.1:11434").strip()
            discovered.extend(
                await _discover_ollama_instance(
                    client,
                    url,
                    str(op.get("id") or "ollama"),
                    include_unavailable=include_unavailable,
                    seen=seen,
                    ram_total_gb=ram_total_gb,
                    ram_avail_gb=ram_avail_gb,
                )
            )

        # 2) Configured providers list (Hugging Face API & Local, LM Studio, GGUF, Cloud APIs, Custom)
        for p in providers:
            if not p.get("enabled", True):
                continue
            pid = str(p.get("id") or "").strip()
            driver = str(p.get("driver") or "").strip().lower()
            if not pid or driver == "ollama":
                continue

            kind = str(p.get("kind") or "cloud").lower()
            tag = "local" if kind == "local" or driver in ("huggingface_local", "llamacpp") else "cloud"
            base_url = str(p.get("baseUrl") or "").strip()
            api_key = str(p.get("apiKey") or "").strip()
            pname = str(p.get("name") or pid).strip()

            # Check env fallback for built-ins
            if not api_key:
                for env_name in _ENV_API_KEYS.get(driver, ()):
                    if os.environ.get(env_name):
                        api_key = os.environ[env_name]
                        break

            # Cloud APIs without credentials shouldn't show fake available models
            needs_key = driver in ("openai", "anthropic", "gemini", "openrouter", "deepseek", "groq", "huggingface_api")
            if needs_key and not api_key:
                continue

            model_ids = [str(m).strip() for m in (p.get("models") or []) if str(m).strip()]

            # Live /v1/models discovery for enabled local /v1 servers (LM Studio, llama.cpp, vLLM, custom)
            if driver == "openai_compatible" and base_url and tag == "local":
                live_models = await _fetch_openai_v1_models(client, base_url, api_key)
                for lm in live_models:
                    if lm not in model_ids:
                        model_ids.append(lm)

            # Fallback single model ID for local GGUF file if user gave file path without model name
            if driver == "llamacpp" and base_url and not model_ids:
                model_ids = [os.path.basename(base_url)]

            for mid in model_ids:
                full_id = mid if pid in ("anthropic", "openai", "gemini") and _find_provider_entry(config, pid) and pid not in mid else f"{pid}:{mid}"
                if pid in ("anthropic", "openai", "gemini"):
                    full_id = mid
                if full_id in seen:
                    continue
                seen.add(full_id)
                cap = _model_capabilities(driver, mid, is_local=(tag == "local"))
                discovered.append({
                    "id": full_id,
                    "name": f"{mid} ({pname})" if pid not in ("anthropic", "openai", "gemini") else mid,
                    "provider": pid,
                    "driver": driver,
                    "tag": tag,
                    "params": _infer_param_label(mid),
                    "vision": cap["supports_vision"],
                    "tools": cap["supports_native_tools"],
                    "thinking": cap["supports_thinking"],
                    "capacity": pname,
                    "installed": True,
                    "available": True,
                    "heavy": False,
                })

    # 3) Backwards-compatible env key discovery when provider entries list was omitted
    if not providers:
        if os.environ.get("ANTHROPIC_API_KEY") or llm_cfg.get("anthropic_api_key"):
            for cid, label in [("claude-sonnet-4-20250514", "Claude Sonnet 4"), ("claude-3-7-sonnet-20250219", "Claude 3.7 Sonnet")]:
                if cid not in seen:
                    seen.add(cid)
                    discovered.append({"id": cid, "name": label, "provider": "anthropic", "driver": "anthropic", "tag": "cloud", "vision": True, "tools": True, "thinking": is_thinking_capable_model("anthropic", cid), "capacity": "Anthropic API", "installed": True, "available": True, "heavy": False})
        if os.environ.get("OPENAI_API_KEY") or llm_cfg.get("openai_api_key"):
            for oid, label in [("gpt-4o", "GPT-4o"), ("o3-mini", "o3-mini")]:
                if oid not in seen:
                    seen.add(oid)
                    discovered.append({"id": oid, "name": label, "provider": "openai", "driver": "openai", "tag": "cloud", "vision": oid == "gpt-4o", "tools": True, "thinking": is_thinking_capable_model("openai", oid), "capacity": "OpenAI API", "installed": True, "available": True, "heavy": False})
        if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or llm_cfg.get("gemini_api_key"):
            for gid, label in [
                ("gemini-3.8-flash", "Gemini 3.8 Flash"),
                ("gemini-3.7-flash", "Gemini 3.7 Flash"),
                ("gemini-3.1-pro-preview", "Gemini 3.1 Pro Preview"),
                ("gemini-2.5-pro", "Gemini 2.5 Pro"),
            ]:
                if gid not in seen:
                    seen.add(gid)
                    discovered.append({"id": gid, "name": label, "provider": "gemini", "driver": "gemini", "tag": "cloud", "vision": True, "tools": True, "thinking": is_thinking_capable_model("gemini", gid), "capacity": "Google AI API", "installed": True, "available": True, "heavy": False})
        if os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACEHUB_API_TOKEN") or llm_cfg.get("huggingface_api_key"):
            for hfid in ("Qwen/Qwen2.5-Coder-32B-Instruct", "meta-llama/Llama-3.3-70B-Instruct"):
                fid = f"huggingface_api:{hfid}"
                if fid not in seen:
                    seen.add(fid)
                    discovered.append({"id": fid, "name": f"{hfid} (Hugging Face)", "provider": "huggingface_api", "driver": "huggingface_api", "tag": "cloud", "vision": False, "tools": True, "thinking": False, "capacity": "Hugging Face API", "installed": True, "available": True, "heavy": False})

    return discovered


async def test_provider_connection(provider_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Validate connectivity, credentials, and model discovery for a provider entry."""
    t0 = _time.monotonic()
    driver = str(provider_cfg.get("driver") or "openai_compatible").strip().lower()
    base_url = str(provider_cfg.get("baseUrl") or provider_cfg.get("base_url") or "").strip()
    api_key = str(provider_cfg.get("apiKey") or provider_cfg.get("api_key") or "").strip()
    models = [str(m).strip() for m in (provider_cfg.get("models") or []) if str(m).strip()]

    try:
        if driver == "huggingface_local":
            try:
                import transformers  # noqa: F401
                import torch
            except ImportError:
                return {"ok": False, "message": "`transformers` + `torch` not installed in Python environment.", "latency_ms": 0, "models": []}
            dev_info = "CUDA GPU ready" if torch.cuda.is_available() else "CPU mode ready"
            return {"ok": True, "message": f"Local Hugging Face runtime ready ({dev_info}).", "latency_ms": int((_time.monotonic() - t0) * 1000), "models": models}

        if driver == "llamacpp":
            if not base_url:
                return {"ok": False, "message": "Enter the full path to a local .gguf file.", "latency_ms": 0, "models": []}
            if not os.path.isfile(base_url):
                return {"ok": False, "message": f"GGUF file not found: {base_url}", "latency_ms": 0, "models": []}
            try:
                import llama_cpp  # noqa: F401
                return {"ok": True, "message": f"GGUF file and llama-cpp-python ready ({os.path.basename(base_url)}).", "latency_ms": 1, "models": [os.path.basename(base_url)]}
            except ImportError:
                return {"ok": False, "message": "GGUF file found, but `llama-cpp-python` is not installed. Use LM Studio / llama.cpp server (/v1) or install llama-cpp-python.", "latency_ms": 1, "models": []}

        async with httpx.AsyncClient(timeout=6.0) as client:
            if driver == "ollama":
                url = (base_url or "http://127.0.0.1:11434").rstrip("/")
                resp = await client.get(f"{url}/api/tags")
                ms = int((_time.monotonic() - t0) * 1000)
                if resp.status_code != 200:
                    return {"ok": False, "message": f"Ollama returned HTTP {resp.status_code}", "latency_ms": ms, "models": []}
                tags = [str(m.get("name", "")).strip() for m in (resp.json().get("models") or []) if m.get("name")]
                return {"ok": True, "message": f"Connected to Ollama ({len(tags)} model(s) found).", "latency_ms": ms, "models": tags}

            if driver in ("openai", "openai_compatible", "openrouter", "deepseek", "groq", "huggingface_api"):
                eff_url = _normalize_v1_url(base_url or _DEFAULT_OPENAI_URLS.get(driver, ""))
                if not eff_url:
                    return {"ok": False, "message": "Base URL is required.", "latency_ms": 0, "models": []}
                if driver != "openai_compatible" and not api_key:
                    return {"ok": False, "message": "API key / token is required.", "latency_ms": 0, "models": []}
                headers = {"Authorization": f"Bearer {api_key}"} if api_key and api_key not in ("local", "not-needed") else {}
                resp = await client.get(f"{eff_url}/models", headers=headers)
                ms = int((_time.monotonic() - t0) * 1000)
                if resp.status_code == 200:
                    data = resp.json()
                    raw_items = data.get("data") if isinstance(data, dict) else data
                    found = [str(it.get("id") or it.get("name") or "").strip() for it in (raw_items or []) if isinstance(it, dict)]
                    found = [f for f in found if f][:50]
                    return {"ok": True, "message": f"Connected ({len(found)} model(s) listed).", "latency_ms": ms, "models": found}
                if driver == "huggingface_api":
                    who = await client.get("https://huggingface.co/api/whoami-v2", headers=headers)
                    ms = int((_time.monotonic() - t0) * 1000)
                    if who.status_code == 200:
                        user_name = who.json().get("name", "verified")
                        return {"ok": True, "message": f"Hugging Face token verified ({user_name}).", "latency_ms": ms, "models": models}
                if resp.status_code in (401, 403):
                    return {"ok": False, "message": f"Authentication failed (HTTP {resp.status_code}). Check your API key.", "latency_ms": ms, "models": []}
                return {"ok": False, "message": f"Endpoint returned HTTP {resp.status_code}: {resp.text[:160]}", "latency_ms": ms, "models": []}

            if driver == "anthropic":
                if not api_key:
                    return {"ok": False, "message": "Anthropic API key is required.", "latency_ms": 0, "models": []}
                url = _strip_trailing_api_version(base_url, "https://api.anthropic.com")
                resp = await client.get(
                    f"{url}/v1/models",
                    headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
                )
                ms = int((_time.monotonic() - t0) * 1000)
                if resp.status_code == 200:
                    found = [str(it.get("id", "")).strip() for it in (resp.json().get("data") or []) if it.get("id")][:30]
                    return {"ok": True, "message": f"Anthropic API key valid ({len(found)} models).", "latency_ms": ms, "models": found}
                if resp.status_code in (401, 403):
                    return {"ok": False, "message": "Invalid Anthropic API key.", "latency_ms": ms, "models": []}
                return {"ok": False, "message": f"Anthropic returned HTTP {resp.status_code}", "latency_ms": ms, "models": []}

            if driver == "gemini":
                if not api_key:
                    return {"ok": False, "message": "Gemini API key is required.", "latency_ms": 0, "models": []}
                url = _strip_trailing_api_version(base_url, "https://generativelanguage.googleapis.com")
                resp = await client.get(f"{url}/v1beta/models", headers={"x-goog-api-key": api_key})
                ms = int((_time.monotonic() - t0) * 1000)
                if resp.status_code == 200:
                    found = [
                        str(it.get("name", "")).replace("models/", "")
                        for it in (resp.json().get("models") or [])
                        if "generateContent" in (it.get("supportedGenerationMethods") or [])
                    ][:30]
                    return {"ok": True, "message": f"Gemini API key valid ({len(found)} generative models).", "latency_ms": ms, "models": found}
                return {"ok": False, "message": f"Gemini returned HTTP {resp.status_code}: {resp.text[:160]}", "latency_ms": ms, "models": []}

    except Exception as exc:
        ms = int((_time.monotonic() - t0) * 1000)
        return {"ok": False, "message": f"Connection failed: {exc}", "latency_ms": ms, "models": []}

    return {"ok": False, "message": f"Unsupported driver '{driver}'", "latency_ms": 0, "models": []}


async def pick_best_auto_coding_model(
    config: Optional[Dict[str, Any]] = None,
    *,
    has_images: bool = False,
    exclude_models: Optional[set[str]] = None,
    max_ram_gb: Optional[float] = None,
) -> Optional[str]:
    """Select the strongest verified working coding (or vision) model when `auto` is active."""
    excluded = {m.strip().lower() for m in (exclude_models or ()) if m}
    models = [
        m
        for m in await discover_coding_models(config)
        if m.get("installed", True)
        and m.get("available", True)
        and not m.get("retired")
        and m["id"].strip().lower() not in excluded
    ]
    if not models:
        return None
    if max_ram_gb and max_ram_gb > 0:
        fitting = [
            m
            for m in models
            if m.get("tag") == "cloud" or not m.get("sizeGb") or float(m["sizeGb"]) <= max_ram_gb * 0.95
        ]
        if fitting:
            models = fitting
    if has_images:
        vision_prefs = (
            "qwen3-vl",
            "kimi-k2.5",
            "claude-sonnet-4",
            "gpt-4o",
            "gemini-3.8-flash",
            "gemini-3.1-pro",
            "gemini-2.5-pro",
            "qwen2.5-vl",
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
        "gpt-4.1",
        "gpt-4o",
        "o3-mini",
        "gemini-3.8-flash",
        "gemini-3.7-flash",
        "gemini-3.1-pro",
        "gemini-2.5-pro",
        "qwen3-coder",
        "qwen2.5-coder-32b",
        "deepseek-reasoner",
        "deepseek-chat",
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

    for m in models:
        if m.get("tag") == "cloud":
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

    for m in models:
        if not m.get("visionOnly"):
            return m["id"]
    return models[0]["id"]


def get_llm(config: Dict[str, Any], *, temperature: float = 0.1, model_name: Optional[str] = None, role: str = "general") -> Any:
    """Return the primary text/code LLM (supports any configured provider)."""
    raw_llm, _, _ = resolve_coding_llm(config, model_name=model_name, temperature=temperature, role=role)
    return raw_llm


def get_vision_llm(config: Dict[str, Any]) -> Any:
    """Return the configured vision/multimodal LLM (supports Ollama, OpenAI, Claude, Gemini, HF, Custom)."""
    llm_cfg = config.get("llm", {})
    model = llm_cfg.get("vision_model") or llm_cfg.get("model_name", "llava:latest")
    raw_llm, _, _ = resolve_coding_llm(config, model_name=model, temperature=0.2, role="vision")
    return raw_llm


def get_llm_with_tools(
    config: Dict[str, Any],
    tools: List[Any],
    *,
    temperature: float = 0.1,
    model_name: Optional[str] = None,
    role: str = "general",
) -> Any:
    """Return a model with tools bound when supported, else raw model."""
    _, bound_llm, _ = resolve_coding_llm(
        config, model_name=model_name, tools=tools, temperature=temperature, role=role
    )
    return bound_llm
