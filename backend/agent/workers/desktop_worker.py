from __future__ import annotations

from typing import Any, Dict

from agent.core.models import PlanStep, WorkerExecutionResult, WorkerType
from agent.core.worker_base import WorkerBase


class DesktopWorker(WorkerBase):
    """Real ExecutionPipeline worker backed by ComputerUseCoordinator (UIA/OCR/Grounding + Verified Input)."""

    def __init__(self) -> None:
        super().__init__(WorkerType.DESKTOP)

    async def execute(self, mission_id: str, step: PlanStep, context: Dict[str, Any]) -> WorkerExecutionResult:
        import asyncio
        from agent.computer_use.manager import get_computer_use_coordinator

        coord = get_computer_use_coordinator()
        act = (step.action or "").strip().lower()
        params = dict(step.params or {})
        approved = bool(params.pop("approved", False) or context.get("approved", False))

        if act in ("run_desktop", "check_desktop", "observe_desktop"):
            state_summary = await asyncio.to_thread(coord.perceive_now, True, False, True, False)
            active_win = (state_summary.get("active_window") or {}).get("title", "")
            return WorkerExecutionResult(
                mission_id=mission_id,
                step_id=step.step_id,
                worker_type=self.worker_type,
                success=True,
                output={
                    "app": params.get("app") or active_win,
                    "action": step.action,
                    "status": "desktop_ready",
                    "observed_window": active_win,
                    "detected_elements": state_summary.get("total_targets", 0),
                },
                verification_passed=True,
            )

        record = await asyncio.to_thread(coord.execute_action, act, params, approved=approved)
        ok = record.get("state") == "COMPLETED"
        return WorkerExecutionResult(
            mission_id=mission_id,
            step_id=step.step_id,
            worker_type=self.worker_type,
            success=ok,
            output={
                "app": params.get("app") or record.get("observed_window"),
                "action": step.action,
                "status": record.get("state", "FAILED").lower(),
                "result": record.get("result"),
                "verification": record.get("verification"),
                "observed_window": record.get("observed_window"),
            },
            verification_passed=bool(ok and (record.get("verification") or {}).get("verified", True)),
            error=record.get("error"),
        )
