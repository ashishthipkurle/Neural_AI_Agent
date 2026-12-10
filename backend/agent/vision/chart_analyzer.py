
import logging
import os
import base64
from typing import Dict, Any, Optional
import requests
import json
from agent.vision.screen_eye import ScreenEye

class ChartAnalyzer:
    """
    Industrial Technical Market Analysis Engine.
    
    Analyzes chart screenshots using vision models (via Ollama) and 
    structured technical analysis methodology.
    """
    
    def __init__(self, model_name: str = None):
        self.logger = logging.getLogger("ChartAnalyzer")
        from agent.core.llm_settings_store import get_runtime_llm_config

        self.config = get_runtime_llm_config(self._load_config())
        llm_cfg = self.config.get('llm', {})
        self.model_name = model_name or llm_cfg.get('vision_model', "llava:latest")
        self.base_url = llm_cfg.get('ollama_url', "http://127.0.0.1:11434")
        self.screen_eye = ScreenEye()
        self._explicit_model = model_name
        self._check_model_availability()
        
    def _load_config(self) -> Dict[str, Any]:
        """Load configuration from YAML file."""
        import yaml
        from agent.core.data_paths import resolve_config_file
        config_path = resolve_config_file("agent/config/settings.yaml")
        try:
            with open(config_path, 'r', encoding='utf-8') as f:
                content = f.read()
                expanded_content = os.path.expandvars(content)
                return yaml.safe_load(expanded_content) or {}
        except Exception as e:
            self.logger.error(f"Failed to load user config: {e}")
            return {}

    def _check_model_availability(self):
        """Checks if the preferred model is available, falls back to standard llava if not."""
        try:
            response = requests.get(f"{self.base_url}/api/tags")
            if response.status_code == 200:
                models = [m['name'] for m in response.json().get('models', [])]
                
                # If exact model not found, try to find k2.5 or fallback
                if self.model_name not in models:
                    self.logger.warning(f"Preferred vision model {self.model_name} not found in Ollama.")
                    
                    # Try to find a suitble k2.5 model if requested
                    if "kimi" in self.model_name:
                         # Fallback to standard kimi if specific version missing? 
                         # Actually for now let's just warn and keep it, OR fall back to llava if strictly needed for vision
                         # But user requested Kimi. Let's assume Kimi is pulled.
                         pass
                    
                    # Fallback chain for standard vision models
                    if "llava:latest" in models:
                        self.logger.info("Falling back to llava:latest")
                        self.model_name = "llava:latest"
                    elif "llava" in models:
                        self.logger.info("Falling back to llava")
                        self.model_name = "llava"
                        
                    self.logger.info(f"Using vision model: {self.model_name}")
        except Exception as e:
            self.logger.error(f"Failed to check Ollama models: {e}")

    def analyze_chart(self, image_path: str) -> str:
        """Analyze a chart image file using any configured vision provider."""
        if not os.path.exists(image_path):
            return "Error: Image file not found."
            
        try:
            from agent.core.llm_provider import invoke_llm_chat
            from agent.core.llm_settings_store import get_runtime_llm_config

            with open(image_path, "rb") as f:
                image_data = base64.b64encode(f.read()).decode("utf-8")
                
            prompt = self._get_analysis_prompt()
            cnn_header = ""
            try:
                from agent.trading.chart_vision_model import chart_vision_classifier

                cnn_pred = chart_vision_classifier.predict_path(image_path)
                if cnn_pred:
                    cnn_header = (
                        f"Trained Chart CNN ({cnn_pred.get('backbone')}): "
                        f"Pattern={cnn_pred.get('pattern_label')} ({cnn_pred.get('pattern_confidence', 0):.0%}), "
                        f"Signal={cnn_pred.get('signal_label')} ({cnn_pred.get('signal_confidence', 0):.0%})\n"
                    )
            except Exception:
                pass
            try:
                from agent.trading.chart_yolo_detector import chart_yolo_detector

                yolo_pred = chart_yolo_detector.detect_path(image_path)
                if yolo_pred and yolo_pred.get("detections"):
                    top_dets = ", ".join(
                        f"{d['label']} ({d['confidence']:.0%}"
                        + (f" @ {d['price_mid']:.2f}" if "price_mid" in d else "")
                        + ")"
                        for d in yolo_pred["detections"][:5]
                    )
                    cnn_header += f"YOLO Pattern/S&R Boxes: {top_dets}\n"
            except Exception:
                pass
            if cnn_header:
                cnn_header = f"{cnn_header}\n"
                prompt = f"{cnn_header}{prompt}"
            cfg = get_runtime_llm_config(self.config)
            self.logger.info(f"Sending chart to vision provider for analysis...")
            res = invoke_llm_chat(
                cfg,
                user_input=prompt,
                images=[image_data],
                role="vision",
                model_override=self._explicit_model,
                temperature=0.1,
                max_tokens=1024,
                timeout=180,
            )
            result = res.get("text", "")
            formatted = self._format_output(result)
            if cnn_header and formatted:
                return f"{cnn_header.strip()}\n\n{formatted}"
            return formatted
                
        except Exception as e:
            self.logger.error(f"Chart analysis failed: {e}")
            return f"Analysis Failed: {str(e)}"

    def _get_analysis_prompt(self) -> str:
        """Returns a concise, prediction-focused prompt."""
        return """
TASK: Analyze this financial chart and answer the user's question: "Will it go UP or DOWN?"

INSTRUCTIONS:
1. Look for Trend (Higher Highs/Lows = UP, Lower Highs/Lows = DOWN).
2. Look for Support/Resistance levels.
3. BE DECISIVE. Do not give vague "it depends" answers unless impossible to tell.
4. Keep it short and readable.

OUTPUT FORMAT:

# 🔮 PREDICTION: [UP / DOWN / NEUTRAL]

## 💡 RATIONALE
- [Point 1: Trend structure]
- [Point 2: Key levels]
- [Point 3: Candles/Signal]

## ⚠️ KEY LEVEL TO WATCH
[Price Level]
"""

    def _format_output(self, raw_output: str) -> str:
        """Cleans and formats the LLM output if necessary."""
        # The prompt is strict, so we mostly return raw output unless it needs cleanup
        return raw_output.strip()
