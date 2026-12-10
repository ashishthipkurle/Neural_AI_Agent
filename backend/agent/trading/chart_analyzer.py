import logging
from typing import List, Dict, Any

class ChartAnalyzer:
    """
    Chart analyzer for pattern recognition and support/resistance mapping.
    Acts as an overlay for quantitative signals.
    """
    
    def __init__(self) -> None:
        self.logger = logging.getLogger("ChartAnalyzer")
        
    def calculate_support_resistance(self, ohlcv_data: List[Dict[str, float]], num_levels: int = 3) -> Dict[str, List[float]]:
        """
        Calculates key support and resistance levels using local extrema.
        """
        if not ohlcv_data:
            return {"support": [], "resistance": []}
            
        # Simplified implementation: finding min/max over fixed windows
        highs = [candle.get("high", 0.0) for candle in ohlcv_data]
        lows = [candle.get("low", 0.0) for candle in ohlcv_data]
        
        if not highs or not lows:
            return {"support": [], "resistance": []}
            
        # Example naive implementation
        resistance_levels = sorted(highs, reverse=True)[:num_levels]
        support_levels = sorted(lows)[:num_levels]
        
        return {
            "support": support_levels,
            "resistance": resistance_levels
        }
        
    def detect_patterns(self, ohlcv_data: List[Dict[str, float]]) -> List[str]:
        """
        Detect standard candlestick patterns across the recent candle window.
        Returns a list of detected canonical pattern names.
        """
        if len(ohlcv_data) < 5:
            return []
        try:
            from agent.trading.candlestick_patterns import detect_all_patterns_in_series

            return detect_all_patterns_in_series(ohlcv_data)
        except Exception as exc:
            self.logger.warning(f"Candlestick pattern detection failed: {exc}")
            return []
