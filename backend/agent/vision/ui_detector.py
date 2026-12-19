
import logging
import time
from typing import List, Dict, Optional, Any
from PIL import Image

# Try importing dependencies safely (keeps config inside runtime data root)
try:
    import os as _os
    from agent.core.data_paths import get_runtime_data_root

    _yolo_cfg = get_runtime_data_root() / "ultralytics"
    _yolo_cfg.mkdir(parents=True, exist_ok=True)
    _os.environ.setdefault("YOLO_CONFIG_DIR", str(_yolo_cfg))
    from ultralytics import YOLO
except Exception:
    YOLO = None

try:
    import easyocr
except Exception:
    easyocr = None

try:
    import pytesseract
except ImportError:
    pytesseract = None

class UIElementDetector:
    """
    Module 5: UI Element Detection
    Locate interactive elements via YOLO/OCR.
    """

    def __init__(self, use_ocr: bool = True):
        self.logger = logging.getLogger(__name__)
        self.use_ocr = use_ocr
        self.ocr_reader = None
        self.yolo_model = None
        
        # Initialize OCR
        if self.use_ocr:
            if easyocr:
                try:
                    self.logger.info("Initializing EasyOCR...")
                    # self.ocr_reader = easyocr.Reader(['en'], gpu=False) # GPU optional
                    # Lazy load to avoid startup delay in this step, or just init
                    pass 
                except Exception as e:
                    self.logger.error(f"Failed to init EasyOCR: {e}")
            elif pytesseract:
                self.logger.info("Using Pytesseract")
            else:
                self.logger.warning("No OCR library found (easyocr/pytesseract missing)")

        # Initialize YOLO
        if YOLO:
            try:
                # Placeholder for model path. 
                # In real scenario, would load a specific .pt file for UI detection
                # self.yolo_model = YOLO("yolov8n.pt") 
                pass
            except Exception as e:
                self.logger.error(f"Failed to init YOLO: {e}")
        else:
            self.logger.warning("Ultralytics YOLO not found")

    def detect_interactive_elements(self, screenshot: Image.Image) -> List[Dict[str, Any]]:
        """Return: [{type, bbox, text, confidence}] for buttons, fields, etc."""
        import cv2
        import numpy as np
        from agent.computer_use.perception_worker import HybridPerceptionEngine

        if screenshot is None:
            return []

        rgb = np.array(screenshot.convert("RGB"))
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        engine = getattr(self, "_perception_engine", None)
        if engine is None:
            engine = HybridPerceptionEngine()
            self._perception_engine = engine

        cv_targets, _ = engine.extract_cv_ui_boxes(bgr, max_items=45)
        targets = list(cv_targets)
        if self.use_ocr:
            ocr_targets, _, _ = engine.extract_ocr_targets(bgr, max_items=80)
            targets.extend(ocr_targets)

        elements: List[Dict[str, Any]] = []
        for t in targets:
            x1, y1, x2, y2 = t.bounds
            elements.append(
                {
                    "type": t.element_type,
                    "bbox": [x1, y1, max(1, x2 - x1), max(1, y2 - y1)],
                    "center": list(t.center),
                    "text": t.label,
                    "confidence": round(t.confidence, 3),
                    "method": t.detection_method,
                }
            )
        return elements

    def find_element_by_text(self, screenshot: Image.Image, text: str) -> Optional[Dict[str, Any]]:
        """OCR screenshot text and resolve the closest matching element bbox."""
        if not self.use_ocr or screenshot is None or not (text or "").strip():
            return None

        import cv2
        import numpy as np
        from agent.computer_use.grounding_engine import VisualGroundingEngine
        from agent.computer_use.perception_worker import HybridPerceptionEngine, PerceivedScreenState

        rgb = np.array(screenshot.convert("RGB"))
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        engine = getattr(self, "_perception_engine", None) or HybridPerceptionEngine()
        self._perception_engine = engine
        ocr_targets, ocr_text, _ = engine.extract_ocr_targets(bgr, max_items=100)
        if not ocr_targets:
            return None

        fh, fw = bgr.shape[:2]
        state = PerceivedScreenState(
            frame_id=0,
            timestamp_monotonic=time.monotonic(),
            timestamp_utc="",
            origin_x=0,
            origin_y=0,
            width=fw,
            height=fh,
            active_window=None,
            cursor_pos=(0, 0),
            targets=ocr_targets,
            ocr_text=ocr_text,
        )
        hits = VisualGroundingEngine().resolve_targets(text, state, limit=1)
        if not hits:
            return None
        t = hits[0]
        x1, y1, x2, y2 = t.bounds
        return {
            "type": t.element_type,
            "bbox": [x1, y1, max(1, x2 - x1), max(1, y2 - y1)],
            "center": list(t.center),
            "text": t.label,
            "confidence": round(t.confidence, 3),
        }

    def find_element_by_description(self, screenshot: Image.Image, description: str) -> Optional[Dict[str, Any]]:
        """Locate visual UI target by spatial/color/text description."""
        if screenshot is None or not (description or "").strip():
            return None

        import cv2
        import numpy as np
        from agent.computer_use.grounding_engine import VisualGroundingEngine
        from agent.computer_use.perception_worker import HybridPerceptionEngine, PerceivedScreenState

        rgb = np.array(screenshot.convert("RGB"))
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        engine = getattr(self, "_perception_engine", None) or HybridPerceptionEngine()
        self._perception_engine = engine

        targets, _ = engine.extract_cv_ui_boxes(bgr, max_items=45)
        ocr_text = ""
        if self.use_ocr:
            ocr_targets, ocr_text, _ = engine.extract_ocr_targets(bgr, max_items=80)
            targets.extend(ocr_targets)

        fh, fw = bgr.shape[:2]
        state = PerceivedScreenState(
            frame_id=0,
            timestamp_monotonic=time.monotonic(),
            timestamp_utc="",
            origin_x=0,
            origin_y=0,
            width=fw,
            height=fh,
            active_window=None,
            cursor_pos=(0, 0),
            targets=targets,
            ocr_text=ocr_text,
        )
        hits = VisualGroundingEngine().resolve_targets(description, state, limit=1)
        if not hits:
            return None
        t = hits[0]
        x1, y1, x2, y2 = t.bounds
        return {
            "type": t.element_type,
            "bbox": [x1, y1, max(1, x2 - x1), max(1, y2 - y1)],
            "center": list(t.center),
            "text": t.label,
            "confidence": round(t.confidence, 3),
        }

    def wait_for_element(
        self,
        description: str,
        timeout: float = 30.0,
        vision_monitor: Any = None,
    ) -> Optional[Dict[str, Any]]:
        """Poll monitor frames every 350ms until the described element appears or timeout."""
        start = time.time()
        while time.time() - start < timeout:
            screenshot = None
            if vision_monitor is not None and hasattr(vision_monitor, "get_current_view"):
                view = vision_monitor.get_current_view() or {}
                screenshot = view.get("screenshot")
            elif vision_monitor is not None and hasattr(vision_monitor, "get_latest_frame"):
                frame = vision_monitor.get_latest_frame()
                if frame is not None and frame.image_bgr is not None:
                    import cv2

                    screenshot = Image.fromarray(cv2.cvtColor(frame.image_bgr, cv2.COLOR_BGR2RGB))

            if screenshot is not None:
                found = self.find_element_by_description(screenshot, description)
                if found:
                    return found
            time.sleep(0.35)
        return None
