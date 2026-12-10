"""Universal Claude-Code-style coding hook engine and multi-model workspace harness."""

from agent.coding.claude_hook import (
    ClaudeCodeHookEngine,
    HookRegistry,
    WorkspaceOverlay,
    compute_file_change,
)

__all__ = [
    "ClaudeCodeHookEngine",
    "HookRegistry",
    "WorkspaceOverlay",
    "compute_file_change",
]
