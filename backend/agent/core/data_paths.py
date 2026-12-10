"""Writable runtime data, config, and model path resolvers for frozen and unpacked Sutra builds."""
import os
import sys
import tempfile
from pathlib import Path


def get_backend_root() -> Path:
    """Return the `backend/` root directory (parent of the `agent/` package)."""
    return Path(__file__).resolve().parent.parent.parent


def get_repo_root() -> Path:
    """Return the repository root directory (parent of `backend/`)."""
    return get_backend_root().parent


def get_runtime_data_root() -> Path:
    """Return the canonical runtime data folder (`backend/data/runtime` or `%LOCALAPPDATA%/Shilpi/data`)."""
    if getattr(sys, "frozen", False):
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            return Path(local_app) / "Shilpi" / "data"
        return Path(tempfile.gettempdir()) / "Shilpi" / "data"
    return get_backend_root() / "data" / "runtime"


def get_models_root() -> Path:
    """Return the canonical local models folder (`backend/models/`)."""
    return get_backend_root() / "models"


def resolve_config_file(config_path: str | Path = "agent/config/settings.yaml") -> Path:
    """Resolve an agent config path across backend root, repo root, or CWD."""
    raw = Path(config_path)
    if raw.is_absolute() or raw.exists():
        return raw
    backend_cand = get_backend_root() / raw
    if backend_cand.exists():
        return backend_cand
    repo_cand = get_repo_root() / raw
    if repo_cand.exists():
        return repo_cand
    return backend_cand


def resolve_model_path(rel_path: str | Path) -> Path:
    """Resolve a model path inside `backend/models/` with legacy repo/CWD fallbacks."""
    raw = Path(rel_path)
    if raw.is_absolute() or raw.exists():
        return raw
    candidates = [
        get_models_root() / raw,
        get_backend_root() / raw,
        get_repo_root() / raw,
    ]
    for cand in candidates:
        if cand.exists():
            return cand
    return candidates[0]


def resolve_writable_data_file(rel_path: str, unpacked_default: Path | str | None = None) -> str:
    """Return a writable runtime data path under `backend/data/runtime` (or %LOCALAPPDATA%/Shilpi/data when frozen)."""
    clean_rel = Path(str(rel_path).lstrip("/\\"))
    runtime_default = get_runtime_data_root() / clean_rel

    if not getattr(sys, "frozen", False):
        target = Path(unpacked_default) if unpacked_default is not None else runtime_default
        # Route legacy relative defaults cleanly into backend/data/runtime/
        if not target.is_absolute():
            target = runtime_default
        target.parent.mkdir(parents=True, exist_ok=True)
        return str(target)

    candidates = []
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        candidates.append(Path(local_app) / "Shilpi" / "data")
    candidates.append(Path(tempfile.gettempdir()) / "Shilpi" / "data")

    for base in candidates:
        try:
            target = base / clean_rel
            target.parent.mkdir(parents=True, exist_ok=True)
            return str(target)
        except OSError:
            continue
    return str(runtime_default)
