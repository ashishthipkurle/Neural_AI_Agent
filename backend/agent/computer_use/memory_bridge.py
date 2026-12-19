"""
Computer Use Memory Integration Bridge (Phase 14 / Spec Part O §31 & Part N §30).

Connects Indra's desktop subsystem cleanly into the existing memory architecture:
- ShortTermWorkingMemory (STM): active objective, current application, recent UI
  transitions, pending/completed plan steps, current interaction mode.
- VersionedLTM (via MemoryGate): verified reusable desktop workflows and user
  preferences ONLY (redacts PII/secrets and never saves raw screen captures).
- KnowledgeGraph (via MemoryGate): Applications, UI elements, Tools, and
  verified workflow relationships so planning recalls proven controls/steps.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from agent.computer_use.safety_policy import redact_sensitive_text
from agent.memory.knowledge_graph import KnowledgeGraph
from agent.memory.ltm import VersionedLTM
from agent.memory.memory_gate import MemoryGate
from agent.memory.stm import ShortTermWorkingMemory

logger = logging.getLogger("computer_use.memory")


def _slug(value: str) -> str:
    clean = re.sub(r"[^a-z0-9]+", "_", (value or "").lower()).strip("_")
    return clean[:48] or "unknown"


class ComputerUseMemoryBridge:
    """Bridges live desktop execution with existing STM, VersionedLTM, KnowledgeGraph, and MemoryGate."""

    def __init__(
        self,
        *,
        stm: Optional[ShortTermWorkingMemory] = None,
        ltm: Optional[VersionedLTM] = None,
        kg: Optional[KnowledgeGraph] = None,
        gate: Optional[MemoryGate] = None,
    ) -> None:
        self.stm = stm or ShortTermWorkingMemory()
        self.ltm = ltm or VersionedLTM()
        self.kg = kg or KnowledgeGraph()
        self.gate = gate or MemoryGate(self.stm, self.ltm, self.kg)

    # ── STM Live Session State ──

    def record_session_context(
        self,
        *,
        objective: str,
        mode: str,
        active_app: str = "",
        window_title: str = "",
        completed_steps: Optional[List[Dict[str, Any]]] = None,
        pending_steps: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        """Update short-term working memory with current task & window state (no screenshots stored)."""
        self.stm.set_task_state("objective", redact_sensitive_text(objective)[:240])
        self.stm.set_task_state("control_mode", mode)
        if active_app or window_title:
            self.stm.set_task_state("active_app", active_app or window_title[:80])
            self.stm.set_task_state("active_window_title", redact_sensitive_text(window_title)[:120])
        if completed_steps is not None:
            self.stm.set_task_state("completed_steps", completed_steps[-20:])
        if pending_steps is not None:
            self.stm.set_task_state("pending_steps", pending_steps[-20:])
            self.stm.set_active_subgoals([str(s.get("title") or s.get("action") or "") for s in pending_steps[:8]])

    def add_observation_summary(self, summary: str) -> None:
        safe = redact_sensitive_text(summary)[:220]
        if safe:
            self.stm.add_observation(safe, category="computer_use")

    def clear_session_stm(self) -> None:
        """Scrub ephemeral visual/session state when session stops."""
        self.stm.clear()

    # ── LTM & Knowledge Graph Verified Workflow Persistence ──

    def record_verified_workflow(
        self,
        *,
        objective: str,
        process_name: str,
        window_title: str,
        executed_steps: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """
        Persist a verified reusable workflow pattern into KnowledgeGraph + VersionedLTM
        without saving sensitive typed payloads or screenshots.
        """
        app_name = (process_name or window_title or "").strip()
        if not app_name or not executed_steps:
            return {"saved_ltm": False, "saved_kg": False}

        app_id = f"app:{_slug(app_name)}"
        self.gate.write_kg(
            app_id,
            "application",
            app_name,
            {"last_window_title": redact_sensitive_text(window_title)[:80]},
            source="computer_use_verifier",
        )

        # Abstract steps into reusable templates (action + target role/label, scrubbing raw free-text)
        workflow_template: List[Dict[str, str]] = []
        for st in executed_steps:
            act = str(st.get("action_type") or "")
            tgt = st.get("target_label") or st.get("query") or ""
            workflow_template.append({"action": act, "target": redact_sensitive_text(str(tgt))[:60]})
            if tgt:
                el_id = f"ui:{_slug(app_name)}:{_slug(str(tgt))}"
                self.gate.write_kg(
                    el_id,
                    "ui_element",
                    redact_sensitive_text(str(tgt))[:60],
                    {"app": app_name, "action": act},
                    source="computer_use_verifier",
                )
                self.gate.add_relation(app_id, el_id, "HAS_UI_ELEMENT", {"source": "computer_use_verifier"})

        wf_id = f"workflow:{_slug(objective[:40])}"
        self.gate.write_kg(
            wf_id,
            "workflow",
            redact_sensitive_text(objective)[:80],
            {"steps": workflow_template, "verified_at": datetime.now(timezone.utc).isoformat()},
            source="computer_use_verifier",
        )
        self.gate.add_relation(wf_id, app_id, "USES_APPLICATION", {"source": "computer_use_verifier"})

        ltm_key = f"desktop_workflow.{_slug(app_name)}.{_slug(objective[:32])}"
        ltm_payload = json.dumps(
            {
                "app": app_name,
                "objective_pattern": redact_sensitive_text(objective)[:100],
                "steps": workflow_template,
            },
            separators=(",", ":"),
        )
        ltm_res = self.gate.write_ltm(
            ltm_key,
            ltm_payload,
            category="desktop_workflow",
            source="computer_use_verifier",
        )
        return {"saved_ltm": bool(ltm_res.get("success", False)), "saved_kg": True, "ltm_key": ltm_key}

    def recall_app_workflows(self, app_or_goal: str) -> List[Dict[str, Any]]:
        """Retrieve known UI elements or verified workflows from KnowledgeGraph."""
        q = (app_or_goal or "").strip()
        if not q:
            return []
        matches = self.kg.find_entities(name_contains=q)
        if not matches:
            for tok in q.lower().split():
                if len(tok) >= 4:
                    matches.extend(self.kg.find_entities(name_contains=tok))
        seen = set()
        unique: List[Dict[str, Any]] = []
        for m in matches:
            eid = m.get("id")
            if eid and eid not in seen:
                seen.add(eid)
                unique.append(m)
        return unique[:10]

    def get_snapshot(self) -> Dict[str, Any]:
        return {
            "stm": self.stm.get_full_task_state(),
            "stm_observations": self.stm.get_observations("computer_use")[-10:],
            "kg_stats": self.kg.stats(),
            "known_apps": [
                {"id": e.get("id"), "name": e.get("name")}
                for e in self.kg.find_entities(entity_type="application")[-10:]
            ],
            "known_workflows": [
                {"id": e.get("id"), "name": e.get("name"), "attributes": e.get("attributes", {})}
                for e in self.kg.find_entities(entity_type="workflow")[-10:]
            ],
        }
