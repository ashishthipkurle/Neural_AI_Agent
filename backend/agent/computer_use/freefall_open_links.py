"""URL validation & bare-domain resolution for Freefall `open` commands.

Ported from Freefall `open_links.py` + `tlds.py` without making any DNS/network calls.
"""

from __future__ import annotations

import re
from typing import Optional
from urllib.parse import unquote, urlsplit

SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")
_DOMAIN_RE = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", re.IGNORECASE | re.ASCII)

REFUSED_SCHEME_MSG = "open_scheme_refused: use an HTTP or HTTPS link or a mailto draft"
INVALID_URL_MSG = "open_invalid_url: check the address and encode spaces as %20"

_LOCAL_SUFFIXES = (
    ".exe", ".lnk", ".msc", ".bat", ".cmd", ".ps1", ".msi", ".app",
    ".txt", ".md", ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".csv",
    ".json", ".yaml", ".yml", ".py", ".ts", ".tsx", ".js", ".html", ".css",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".mp4", ".mp3", ".wav", ".zip",
)

# Common IANA generic & country TLDs so bare hosts like supabase.com resolve to https://
COMMON_TLDS = frozenset({
    "com", "org", "net", "edu", "gov", "mil", "int", "io", "ai", "dev", "app", "co",
    "me", "tv", "fm", "ly", "gg", "so", "to", "cc", "xyz", "tech", "cloud", "info",
    "biz", "name", "pro", "online", "site", "store", "shop", "news", "blog", "live",
    "studio", "design", "systems", "software", "solutions", "agency", "tools", "wiki",
    "uk", "in", "us", "ca", "au", "de", "fr", "jp", "kr", "sg", "nl", "es", "it",
    "br", "mx", "ch", "se", "no", "dk", "fi", "be", "at", "pl", "ie", "nz", "il",
})


def instant_link(name: str) -> Optional[str]:
    """Recognize explicit URL schemes or bare hosts with a real TLD without catching local filenames."""
    raw = str(name or "").strip()
    if not raw:
        return None
    if SCHEME_RE.match(raw):
        return raw
    host = re.split(r"[/#?]", raw, maxsplit=1)[0]
    domain, _, port = host.partition(":")
    low = domain.lower()
    if low.startswith(("com.", "org.", "net.", "io.")) and low.count(".") >= 2:
        return None
    if low.endswith(_LOCAL_SUFFIXES):
        return None
    tld = low.rpartition(".")[2]
    if tld in COMMON_TLDS and _DOMAIN_RE.fullmatch(domain) and (not port or port.isdecimal()):
        return "https://" + raw
    return None


def link_error(name: str) -> Optional[str]:
    """Validate explicit `http`, `https`, or safe `mailto` drafts; plain app names pass through."""
    raw = str(name or "").strip()
    if not raw or not SCHEME_RE.match(raw):
        return None
    scheme = raw.partition(":")[0].lower()
    # Allow Windows drive-letter paths (C:\...) and built-in ms-settings: URIs
    if len(scheme) == 1 or scheme == "ms-settings":
        return None
    if scheme not in {"http", "https", "mailto"}:
        return REFUSED_SCHEME_MSG
    if re.search(r'[\s\\"<>]|%(?![0-9a-fA-F]{2})', raw) or not unquote(raw).isprintable():
        return INVALID_URL_MSG
    try:
        url = urlsplit(raw)
        if url.scheme == "mailto":
            if raw[7:].startswith("//") or "#" in raw or not re.fullmatch(r"[^@/:,;?&%]+@[\w.-]+", url.path):
                return INVALID_URL_MSG
            if url.query and any(
                field.partition("=")[0].lower() not in {"subject", "body"} or "=" not in field
                for field in url.query.split("&")
            ):
                return INVALID_URL_MSG
        elif not url.hostname or "@" in url.netloc or "%" in url.netloc or url.port == 0 or url.netloc.endswith(":"):
            return INVALID_URL_MSG
    except ValueError:
        return INVALID_URL_MSG
    return None
