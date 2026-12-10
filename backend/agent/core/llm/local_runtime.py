"""
Local LLM Runtime - GGUF-compatible offline inference.

This module provides a unified interface for local LLM inference
supporting both Ollama (localhost API) and llama-cpp-python (pure local).
"""
import logging
import time
from typing import Optional, Dict, Any, Generator, List
from dataclasses import dataclass
from enum import Enum
from abc import ABC, abstractmethod


class LLMBackend(Enum):
    """Supported LLM backend types."""
    OLLAMA = "ollama"
    LLAMA_CPP = "llama_cpp"
    UNIVERSAL = "universal"


@dataclass
class GenerationConfig:
    """Configuration for text generation."""
    max_tokens: int = 512
    temperature: float = 0.7
    top_p: float = 0.9
    top_k: int = 40
    repeat_penalty: float = 1.1
    stop_sequences: List[str] = None
    
    def __post_init__(self):
        if self.stop_sequences is None:
            self.stop_sequences = []


@dataclass
class GenerationResult:
    """Result of text generation."""
    text: str
    tokens_generated: int
    finish_reason: str
    model_name: str
    tokens_per_second: float = 0.0


class BaseLLMBackend(ABC):
    """Abstract base class for LLM backends."""
    
    @abstractmethod
    def generate(self, prompt: str, config: GenerationConfig) -> GenerationResult:
        """Generate text from prompt."""
        pass
    
    @abstractmethod
    def generate_stream(self, prompt: str, config: GenerationConfig) -> Generator[str, None, None]:
        """Stream text generation."""
        pass
    
    @abstractmethod
    def is_available(self) -> bool:
        """Check if backend is available."""
        pass


