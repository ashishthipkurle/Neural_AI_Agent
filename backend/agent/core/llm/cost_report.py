"""
CLI entrypoint for the Shilpi Prompt Caching Cost & Miss-Diagnosis Report (Phase 6).

Usage:
  python -m agent.core.llm.cost_report
  python -m agent.core.llm.cost_report --daemon http://127.0.0.1:8000 --json
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any, Dict, Optional

from .cache_observability import build_cost_report, format_cost_report_markdown


def run_cost_report_cli(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Print Shilpi prompt caching cost & miss-diagnosis report")
    parser.add_argument("--daemon", default="", help="Optional running FastAPI daemon URL (e.g. http://127.0.0.1:8000)")
    parser.add_argument("--session", default=None, help="Filter report to one session_id")
    parser.add_argument("--task", default=None, help="Filter report to one task_id")
    parser.add_argument("--limit", type=int, default=20, help="Max recent miss diagnoses to include")
    parser.add_argument("--metrics-dir", default=None, help="Directory containing PHASE5_METRICS.json / BASELINE.json")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Print JSON instead of Markdown")
    args = parser.parse_args(argv)

    report: Optional[Dict[str, Any]] = None
    markdown: Optional[str] = None
    if args.daemon:
        try:
            import requests

            params: Dict[str, Any] = {"limit": args.limit}
            if args.session:
                params["session_id"] = args.session
            if args.task:
                params["task_id"] = args.task
            resp = requests.get(f"{args.daemon.rstrip('/')}/api/llm/cache-report", params=params, timeout=5)
            if resp.status_code == 200:
                payload = resp.json()
                report = payload.get("report")
                markdown = payload.get("markdown")
        except Exception:
            report = None

    if report is None:
        report = build_cost_report(
            session_id=args.session,
            task_id=args.task,
            limit=args.limit,
            metrics_dir=args.metrics_dir,
        )
        markdown = format_cost_report_markdown(report)

    if args.as_json:
        print(json.dumps(report, indent=2))
    else:
        print(markdown or format_cost_report_markdown(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(run_cost_report_cli(sys.argv[1:]))
