import json
import logging
from typing import Any, Dict, Optional

from agent.core.llm.prompt_builder import VolatileContext
from agent.core.llm_provider import invoke_llm_chat
from agent.core.llm_settings_store import get_runtime_llm_config

_INTENT_SCHEMA_INSTRUCTIONS = """You must respond with a valid JSON object.
Structure:
{
    "actions": [
        {
            "action": "tool_name",
            "reasoning": "short explanation",
            "parameters": { "arg": "value" }
        }
    ]
}

Example:
{ "actions": [ { "action": "chat_tool", "reasoning": "User asked a question", "parameters": { "message": "The capital of France is Paris." } } ] }

If no tool matches, return empty actions list.
Do NOT wrap the output in markdown code blocks. Just valid JSON."""


class LLMInterface:
    """
    Unified interface for interacting with ANY configured LLM provider
    (Ollama, Hugging Face API/Local, LM Studio, llama.cpp, OpenAI, Anthropic, Gemini, Custom).
    """

    def __init__(
        self,
        api_key: str = "",
        model_name: str = "",
        provider: str = "",
        base_url: str = "",
        app_config: Optional[Dict[str, Any]] = None,
    ):
        self.logger = logging.getLogger("LLMInterface")
        self.provider = (provider or "").strip()
        self.model_name = (model_name or "").strip()
        self.api_key = (api_key or "").strip()
        self.base_url = (base_url or "").strip()
        self.app_config = app_config

        # Legacy attribute hints kept for callers inspecting .client / .model
        self.client = True
        self.model = self.model_name or "auto"
        self.ollama_base_url = self.base_url or "http://127.0.0.1:11434"

    def _effective_config(self) -> Dict[str, Any]:
        return get_runtime_llm_config(self.app_config)

    def parse_intent(
        self,
        user_input: str,
        system_context: str,
        *,
        volatile_context: Optional[VolatileContext] = None,
    ) -> dict:
        """Use the active LLM to parse user input into a structured JSON intent."""
        prompt = f'USER INPUT: "{user_input}"'
        try:
            res = invoke_llm_chat(
                self._effective_config(),
                system_prompt=system_context,
                stable_context=_INTENT_SCHEMA_INSTRUCTIONS,
                volatile_context=volatile_context,
                user_input=prompt,
                role="general",
                model_override=self.model_name or None,
                provider_override=self.provider or None,
                api_key_override=(self.api_key if self.api_key and self.api_key != "ollama" else None),
                base_url_override=self.base_url or None,
                temperature=0.2,
                max_tokens=1024,
                timeout=120,
                json_mode=True,
            )
            text = (res.get("text") or "").replace("```json", "").replace("```", "").strip()
            if not text:
                return {"error": "Empty response from LLM"}
            return json.loads(text)
        except Exception as exc:
            err_str = str(exc)
            if "429" in err_str or "quota" in err_str.lower():
                return {"error": "rate_limit", "message": "API quota exceeded. Please wait or switch providers in Settings."}
            self.logger.error(f"LLM parse_intent failed: {exc}")
            return {"error": err_str}

    def chat(self, system_prompt: str, user_input: str) -> str:
        """Simple chat completion returning text from the configured provider."""
        try:
            res = invoke_llm_chat(
                self._effective_config(),
                system_prompt=system_prompt,
                user_input=user_input,
                role="general",
                model_override=self.model_name or None,
                provider_override=self.provider or None,
                api_key_override=(self.api_key if self.api_key and self.api_key != "ollama" else None),
                base_url_override=self.base_url or None,
                temperature=0.7,
                max_tokens=1024,
                timeout=120,
            )
            return res.get("text") or ""
        except Exception as exc:
            self.logger.error(f"LLM chat failed: {exc}")
            return f"I encountered an error thinking about that: {exc}"