class OllamaBackend(BaseLLMBackend):
    """Ollama backend for local inference via localhost API."""
    
    def __init__(self, model_name: str = "phi3:mini", base_url: str = "http://localhost:11434"):
        self.logger = logging.getLogger("OllamaBackend")
        self.model_name = model_name
        self.base_url = base_url
        self.client = None
        
        try:
            from openai import OpenAI
            self.client = OpenAI(
                base_url=f"{base_url}/v1",
                api_key="ollama"
            )
            self.logger.info(f"Ollama backend initialized: {model_name}")
        except ImportError:
            self.logger.error("openai package not found for Ollama backend")
        except Exception as e:
            self.logger.error(f"Failed to initialize Ollama: {e}")
    
    def is_available(self) -> bool:
        if not self.client:
            return False
        try:
            # Simple ping to check if Ollama is running
            self.client.models.list()
            return True
        except Exception:
            return False
    
    def generate(self, prompt: str, config: GenerationConfig, images: Optional[List[str]] = None) -> GenerationResult:
        start_time = time.monotonic()
        try:
            import requests
            from agent.core.llm.cache_strategy import apply_cache_strategy
            from agent.core.llm.cache_observability import get_default_cache_observer
            from agent.core.llm.session_cache_manager import ttl_to_seconds

            user_msg: Dict[str, Any] = {"role": "user", "content": prompt}
            if images:
                user_msg["images"] = images

            cache_plan = apply_cache_strategy(
                provider_id="ollama",
                model_name=self.model_name,
                messages=[user_msg],
                session_id="local_runtime",
            )
            payload: Dict[str, Any] = {
                "model": self.model_name,
                "messages": cache_plan.messages,
                "stream": False,
                "options": {
                    "num_ctx": 2048,
                    "temperature": config.temperature,
                    "num_predict": config.max_tokens,
                },
            }
            if cache_plan.applied and cache_plan.invoke_kwargs.get("keep_alive"):
                payload["keep_alive"] = cache_plan.invoke_kwargs["keep_alive"]

            resp = requests.post(f"{self.base_url}/api/chat", json=payload, timeout=120)
            if resp.status_code != 200 and "requires more system memory" in resp.text.lower() and self.model_name != "qwen2.5:1.5b":
                self.logger.warning(f"Ollama RAM limit hit for {self.model_name}. Retrying with qwen2.5:1.5b...")
                payload["model"] = "qwen2.5:1.5b"
                resp = requests.post(f"{self.base_url}/api/chat", json=payload, timeout=120)

            dt_ms = (time.monotonic() - start_time) * 1000.0
            if resp.status_code == 200:
                data = resp.json()
                msg = data.get("message", {}).get("content", "").strip()
                tokens = data.get("eval_count", 0)
                eval_dur = data.get("eval_duration", 0)
                tps = tokens / (eval_dur / 1e9) if eval_dur > 0 else 0.0
                try:
                    get_default_cache_observer().record_call(
                        provider_id="ollama",
                        model_name=payload["model"],
                        ttl=cache_plan.effective_ttl,
                        latency_ms=dt_ms,
                        messages=[user_msg],
                        response_or_usage=data,
                        fallback_input_tokens=cache_plan.estimated_prefix_tokens,
                        fallback_output_tokens=tokens or max(1, (len(msg) + 3) // 4),
                        below_min_cache_tokens=cache_plan.below_min_cache_tokens,
                        session_id="local_runtime",
                        task_id="local_runtime_generate",
                        call_started_monotonic=start_time,
                        ttl_seconds=ttl_to_seconds(cache_plan.effective_ttl),
                    )
                except Exception:
                    pass

                return GenerationResult(
                    text=msg,
                    tokens_generated=tokens,
                    finish_reason="stop",
                    model_name=payload["model"],
                    tokens_per_second=tps,
                )

            return GenerationResult(
                text=f"Error: Ollama returned {resp.status_code}: {resp.text}",
                tokens_generated=0,
                finish_reason="error",
                model_name=self.model_name,
            )
        except Exception as e:
            self.logger.error(f"Ollama generation failed: {e}")
            return GenerationResult(
                text=f"Error: {e}",
                tokens_generated=0,
                finish_reason="error",
                model_name=self.model_name,
            )
    
    def generate_stream(self, prompt: str, config: GenerationConfig, images: Optional[List[str]] = None) -> Generator[str, None, None]:
        start_time = time.monotonic()
        try:
            import requests
            import json
            from agent.core.llm.cache_strategy import apply_cache_strategy
            from agent.core.llm.cache_observability import get_default_cache_observer
            from agent.core.llm.session_cache_manager import ttl_to_seconds

            user_msg: Dict[str, Any] = {"role": "user", "content": prompt}
            if images:
                user_msg["images"] = images

            cache_plan = apply_cache_strategy(
                provider_id="ollama",
                model_name=self.model_name,
                messages=[user_msg],
                session_id="local_runtime",
            )
            payload: Dict[str, Any] = {
                "model": self.model_name,
                "messages": cache_plan.messages,
                "stream": True,
                "options": {
                    "num_ctx": 4096,
                    "temperature": config.temperature,
                    "num_predict": config.max_tokens,
                },
            }
            if cache_plan.applied and cache_plan.invoke_kwargs.get("keep_alive"):
                payload["keep_alive"] = cache_plan.invoke_kwargs["keep_alive"]

            resp = requests.post(
                f"{self.base_url}/api/chat",
                json=payload,
                stream=True,
                timeout=120,
            )

            if resp.status_code == 200:
                last_usage: Dict[str, Any] = {}
                chunks_chars = 0
                for line in resp.iter_lines():
                    if line:
                        chunk = json.loads(line.decode("utf-8"))
                        if chunk.get("done"):
                            last_usage = chunk
                        content = chunk.get("message", {}).get("content", "")
                        if content:
                            chunks_chars += len(content)
                            yield content
                try:
                    get_default_cache_observer().record_call(
                        provider_id="ollama",
                        model_name=self.model_name,
                        ttl=cache_plan.effective_ttl,
                        latency_ms=(time.monotonic() - start_time) * 1000.0,
                        messages=[user_msg],
                        response_or_usage=last_usage or None,
                        fallback_input_tokens=cache_plan.estimated_prefix_tokens,
                        fallback_output_tokens=max(1, (chunks_chars + 3) // 4) if chunks_chars else 0,
                        below_min_cache_tokens=cache_plan.below_min_cache_tokens,
                        session_id="local_runtime",
                        task_id="local_runtime_stream",
                        call_started_monotonic=start_time,
                        ttl_seconds=ttl_to_seconds(cache_plan.effective_ttl),
                    )
                except Exception:
                    pass
            else:
                yield f"Error: Ollama returned {resp.status_code}: {resp.text}"
        except Exception as e:
            self.logger.error(f"Ollama stream failed: {e}")
            yield f"Error: {e}"


class LlamaCppBackend(BaseLLMBackend):
    """llama-cpp-python backend for pure offline GGUF inference."""
    
    def __init__(self, model_path: str, n_ctx: int = 4096, n_gpu_layers: int = -1):
        self.logger = logging.getLogger("LlamaCppBackend")
        self.model_path = model_path
        self.model = None
        
        try:
            from llama_cpp import Llama
            self.logger.info(f"Loading GGUF model from {model_path}...")
            self.model = Llama(
                model_path=model_path,
                n_ctx=n_ctx,
                n_gpu_layers=n_gpu_layers,
                verbose=False
            )
            self.logger.info("GGUF model loaded successfully.")
        except ImportError:
            self.logger.error("llama-cpp-python not installed")
        except Exception as e:
            self.logger.error(f"Failed to load GGUF model: {e}")
    
    def is_available(self) -> bool:
        return self.model is not None
    
    def generate(self, prompt: str, config: GenerationConfig, images: Optional[List[str]] = None) -> GenerationResult:
        if not self.model:
            return GenerationResult(
                text="Error: llama-cpp backend not available",
                tokens_generated=0,
                finish_reason="error",
                model_name=self.model_path
            )
        
        if images:
             self.logger.warning("LlamaCppBackend does not support images yet.")

        try:
            output = self.model(
                prompt,
                max_tokens=config.max_tokens,
                temperature=config.temperature,
                top_p=config.top_p,
                top_k=config.top_k,
                repeat_penalty=config.repeat_penalty,
                stop=config.stop_sequences if config.stop_sequences else None
            )
            
            # Simple TPS calculation for LlamaCpp
            tokens = output['usage']['completion_tokens']
            # Note: llama-cpp doesn't easily expose duration in this dict without calculating it ourselves, 
            # but we can't easily wrap 'self.model' call efficiently without overhead.
            # For now, TPS is 0.0 for LlamaCpp unless we wrap it similarly.
            
            return GenerationResult(
                text=output['choices'][0]['text'],
                tokens_generated=tokens,
                finish_reason=output['choices'][0]['finish_reason'],
                model_name=self.model_path,
                tokens_per_second=0.0 # Placeholder
            )
        except Exception as e:
            self.logger.error(f"llama-cpp generation failed: {e}")
            return GenerationResult(
                text=f"Error: {e}",
                tokens_generated=0,
                finish_reason="error",
                model_name=self.model_path
            )
    
    def generate_stream(self, prompt: str, config: GenerationConfig, images: Optional[List[str]] = None) -> Generator[str, None, None]:
        if not self.model:
            yield "Error: llama-cpp backend not available"
            return
        
        try:
            stream = self.model(
                prompt,
                max_tokens=config.max_tokens,
                temperature=config.temperature,
                stream=True
            )
            
            for output in stream:
                if output['choices'][0]['text']:
                    yield output['choices'][0]['text']
        except Exception as e:
            self.logger.error(f"llama-cpp stream failed: {e}")
            yield f"Error: {e}"


class LocalLLMRuntime:
    """
    Unified Local LLM Runtime.
    
    Provides a single interface for local LLM inference supporting
    multiple backends (Ollama, llama-cpp-python).
    """
    
    def __init__(
        self,
        backend: LLMBackend = LLMBackend.OLLAMA,
        model_name: str = "phi3:mini",
        model_path: Optional[str] = None,
        config: Dict[str, Any] = None,
        app_config: Optional[Dict[str, Any]] = None,
    ):
        """
        Initialize the Unified LLM Runtime (supports Ollama, Hugging Face API/Local,
        LM Studio, llama.cpp, OpenAI, Anthropic, Gemini, and custom providers).
        """
        self.logger = logging.getLogger("LocalLLMRuntime")
        self.backend_type = backend
        self.config = config or {}
        self.app_config = app_config if app_config is not None else {"llm": self.config}
        self._backend: Optional[BaseLLMBackend] = None
        self.last_tps: float = 0.0  # Track performance
        self.model_name = model_name
        self.model_path = model_path

        # Initialize local fallback backend cleanly
        if backend == LLMBackend.OLLAMA:
            self._backend = OllamaBackend(
                model_name=model_name,
                base_url=self.config.get('ollama_url', 'http://localhost:11434')
            )
        elif backend == LLMBackend.LLAMA_CPP and model_path:
            self._backend = LlamaCppBackend(
                model_path=model_path,
                n_ctx=self.config.get('context_size', 4096),
                n_gpu_layers=self.config.get('gpu_layers', -1)
            )

        self.logger.info(f"LocalLLMRuntime initialized with backend: {backend.value}")

    def update_config(self, app_config: Dict[str, Any]) -> None:
        """Hot-reload runtime configuration when user edits Settings."""
        self.app_config = app_config or {}
        self.config = self.app_config.get("llm", {}) or {}
        new_model = self.config.get("model_name") or self.model_name
        new_driver = str(self.config.get("provider") or "ollama").lower()
        self.model_name = new_model
        if new_driver == "ollama":
            self.backend_type = LLMBackend.OLLAMA
            self._backend = OllamaBackend(
                model_name=new_model,
                base_url=self.config.get("ollama_url", "http://127.0.0.1:11434"),
            )
        else:
            self.backend_type = LLMBackend.UNIVERSAL

    def is_available(self) -> bool:
        """Check if the configured LLM runtime (Ollama, Hugging Face, Cloud API, or Custom) is ready."""
        try:
            from agent.core.llm_provider import resolve_provider_connection
            from agent.core.llm_settings_store import get_runtime_llm_config

            eff_cfg = get_runtime_llm_config(self.app_config)
            conn = resolve_provider_connection(eff_cfg, role="general")
            driver = conn.get("driver", "ollama")
            if driver == "ollama":
                if self._backend and isinstance(self._backend, OllamaBackend):
                    self._backend.base_url = conn.get("base_url") or self._backend.base_url
                    return self._backend.is_available()
                return False
            if driver in ("openai", "anthropic", "gemini", "openrouter", "deepseek", "groq", "huggingface_api"):
                return bool(conn.get("api_key"))
            if driver == "openai_compatible":
                return bool(conn.get("base_url"))
            if driver == "huggingface_local":
                try:
                    import transformers  # noqa: F401
                    import torch  # noqa: F401
                    return bool(conn.get("model_name"))
                except ImportError:
                    return False
            if driver == "llamacpp":
                import os as _os
                path = conn.get("base_url") or self.model_path or ""
                return bool(path and _os.path.isfile(path))
        except Exception:
            pass
        return self._backend is not None and self._backend.is_available()
    
    def generate(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        config: Optional[GenerationConfig] = None,
        images: Optional[List[str]] = None
    ) -> GenerationResult:
        """
        Generate text from prompt.
        """
        if not self._backend:
            return GenerationResult(
                text="Error: No LLM backend available",
                tokens_generated=0,
                finish_reason="error",
                model_name="none"
            )
        
        full_prompt = prompt
        if system_prompt:
            full_prompt = f"{system_prompt}\n\nUser: {prompt}\nAssistant:"
        
        if isinstance(self._backend, OllamaBackend):
             result = self._backend.generate(full_prompt, config or GenerationConfig(), images=images)
             self.last_tps = result.tokens_per_second
             return result
        else:
             if hasattr(self._backend, 'generate') and 'images' in self._backend.generate.__code__.co_varnames:
                 result = self._backend.generate(full_prompt, config or GenerationConfig(), images=images)
             else:
                 result = self._backend.generate(full_prompt, config or GenerationConfig())
             
             self.last_tps = result.tokens_per_second
             return result

    
    def generate_stream(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        config: Optional[GenerationConfig] = None,
        images: Optional[List[str]] = None
    ) -> Generator[str, None, None]:
        """
        Stream text generation.
        """
        if not self._backend:
            yield "Error: No LLM backend available"
            return
        
        full_prompt = prompt
        if system_prompt:
            full_prompt = f"{system_prompt}\n\nUser: {prompt}\nAssistant:"
            
        if isinstance(self._backend, OllamaBackend):
             yield from self._backend.generate_stream(full_prompt, config or GenerationConfig(), images=images)
        else:
             yield from self._backend.generate_stream(full_prompt, config or GenerationConfig())
    
    def chat(
        self,
        system_prompt: str,
        user_input: str,
        images: Optional[List[str]] = None,
        model_name: Optional[str] = None,
        role: str = "general",
        provider_override: Optional[str] = None,
    ) -> str:
        """
        Unified chat completion supporting Ollama, Hugging Face, Cloud APIs, and custom servers.
        """
        try:
            from agent.core.llm_provider import invoke_llm_chat
            from agent.core.llm_settings_store import get_runtime_llm_config

            eff_cfg = get_runtime_llm_config(self.app_config)
            res = invoke_llm_chat(
                eff_cfg,
                system_prompt=system_prompt,
                user_input=user_input,
                images=images,
                role=role,
                model_override=model_name,
                provider_override=provider_override,
                temperature=0.7 if role != "vision" else 0.1,
                max_tokens=1024,
                timeout=120,
            )
            if res.get("tps", 0.0) > 0:
                self.last_tps = float(res["tps"])
            return str(res.get("text") or "")
        except Exception as e:
            self.logger.error(f"Chat failed: {e}")
            return f"Error: {e}"
