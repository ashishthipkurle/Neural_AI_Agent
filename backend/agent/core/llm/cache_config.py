"""
Verified Provider Prompt Caching Configuration Table & Rule 6 Security Helpers.

Rule 1: Prices, minimum cacheable sizes, TTLs, model support, and cache
invalidation rules live ONLY in this configuration table with explicit verification
dates — never hard-coded inside agent loops or provider logic.
Rule 6: Secrets never enter cached prefixes; prompt contents are never logged.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

VERIFIED_ON = "2026-12-03"


@dataclass(frozen=True)
class ModelPricingSpec:
    model_pattern: str
    input_per_1m: float
    output_per_1m: float
    cache_read_per_1m: Optional[float] = None
    cache_read_multiplier: Optional[float] = None
    cache_write_5m_multiplier: float = 1.0
    cache_write_1h_multiplier: float = 1.0
    storage_per_1m_per_hour: float = 0.0
    min_cache_tokens: int = 1024
    supports_5m_ttl: bool = True
    supports_1h_ttl: bool = False
    supports_caching: bool = True
    notes: str = ""


@dataclass(frozen=True)
class ProviderCacheSpec:
    provider_id: str
    verified_on: str
    source_url: str
    caching_mode: str  # "explicit_or_automatic" | "implicit_prefix" | "explicit_and_implicit" | "passthrough" | "none"
    default_ttl: str
    supported_ttls: Tuple[str, ...]
    max_breakpoints: int
    lookback_blocks: int
    block_step_tokens: int
    cache_invalidators: Tuple[str, ...]
    supports_prewarm_zero_tokens: bool
    concurrent_write_behavior: str
    supports_deferred_tools: bool = False
    deferred_tool_search_type: Optional[str] = None
    deferred_tool_beta: Optional[str] = None
    supports_usage_cache_telemetry: bool = True
    diagnostics_tooling: str = ""
    models: Tuple[ModelPricingSpec, ...] = field(default_factory=tuple)
    default_model_spec: ModelPricingSpec = field(
        default_factory=lambda: ModelPricingSpec(
            model_pattern="*",
            input_per_1m=0.0,
            output_per_1m=0.0,
            supports_caching=False,
        )
    )


# Official documentation tables — verified on 2026-12-03.
PROVIDER_CACHE_SPECS: Dict[str, ProviderCacheSpec] = {
    "anthropic": ProviderCacheSpec(
        provider_id="anthropic",
        verified_on=VERIFIED_ON,
        source_url="https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
        caching_mode="explicit_or_automatic",
        default_ttl="5m",
        supported_ttls=("5m", "1h"),
        max_breakpoints=4,
        lookback_blocks=20,
        block_step_tokens=1,
        cache_invalidators=(
            "tools",
            "system",
            "model",
            "thinking_enabled",
            "thinking_budget_tokens",
            "output_config.effort",
            "tool_choice",
            "speed_mode",
            "beta_headers",
            "mixed_ttl_conflict_400",
        ),
        supports_prewarm_zero_tokens=True,  # max_tokens=0 (non-streaming, non-thinking)
        concurrent_write_behavior="must_await_first_writer_response_start_before_fanout",
        supports_deferred_tools=True,
        deferred_tool_search_type="tool_search_tool_regex_20251119",
        deferred_tool_beta="advanced-tool-use-2025-11-20",
        diagnostics_tooling="Claude Console Prompt Cache Diagnostics (https://platform.claude.com/usage/cache) + response.usage.cache_creation{ephemeral_5m_input_tokens,ephemeral_1h_input_tokens}",
        models=(
            ModelPricingSpec(
                model_pattern=r"claude-(?:sonnet|opus|haiku)-5-5|claude-(?:opus|fable|mythos)-5",
                input_per_1m=3.00,
                output_per_1m=15.00,
                cache_read_multiplier=0.05,
                cache_write_5m_multiplier=1.25,
                cache_write_1h_multiplier=2.00,
                min_cache_tokens=512,
                supports_1h_ttl=True,
                notes="5.5 series lowers floor to 512 tokens and read multiplier to 0.05x.",
            ),
            ModelPricingSpec(
                model_pattern=r"claude-sonnet-4(?:[.-]|$)|claude-3-7-sonnet|claude-3-5-sonnet",
                input_per_1m=3.00,
                output_per_1m=15.00,
                cache_read_per_1m=0.30,
                cache_read_multiplier=0.10,
                cache_write_5m_multiplier=1.25,
                cache_write_1h_multiplier=2.00,
                min_cache_tokens=1024,
                supports_1h_ttl=True,
            ),
            ModelPricingSpec(
                model_pattern=r"claude-opus-4-7",
                input_per_1m=5.00,
                output_per_1m=25.00,
                cache_read_per_1m=0.50,
                cache_read_multiplier=0.10,
                cache_write_5m_multiplier=1.25,
                cache_write_1h_multiplier=2.00,
                min_cache_tokens=2048,
                supports_1h_ttl=True,
            ),
            ModelPricingSpec(
                model_pattern=r"claude-opus-4",
                input_per_1m=5.00,
                output_per_1m=25.00,
                cache_read_per_1m=0.50,
                cache_read_multiplier=0.10,
                cache_write_5m_multiplier=1.25,
                cache_write_1h_multiplier=2.00,
                min_cache_tokens=1024,
                supports_1h_ttl=True,
            ),
            ModelPricingSpec(
                model_pattern=r"claude-haiku-4-5",
                input_per_1m=1.00,
                output_per_1m=5.00,
                cache_read_per_1m=0.10,
                cache_read_multiplier=0.10,
                cache_write_5m_multiplier=1.25,
                cache_write_1h_multiplier=2.00,
                min_cache_tokens=4096,
                supports_1h_ttl=True,
            ),
            ModelPricingSpec(
                model_pattern=r"claude-3-5-haiku",
                input_per_1m=0.80,
                output_per_1m=4.00,
                cache_read_per_1m=0.08,
                cache_read_multiplier=0.10,
                cache_write_5m_multiplier=1.25,
                cache_write_1h_multiplier=2.00,
                min_cache_tokens=2048,
                supports_1h_ttl=True,
            ),
        ),
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=3.00,
            output_per_1m=15.00,
            cache_read_multiplier=0.10,
            cache_write_5m_multiplier=1.25,
            cache_write_1h_multiplier=2.00,
            min_cache_tokens=1024,
            supports_1h_ttl=True,
        ),
    ),
    "gemini": ProviderCacheSpec(
        provider_id="gemini",
        verified_on=VERIFIED_ON,
        source_url="https://ai.google.dev/gemini-api/docs/pricing",
        caching_mode="explicit_and_implicit",
        default_ttl="implicit",
        supported_ttls=("implicit", "custom_explicit"),
        max_breakpoints=1,
        lookback_blocks=1,
        block_step_tokens=1,
        cache_invalidators=("tools", "system_instruction", "model", "cached_content_handle"),
        supports_prewarm_zero_tokens=False,
        concurrent_write_behavior="explicit_cached_content_handle_shared;implicit_prefix_managed",
        diagnostics_tooling="Google AI Studio / Cloud Billing usageMetadata.{cachedContentTokenCount,cacheTokensDetails} + cachedContents API",
        models=(
            ModelPricingSpec(
                model_pattern=r"gemini-3\.8-flash",
                input_per_1m=0.75,
                output_per_1m=3.75,
                cache_read_per_1m=0.075,
                cache_read_multiplier=0.10,
                storage_per_1m_per_hour=0.50,  # Intro through 2026-12-31 ($1.00 from 2027-01-01)
                min_cache_tokens=4096,
                supports_1h_ttl=True,
                notes="Introductory rate valid through 2026-12-31 per ai.google.dev/gemini-api/docs/pricing.",
            ),
            ModelPricingSpec(
                model_pattern=r"gemini-3\.1-pro|gemini-3-pro",
                input_per_1m=2.00,
                output_per_1m=12.00,
                cache_read_per_1m=0.20,
                cache_read_multiplier=0.10,
                storage_per_1m_per_hour=0.50,
                min_cache_tokens=4096,
                supports_1h_ttl=True,
            ),
            ModelPricingSpec(
                model_pattern=r"gemini-4",
                input_per_1m=1.25,
                output_per_1m=10.00,
                cache_read_multiplier=0.05,
                storage_per_1m_per_hour=0.0,
                min_cache_tokens=4096,
                notes="Gemini 4 relies on implicit caching (95% discount, 0 storage fee).",
            ),
            ModelPricingSpec(
                model_pattern=r"gemini-2\.5-pro|gemini-2\.5-flash|gemini-3\.[567]-flash|gemini-3-flash",
                input_per_1m=0.30,
                output_per_1m=2.50,
                cache_read_multiplier=0.10,
                storage_per_1m_per_hour=0.50,
                min_cache_tokens=2048,
                supports_1h_ttl=True,
            ),
        ),
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=0.75,
            output_per_1m=3.75,
            cache_read_multiplier=0.10,
            storage_per_1m_per_hour=0.50,
            min_cache_tokens=4096,
            supports_1h_ttl=True,
        ),
    ),
    "openai": ProviderCacheSpec(
        provider_id="openai",
        verified_on=VERIFIED_ON,
        source_url="https://platform.openai.com/docs/guides/prompt-caching",
        caching_mode="implicit_prefix",
        default_ttl="5-10m_inactivity",
        supported_ttls=("5-10m_inactivity", "24h"),
        max_breakpoints=0,
        lookback_blocks=1,
        block_step_tokens=128,
        cache_invalidators=("tools", "developer_system", "messages_prefix", "model", "prompt_cache_key"),
        supports_prewarm_zero_tokens=False,
        concurrent_write_behavior="route_via_stable_prompt_cache_key",
        diagnostics_tooling="OpenAI Usage Dashboard (https://platform.openai.com/usage) + usage.prompt_tokens_details.cached_tokens",
        models=(
            ModelPricingSpec(
                model_pattern=r"gpt-4\.1-nano",
                input_per_1m=0.10,
                output_per_1m=0.40,
                cache_read_per_1m=0.025,
                cache_read_multiplier=0.25,
                min_cache_tokens=1024,
            ),
            ModelPricingSpec(
                model_pattern=r"gpt-4\.1-mini",
                input_per_1m=0.40,
                output_per_1m=1.60,
                cache_read_per_1m=0.10,
                cache_read_multiplier=0.25,
                min_cache_tokens=1024,
            ),
            ModelPricingSpec(
                model_pattern=r"gpt-4\.1",
                input_per_1m=2.00,
                output_per_1m=8.00,
                cache_read_per_1m=0.50,
                cache_read_multiplier=0.25,
                min_cache_tokens=1024,
            ),
            ModelPricingSpec(
                model_pattern=r"gpt-4o-mini",
                input_per_1m=0.15,
                output_per_1m=0.60,
                cache_read_per_1m=0.075,
                cache_read_multiplier=0.50,
                min_cache_tokens=1024,
            ),
            ModelPricingSpec(
                model_pattern=r"gpt-4o",
                input_per_1m=2.50,
                output_per_1m=10.00,
                cache_read_per_1m=1.25,
                cache_read_multiplier=0.50,
                min_cache_tokens=1024,
            ),
            ModelPricingSpec(
                model_pattern=r"o4-mini",
                input_per_1m=1.10,
                output_per_1m=4.40,
                cache_read_per_1m=0.275,
                cache_read_multiplier=0.25,
                min_cache_tokens=1024,
            ),
            ModelPricingSpec(
                model_pattern=r"o3-mini",
                input_per_1m=1.10,
                output_per_1m=4.40,
                cache_read_per_1m=0.55,
                cache_read_multiplier=0.50,
                min_cache_tokens=1024,
            ),
        ),
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=2.00,
            output_per_1m=8.00,
            cache_read_multiplier=0.50,
            min_cache_tokens=1024,
        ),
    ),
    "groq": ProviderCacheSpec(
        provider_id="groq",
        verified_on=VERIFIED_ON,
        source_url="https://console.groq.com/docs/prompt-caching",
        caching_mode="implicit_prefix",
        default_ttl="2h",
        supported_ttls=("2h",),
        max_breakpoints=0,
        lookback_blocks=1,
        block_step_tokens=1,
        cache_invalidators=("tools", "system", "messages_prefix", "model"),
        supports_prewarm_zero_tokens=False,
        concurrent_write_behavior="volatile_memory_prefix_reuse",
        diagnostics_tooling="Groq Console Usage + usage.prompt_tokens_details.cached_tokens",
        models=(
            ModelPricingSpec(
                model_pattern=r"openai/gpt-oss-120b|gpt-oss-120b",
                input_per_1m=0.15,
                output_per_1m=0.60,
                cache_read_per_1m=0.075,
                cache_read_multiplier=0.50,
                min_cache_tokens=1024,
                notes="Cached tokens receive 50% discount and do not count toward initial ITPM limit check.",
            ),
            ModelPricingSpec(
                model_pattern=r"openai/gpt-oss-20b|gpt-oss-20b|gpt-oss-safeguard-20b",
                input_per_1m=0.075,
                output_per_1m=0.30,
                cache_read_per_1m=0.0375,
                cache_read_multiplier=0.50,
                min_cache_tokens=1024,
            ),
        ),
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=0.15,
            output_per_1m=0.60,
            supports_caching=False,
            min_cache_tokens=0,
        ),
    ),
    "deepseek": ProviderCacheSpec(
        provider_id="deepseek",
        verified_on=VERIFIED_ON,
        source_url="https://api-docs.deepseek.com/guides/kv_cache",
        caching_mode="implicit_prefix",
        default_ttl="disk_managed",
        supported_ttls=("disk_managed",),
        max_breakpoints=0,
        lookback_blocks=1,
        block_step_tokens=64,
        cache_invalidators=("tools", "system", "messages_prefix", "model"),
        supports_prewarm_zero_tokens=False,
        concurrent_write_behavior="distributed_disk_prefix",
        diagnostics_tooling="DeepSeek API Usage usage.{prompt_cache_hit_tokens,prompt_cache_miss_tokens}",
        models=(
            ModelPricingSpec(
                model_pattern=r"deepseek-reasoner|deepseek-r1",
                input_per_1m=0.55,
                output_per_1m=2.19,
                cache_read_per_1m=0.14,
                cache_read_multiplier=0.25,
                min_cache_tokens=64,
            ),
            ModelPricingSpec(
                model_pattern=r"deepseek-chat|deepseek",
                input_per_1m=0.27,
                output_per_1m=1.10,
                cache_read_per_1m=0.07,
                cache_read_multiplier=0.25,
                min_cache_tokens=64,
            ),
        ),
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=0.27,
            output_per_1m=1.10,
            cache_read_multiplier=0.25,
            min_cache_tokens=64,
        ),
    ),
    "openrouter": ProviderCacheSpec(
        provider_id="openrouter",
        verified_on=VERIFIED_ON,
        source_url="https://openrouter.ai/docs/features/prompt-caching",
        caching_mode="passthrough",
        default_ttl="5m",
        supported_ttls=("5m", "1h"),
        max_breakpoints=4,
        lookback_blocks=20,
        block_step_tokens=1,
        cache_invalidators=("tools", "system", "messages_prefix", "model", "provider_route"),
        supports_prewarm_zero_tokens=False,
        concurrent_write_behavior="provider_sticky_routing",
        diagnostics_tooling="OpenRouter Activity Logs (https://openrouter.ai/activity) + usage.{cached_tokens,cache_discount}",
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=3.00,
            output_per_1m=15.00,
            cache_read_multiplier=0.10,
            cache_write_5m_multiplier=1.25,
            min_cache_tokens=1024,
        ),
    ),
    "ollama": ProviderCacheSpec(
        provider_id="ollama",
        verified_on=VERIFIED_ON,
        source_url="https://docs.ollama.com/api",
        caching_mode="implicit_prefix",
        default_ttl="5m",
        supported_ttls=("5m", "60m", "-1"),
        max_breakpoints=0,
        lookback_blocks=1,
        block_step_tokens=1,
        cache_invalidators=("tools", "system", "messages_prefix", "model", "num_ctx", "keep_alive_evict"),
        supports_prewarm_zero_tokens=False,
        concurrent_write_behavior="single_model_kv_slot_reuse",
        supports_usage_cache_telemetry=False,
        diagnostics_tooling="Ollama /api/chat {prompt_eval_count,prompt_eval_duration,load_duration} + ollama ps KV state",
        default_model_spec=ModelPricingSpec(
            model_pattern="*",
            input_per_1m=0.0,
            output_per_1m=0.0,
            cache_read_per_1m=0.0,
            cache_read_multiplier=1.0,
            min_cache_tokens=0,
            supports_caching=True,
        ),
    ),
}


@dataclass
class PromptCachingPolicy:
    """Runtime feature-flag & per-provider kill-switch config (no caching logic hard-coded)."""

    enabled: bool = True
    ttl_policy: str = "5m"  # "5m" | "1h" | "auto"
    disabled_providers: Tuple[str, ...] = ()
    anthropic_automatic_caching: bool = True
    anthropic_pin_prefix_breakpoint: bool = True
    ollama_keep_alive: str = "5m"
    openai_prompt_cache_retention: Optional[str] = None
    openai_prompt_cache_mode: str = "auto"  # "auto" | "implicit" | "explicit"
    gemini_cached_content: Optional[str] = None
    enable_prewarm: bool = False
    enable_keep_alive: bool = False
    prewarm_on_typing: bool = True
    tool_result_max_chars: int = 3500
    compaction_token_threshold: int = 24000
    compaction_small_local_threshold: int = 6000
    rewarm_after_compaction: bool = True
    deferred_tool_threshold: int = 12
    keep_alive_cooldown_fraction: float = 0.72
    max_keep_alive_pings_per_idle: int = 2
    max_keep_alive_cost_fraction: float = 0.50
    min_tokens_floor_override: Optional[int] = None
    low_hit_rate_threshold: float = 0.50

    def is_enabled_for(self, provider_id: str) -> bool:
        if not self.enabled:
            return False
        norm = normalize_provider_key(provider_id)
        disabled = {normalize_provider_key(p) for p in self.disabled_providers if (p or "").strip()}
        raw_disabled = {(p or "").strip().lower() for p in self.disabled_providers if (p or "").strip()}
        raw = (provider_id or "").strip().lower()
        return norm not in disabled and raw not in raw_disabled

    def resolve_ttl(
        self,
        spec: ProviderCacheSpec,
        *,
        long_idle_expected: bool = False,
        shared_multi_session: bool = False,
    ) -> str:
        """Select validated TTL from config table (`5m` default; `1h` for long-idle/shared)."""
        raw = (self.ttl_policy or spec.default_ttl or "5m").strip().lower()
        if raw == "auto":
            raw = "1h" if (long_idle_expected or shared_multi_session) else "5m"
        if raw in spec.supported_ttls:
            return raw
        if spec.default_ttl in spec.supported_ttls:
            return spec.default_ttl
        return spec.supported_ttls[0] if spec.supported_ttls else "5m"


def _parse_bool_flag(val: Any, default: bool) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("1", "true", "yes", "on"):
            return True
        if low in ("0", "false", "no", "off"):
            return False
    return default


def load_prompt_caching_policy(config: Optional[Dict[str, Any]] = None) -> PromptCachingPolicy:
    """Build runtime `PromptCachingPolicy` from config dict + env feature-flag kill switches."""
    import os

    llm_cfg = ((config or {}).get("llm") or {}) if isinstance(config, dict) else {}
    pc_cfg = llm_cfg.get("prompt_caching")
    if not isinstance(pc_cfg, dict):
        pc_cfg = (config or {}).get("prompt_caching") if isinstance(config, dict) else {}
    if not isinstance(pc_cfg, dict):
        pc_cfg = {}

    enabled = _parse_bool_flag(
        os.environ.get("SHILPI_PROMPT_CACHING_ENABLED"),
        _parse_bool_flag(pc_cfg.get("enabled"), True),
    )
    ttl_policy = str(
        os.environ.get("SHILPI_PROMPT_CACHING_TTL") or pc_cfg.get("ttl_policy") or "5m"
    ).strip().lower() or "5m"

    raw_disabled = pc_cfg.get("disabled_providers") or ()
    if isinstance(raw_disabled, str):
        disabled_list = [p.strip().lower() for p in raw_disabled.split(",") if p.strip()]
    elif isinstance(raw_disabled, (list, tuple, set)):
        disabled_list = [str(p).strip().lower() for p in raw_disabled if str(p).strip()]
    else:
        disabled_list = []

    env_disabled = os.environ.get("SHILPI_PROMPT_CACHING_DISABLED_PROVIDERS", "")
    if env_disabled.strip():
        disabled_list.extend(p.strip().lower() for p in env_disabled.split(",") if p.strip())

    # Deduplicate deterministically preserving order
    seen_disabled: Dict[str, None] = {}
    for p in disabled_list:
        seen_disabled[p] = None

    ollama_keep_alive = str(
        os.environ.get("SHILPI_OLLAMA_KEEP_ALIVE")
        or pc_cfg.get("ollama_keep_alive")
        or ("60m" if ttl_policy in ("1h", "60m") else "5m")
    ).strip()

    min_override = pc_cfg.get("min_tokens_floor_override")
    try:
        min_override_int = int(min_override) if min_override is not None else None
    except (TypeError, ValueError):
        min_override_int = None

    return PromptCachingPolicy(
        enabled=enabled,
        ttl_policy=ttl_policy,
        disabled_providers=tuple(seen_disabled.keys()),
        anthropic_automatic_caching=_parse_bool_flag(pc_cfg.get("anthropic_automatic_caching"), True),
        anthropic_pin_prefix_breakpoint=_parse_bool_flag(pc_cfg.get("anthropic_pin_prefix_breakpoint"), True),
        ollama_keep_alive=ollama_keep_alive or "5m",
        openai_prompt_cache_retention=(
            str(pc_cfg.get("openai_prompt_cache_retention")).strip()
            if pc_cfg.get("openai_prompt_cache_retention")
            else None
        ),
        openai_prompt_cache_mode=str(pc_cfg.get("openai_prompt_cache_mode") or "auto").strip().lower(),
        gemini_cached_content=(
            str(pc_cfg.get("gemini_cached_content")).strip()
            if pc_cfg.get("gemini_cached_content")
            else None
        ),
        enable_prewarm=_parse_bool_flag(
            os.environ.get("SHILPI_PROMPT_CACHING_PREWARM"),
            _parse_bool_flag(pc_cfg.get("enable_prewarm"), False),
        ),
        enable_keep_alive=_parse_bool_flag(
            os.environ.get("SHILPI_PROMPT_CACHING_KEEP_ALIVE"),
            _parse_bool_flag(pc_cfg.get("enable_keep_alive"), False),
        ),
        prewarm_on_typing=_parse_bool_flag(pc_cfg.get("prewarm_on_typing"), True),
        tool_result_max_chars=max(400, int(pc_cfg.get("tool_result_max_chars") or 3500)),
        compaction_token_threshold=max(2000, int(pc_cfg.get("compaction_token_threshold") or 24000)),
        compaction_small_local_threshold=max(1000, int(pc_cfg.get("compaction_small_local_threshold") or 6000)),
        rewarm_after_compaction=_parse_bool_flag(pc_cfg.get("rewarm_after_compaction"), True),
        deferred_tool_threshold=max(4, int(pc_cfg.get("deferred_tool_threshold") or 12)),
        keep_alive_cooldown_fraction=float(pc_cfg.get("keep_alive_cooldown_fraction") or 0.72),
        max_keep_alive_pings_per_idle=max(1, int(pc_cfg.get("max_keep_alive_pings_per_idle") or 2)),
        max_keep_alive_cost_fraction=float(pc_cfg.get("max_keep_alive_cost_fraction") or 0.50),
        min_tokens_floor_override=min_override_int,
        low_hit_rate_threshold=max(0.0, min(1.0, float(pc_cfg.get("low_hit_rate_threshold") or 0.50))),
    )


def calculate_ttl_breakeven(
    provider_id: str,
    model_name: str,
    *,
    prefix_tokens: int = 4096,
) -> Dict[str, Any]:
    """Compute 5m vs 1h TTL break-even windows/reads directly from verified pricing config."""
    mspec = lookup_model_cache_spec(provider_id, model_name)
    read_mult = (
        mspec.cache_read_per_1m / mspec.input_per_1m
        if (mspec.cache_read_per_1m is not None and mspec.input_per_1m > 0)
        else (mspec.cache_read_multiplier if mspec.cache_read_multiplier is not None else 1.0)
    )
    savings_per_hit = max(0.0, 1.0 - read_mult)
    w5 = mspec.cache_write_5m_multiplier
    w1h = mspec.cache_write_1h_multiplier

    reads_vs_uncached_5m = ((w5 - 1.0) / savings_per_hit) if savings_per_hit > 0 else float("inf")
    reads_vs_uncached_1h = ((w1h - 1.0) / savings_per_hit) if savings_per_hit > 0 else float("inf")
    # If each active window separated by >5m idle pause forces a fresh 5m cache write:
    # 5m cost factor = W*(w5 - read_mult) + N*read_mult; 1h cost factor = (w1h - read_mult) + N*read_mult.
    # 1h beats 5m once W > (w1h - read_mult) / (w5 - read_mult).
    denom = max(1e-9, w5 - read_mult)
    windows_1h_beats_5m = (w1h - read_mult) / denom

    return {
        "provider_id": provider_id,
        "model_name": model_name,
        "prefix_tokens": prefix_tokens,
        "write_5m_multiplier": w5,
        "write_1h_multiplier": w1h,
        "read_multiplier": round(read_mult, 4),
        "reads_to_breakeven_5m_vs_uncached": round(reads_vs_uncached_5m, 3),
        "reads_to_breakeven_1h_vs_uncached": round(reads_vs_uncached_1h, 3),
        "idle_windows_1h_beats_5m": round(windows_1h_beats_5m, 3),
        "min_idle_windows_integer": int(windows_1h_beats_5m) + 1,
    }


_SECRET_PATTERNS: Tuple[re.Pattern[str], ...] = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\bAIza[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bgsk_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bhf_[A-Za-z0-9]{16,}\b"),
    re.compile(r"\bAQ\.[A-Za-z0-9._-]{20,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._-]{20,}\b", re.IGNORECASE),
    re.compile(r"-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----"),
)


def has_secret_material(text: str) -> bool:
    """Return True if text appears to contain an API key, bearer token, or private key (Rule 6)."""
    if not text:
        return False
    return any(pat.search(text) for pat in _SECRET_PATTERNS)


def redact_secrets(text: str) -> str:
    """Replace secret-like substrings before any context leaves a trusted boundary."""
    out = text or ""
    for pat in _SECRET_PATTERNS:
        out = pat.sub("[REDACTED_SECRET]", out)
    return out


def normalize_provider_key(provider_id: str) -> str:
    low = (provider_id or "").strip().lower()
    if low in ("google", "google_genai"):
        return "gemini"
    if low in ("claude", "anthropic_api"):
        return "anthropic"
    return low or "ollama"


def get_provider_cache_spec(provider_id: str) -> ProviderCacheSpec:
    key = normalize_provider_key(provider_id)
    return PROVIDER_CACHE_SPECS.get(key, PROVIDER_CACHE_SPECS["ollama"])


def lookup_model_cache_spec(provider_id: str, model_name: str = "") -> ModelPricingSpec:
    spec = get_provider_cache_spec(provider_id)
    low = (model_name or "").strip().lower()
    if low:
        for row in spec.models:
            if re.search(row.model_pattern, low, re.IGNORECASE):
                return row
    return spec.default_model_spec


def calculate_cost_usd(
    provider_id: str,
    model_name: str,
    *,
    input_tokens: int,
    output_tokens: int,
    cache_creation_tokens: int = 0,
    cache_read_tokens: int = 0,
    ttl: str = "5m",
    cache_creation_5m_tokens: Optional[int] = None,
    cache_creation_1h_tokens: Optional[int] = None,
) -> float:
    """Compute exact USD cost from the verified config table (Rule 1)."""
    mspec = lookup_model_cache_spec(provider_id, model_name)
    total_creation = max(0, int(cache_creation_tokens))
    if cache_creation_5m_tokens is not None or cache_creation_1h_tokens is not None:
        c5m = max(0, int(cache_creation_5m_tokens or 0))
        c1h = max(0, int(cache_creation_1h_tokens or 0))
        total_creation = max(total_creation, c5m + c1h)
    else:
        c5m = total_creation if ttl != "1h" else 0
        c1h = total_creation if ttl == "1h" else 0

    uncached_in = max(0, int(input_tokens) - int(cache_read_tokens) - total_creation)
    read_price = (
        mspec.cache_read_per_1m
        if mspec.cache_read_per_1m is not None
        else mspec.input_per_1m * (mspec.cache_read_multiplier if mspec.cache_read_multiplier is not None else 1.0)
    )
    creation_cost = (
        (c5m / 1_000_000.0) * (mspec.input_per_1m * mspec.cache_write_5m_multiplier)
        + (c1h / 1_000_000.0) * (mspec.input_per_1m * mspec.cache_write_1h_multiplier)
    )
    total = (
        (uncached_in / 1_000_000.0) * mspec.input_per_1m
        + creation_cost
        + (max(0, int(cache_read_tokens)) / 1_000_000.0) * read_price
        + (max(0, int(output_tokens)) / 1_000_000.0) * mspec.output_per_1m
    )
    return round(total, 8)


def calculate_uncached_cost_usd(
    provider_id: str,
    model_name: str,
    *,
    input_tokens: int,
    output_tokens: int,
) -> float:
    """Compute baseline USD cost without prompt caching using the verified config table (Rule 1)."""
    mspec = lookup_model_cache_spec(provider_id, model_name)
    total = (
        (max(0, int(input_tokens)) / 1_000_000.0) * mspec.input_per_1m
        + (max(0, int(output_tokens)) / 1_000_000.0) * mspec.output_per_1m
    )
    return round(total, 8)
