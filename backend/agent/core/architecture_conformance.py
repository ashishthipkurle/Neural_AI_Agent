from typing import Any, Dict

from agent.core.conformance_checker import ConformanceChecker
from agent.core.data_paths import get_repo_root


def build_conformance_report(config_path: str = "agent/config/settings.yaml") -> Dict[str, Any]:
    checker = ConformanceChecker(str(get_repo_root()))
    return checker.report()
