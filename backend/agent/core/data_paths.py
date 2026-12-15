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


def _is_writable_dir(dir_path: Path) -> bool:
    """Return True if `dir_path` can be created and written to on disk."""
    try:
        dir_path.mkdir(parents=True, exist_ok=True)
        probe = dir_path / f".write_probe_{os.getpid()}"
        with open(probe, "w", encoding="utf-8") as fh:
            fh.write("")
        probe.unlink(missing_ok=True)
        return True
    except OSError:
        return False


def get_runtime_data_root() -> Path:
    """Return the canonical runtime data folder (`backend/data/runtime` or `%LOCALAPPDATA%/Shilpi/data`)."""
    if getattr(sys, "frozen", False):
        candidates = []
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            candidates.append(Path(local_app) / "Shilpi" / "data")
        candidates.append(Path(tempfile.gettempdir()) / "Shilpi" / "data")
        for cand in candidates:
            if _is_writable_dir(cand):
                return cand
        return candidates[-1]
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
        target = base / clean_rel
        if _is_writable_dir(target.parent):
            return str(target)
    return str(runtime_default)
