import os
import re
import asyncio
import difflib
import shutil
import subprocess
import threading
import logging
import json
from agent.security.permissions import PermissionManager
from agent.security.sandbox import SecureCommandRunner

class OSTools:
    def __init__(self):
        self.permissions = PermissionManager()
        self.command_runner = SecureCommandRunner()
        self.logger = logging.getLogger("OSTools")
        self.app_index = {}
        self._build_app_index()

    def _build_app_index(self):
        """
        Scans Start Menu shortcuts immediately and loads/refreshes Store apps
        in the background so initialization never stalls for seconds.
        """
        try:
            paths = [
                os.path.join(os.environ.get("ProgramData", "C:\\ProgramData"), r"Microsoft\Windows\Start Menu\Programs"),
                os.path.join(os.environ.get("APPDATA", "C:\\Users\\Default\\AppData"), r"Microsoft\Windows\Start Menu\Programs")
            ]

            for root_path in paths:
                if not os.path.exists(root_path):
                    continue
                for root, _dirs, files in os.walk(root_path):
                    for file in files:
                        if file.lower().endswith(".lnk"):
                            name = file[:-4].lower()
                            self.app_index[name] = os.path.join(root, file)

            self._load_cached_store_apps()
            threading.Thread(
                target=self._index_store_apps,
                daemon=True,
                name="StoreAppIndexer",
            ).start()

            self.logger.info(f"Indexed {len(self.app_index)} Start Menu applications.")
        except Exception as e:
            self.logger.error(f"Error indexing apps: {e}")

    def _store_cache_path(self) -> str:
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return os.path.join(base, "Shilpi", "store_apps_cache.json")

    def _load_cached_store_apps(self) -> None:
        try:
            cache_file = self._store_cache_path()
            if os.path.exists(cache_file):
                with open(cache_file, "r", encoding="utf-8") as f:
                    cached = json.load(f)
                if isinstance(cached, dict):
                    for k, v in cached.items():
                        if isinstance(k, str) and isinstance(v, str) and k not in self.app_index:
                            self.app_index[k] = v
        except Exception:
            pass

    def _index_store_apps(self):
        """
        Indexes UWP/Store apps using PowerShell Get-StartApps in the background.
        """
        try:
            cmd = ["powershell", "-NoProfile", "-Command", "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json"]
            out = subprocess.check_output(
                cmd,
                timeout=8,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
            ).decode('utf-8', errors='ignore')
            data = json.loads(out)

            if isinstance(data, dict):
                data = [data]

            store_map = {}
            for item in data:
                name = str(item.get("Name", "")).lower().strip()
                appid = str(item.get("AppID", "")).strip()
                if name and appid:
                    val = f"shell:AppsFolder\\{appid}"
                    store_map[name] = val
                    self.app_index[name] = val

            if store_map:
                try:
                    cache_file = self._store_cache_path()
                    os.makedirs(os.path.dirname(cache_file), exist_ok=True)
                    with open(cache_file, "w", encoding="utf-8") as f:
                        json.dump(store_map, f)
                except Exception:
                    pass
        except Exception as e:
            self.logger.debug(f"Background Store app indexing skipped: {e}")

    # --- INPUT AUTOMATION ---
    def move_mouse(self, x: int, y: int):
        import pyautogui
        pyautogui.moveTo(x, y, duration=0.5)
        return f"Moved mouse to {x}, {y}"

    def click_mouse(self):
        import pyautogui
        pyautogui.click()
        return "Clicked mouse."

    def type_text(self, text: str):
        import pyautogui
        if all(32 <= ord(c) < 127 for c in text) and "\n" not in text:
            pyautogui.write(text, interval=0.015)
        else:
            import pyperclip
            pyperclip.copy(text)
            pyautogui.hotkey("ctrl", "v")
        return f"Typed: {text}"

    def press_key(self, key: str):
        import pyautogui
        if "+" in key:
            parts = [p.strip().lower() for p in key.split("+") if p.strip()]
            pyautogui.hotkey(*parts)
            return f"Pressed {key}"
        if key in pyautogui.KEY_NAMES:
            pyautogui.press(key)
            return f"Pressed key {key}"
        return f"Invalid key: {key}"

    def read_file(self, path: str) -> str:
        """
        Safely reads a text file.
        """
        if not self.permissions.is_path_allowed(path):
            return f"Error: Access denied to {path}"

        try:
            with open(path, 'r', encoding='utf-8') as f:
                content = f.read(2048) # Limit read to 2KB for safety in this phase
                if len(content) == 2048:
                    content += "\n...[truncated]"
                return content
        except FileNotFoundError:
            return f"Error: File not found: {path}"
        except Exception as e:
            return f"Error reading file: {e}"

    def write_file(self, path: str, content: str) -> str:
        """
        Safely writes content to a file. Overwrites if exists.
        """
        if not self.permissions.is_path_allowed(path):
            return f"Error: Access denied to {path}"

        # Check for confirmation
        if not self.permissions.request_permission(f"Overwrite/Write file at {path}"):
             return "Action cancelled by user."

        try:
            with open(path, 'w', encoding='utf-8') as f:
                f.write(content)
            return f"Successfully wrote to {path}"
        except Exception as e:
            return f"Error writing file: {e}"

    def delete_path(self, path: str, recursive: bool = True) -> str:
        """
        Safely deletes a file or directory.
        - Files are deleted directly.
        - Directories require recursive=True to be removed.
        """
        if not self.permissions.is_path_allowed(path):
            return f"Error: Access denied to {path}"

        if not self.permissions.request_permission(f"Delete path at {path}"):
            return "Action cancelled by user."

        try:
            normalized = os.path.normpath(path)

            if not os.path.exists(normalized):
                return f"Error: Path not found: {path}"

            if os.path.isfile(normalized):
                os.remove(normalized)
                return f"Successfully deleted file: {path}"

            if os.path.isdir(normalized):
                if not recursive:
                    return f"Error: Directory deletion requires recursive=True: {path}"
                shutil.rmtree(normalized)
                return f"Successfully deleted directory: {path}"

            return f"Error: Unsupported path type: {path}"
        except Exception as e:
            return f"Error deleting path: {e}"

    @staticmethod
    def _is_doc_shortcut(path_val: str) -> bool:
        low = (path_val or "").lower()
        return low.startswith(("http://", "https://")) or low.endswith((".txt", ".chm", ".pdf", ".hlp", ".html", ".htm"))

    def _resolve_indexed_app(self, query: str) -> str:
        """Resolve an indexed app name using exact, word-boundary, substring, and typo-tolerant matching."""
        q = re.sub(r'^(?:the|my|a|an)\s+', '', (query or "").lower().strip())
        q = re.sub(r'\s+\b(?:app|application|program|software)\b$', '', q).strip() or q
        if not q or not self.app_index:
            return ""

        # 1. Exact match
        if q in self.app_index:
            return self.app_index[q]

        # Prioritize real executables/Store/Squirrel apps over docs/readme shortcuts
        ordered_items = sorted(
            self.app_index.items(),
            key=lambda kv: (self._is_doc_shortcut(kv[1]), len(kv[0])),
        )

        # 2. Word-boundary match (min length 2 avoids accidental 'a'/'to'/'in' hits)
        if len(q) >= 2:
            pat = re.compile(rf'\b{re.escape(q)}\b')
            for name, path in ordered_items:
                if pat.search(name):
                    return path

        # 3. Substring match (min length 3 avoids matching 'the' inside 'what is new in the latest version')
        if len(q) >= 3:
            for name, path in ordered_items:
                if q in name:
                    return path

        # 4. Typo-tolerant close match against real application entries (e.g. 'desklink' -> 'decklink')
        app_keys = [name for name, path in ordered_items if not self._is_doc_shortcut(path)]
        close = difflib.get_close_matches(q, app_keys, n=1, cutoff=0.78)
        if close:
            self.logger.info(f"Fuzzy close-match app: '{q}' -> '{close[0]}'")
            return self.app_index[close[0]]
        return ""

    @staticmethod
    def _resolve_windows_app_path(exe_name: str) -> str:
        """Resolve an executable via Windows App Paths registry or PATH."""
        base = os.path.basename(exe_name or "").strip()
        if not base:
            return ""
        found = shutil.which(base)
        if found:
            return found
        if os.name == "nt":
            try:
                import winreg
                candidates = [base] if base.lower().endswith(".exe") else [base, f"{base}.exe"]
                for sub_root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
                    for cand in candidates:
                        try:
                            with winreg.OpenKey(
                                sub_root,
                                rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{cand}",
                            ) as key:
                                val, _ = winreg.QueryValueEx(key, "")
                                val_clean = str(val or "").strip().strip('"')
                                if val_clean and os.path.exists(val_clean):
                                    return val_clean
                        except OSError:
                            continue
            except Exception:
                pass
        return ""

    def _spawn_detached(self, target: str, args_list=None):
        """Launch a Windows GUI app/shortcut/URI detached without blocking on stdout/stderr pipes."""
        raw = str(target or "").strip().strip('"')
        if not raw:
            return False, "Empty launch target"
        extra = [str(a) for a in (args_list or []) if str(a).strip()]
        low = raw.lower()
        flags = 0
        if os.name == "nt":
            flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)

        try:
            # 1. Windows Store AppsFolder UWP targets
            if low.startswith("shell:appsfolder"):
                subprocess.Popen(
                    ["explorer.exe", raw],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    close_fds=True,
                )
                return True, f"explorer {raw}"

            # 2. URI schemes (ms-settings:, ms-windows-store:, etc.)
            if os.name == "nt" and ":" in raw and len(raw.split(":", 1)[0]) >= 2 and not os.path.exists(raw):
                if not extra:
                    os.startfile(raw)
                else:
                    subprocess.Popen(
                        ["cmd", "/c", "start", "", raw, *extra],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=flags | getattr(subprocess, "CREATE_NO_WINDOW", 0),
                        close_fds=True,
                    )
                return True, f"uri {raw}"

            # 3. Direct executable/file path or .lnk shortcut on disk
            resolved = raw if os.path.exists(raw) else self._resolve_windows_app_path(raw)
            if resolved:
                if os.name == "nt" and resolved.lower().endswith((".lnk", ".msc", ".url")) and not extra:
                    os.startfile(resolved)
                else:
                    subprocess.Popen(
                        [resolved, *extra],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=flags,
                        close_fds=True,
                    )
                return True, resolved

            return False, f"Application target not found: {raw}"
        except Exception as e:
            return False, str(e)

    async def launch_app(self, app_name: str, extra_args: str = None) -> str:
        """
        Launches an application reliably and non-blockingly.
        1. Checks explicit path / hardcoded safe aliases / browser install folders.
        2. Checks Windows App Paths registry & Start Menu / Store index.
        3. Returns explicit Error string if target could not be launched.
        """
        raw_input = (app_name or "").strip().strip('"')
        cleaned_name = re.sub(r'^(?:the|my|a|an)\s+', '', raw_input.lower())
        cleaned_name = re.sub(
            r'\s+(?:(?:on|to|at|by|in)\s+(?:the\s+)?(?:left|right|top|bottom|side|half)(?:\s+(?:side|half|edge|corner))?|'
            r'side\s+by\s+side|next\s+to\s+(?:it|this|me)|beside\s+(?:it|this)|on\s+(?:a|one)\s+side)\b[!.]*$',
            '',
            cleaned_name,
        ).strip()
        cleaned_name = re.sub(r'\s+\b(?:app|application|program|software)\b$', '', cleaned_name).strip() or cleaned_name

        app_map = {
            "notepad": "notepad.exe",
            "calc": "calc.exe",
            "calculator": "calc.exe",
            "chrome": "chrome.exe",
            "google chrome": "chrome.exe",
            "edge": "msedge.exe",
            "microsoft edge": "msedge.exe",
            "browser": "msedge.exe",
            "brave": "brave.exe",
            "firefox": "firefox.exe",
            "cmd": "cmd.exe",
            "terminal": "wt.exe",
            "explorer": "explorer.exe",
            "store": "ms-windows-store:",
            "microsoft store": "ms-windows-store:",
            "settings": "ms-settings:",
            "code": "code",
            "vscode": "code",
            "paint": "mspaint.exe",
            "excel": "excel.exe",
            "word": "winword.exe"
        }

        target = ""
        if os.path.exists(raw_input) or raw_input.lower().startswith(("ms-", "shell:appsfolder")):
            target = raw_input
        elif cleaned_name in ["chrome", "google chrome"]:
            target = self._find_browser_path("chrome.exe") or self._resolve_windows_app_path("chrome.exe") or self._resolve_indexed_app("google chrome")
        elif cleaned_name in ["edge", "microsoft edge", "browser"]:
            target = self._find_browser_path("msedge.exe") or self._resolve_windows_app_path("msedge.exe") or self._resolve_indexed_app("microsoft edge")
        elif cleaned_name in ["brave", "brave browser"]:
            target = self._find_browser_path("brave.exe") or self._resolve_windows_app_path("brave.exe") or self._resolve_indexed_app("brave")
        elif cleaned_name in ["firefox", "mozilla firefox"]:
            target = self._find_browser_path("firefox.exe") or self._resolve_windows_app_path("firefox.exe") or self._resolve_indexed_app("firefox")
        else:
            mapped = app_map.get(cleaned_name)
            if mapped:
                if mapped.startswith(("ms-", "shell:appsfolder")) or os.path.exists(mapped):
                    target = mapped
                else:
                    target = self._resolve_windows_app_path(mapped) or mapped

        if not target:
            target = self._resolve_indexed_app(cleaned_name) or self._resolve_windows_app_path(cleaned_name)

        args_list = []
        if "chrome" in cleaned_name and extra_args and extra_args.startswith("profile:"):
            requested_name = extra_args.replace("profile:", "").strip()
            profile_dir = self._resolve_chrome_profile(requested_name)
            if profile_dir:
                args_list.append(f'--profile-directory={profile_dir}')
                self.logger.info(f"Resolved Chrome profile '{requested_name}' to '{profile_dir}'")
            else:
                return f"Error: Could not find Chrome profile named '{requested_name}'"
        else:
            if "chrome" in cleaned_name and (not extra_args or "--profile-directory" not in str(extra_args)):
                default_profile_dir = self._resolve_default_chrome_profile()
                if default_profile_dir:
                    args_list.append(f'--profile-directory={default_profile_dir}')
            if extra_args:
                args_list.append(str(extra_args))

        if not target:
            target = raw_input or cleaned_name

        browser_exe_map = {
            "brave": "brave.exe",
            "brave browser": "brave.exe",
            "chrome": "chrome.exe",
            "google chrome": "chrome.exe",
            "edge": "msedge.exe",
            "microsoft edge": "msedge.exe",
            "msedge": "msedge.exe",
            "firefox": "firefox.exe",
            "mozilla firefox": "firefox.exe",
        }
        want_exe = browser_exe_map.get(cleaned_name)
        if want_exe and not extra_args and "_spawn_detached" not in getattr(self, "__dict__", {}):
            try:
                from agent.computer_use.capture_worker import list_windows
                from agent.computer_use.input_controller import get_computer_use_input_controller

                existing = [
                    w for w in list_windows(include_minimized=True)
                    if (w.process_name or "").lower() == want_exe
                ]
                if existing:
                    ctrl = get_computer_use_input_controller()
                    ctrl.activate_window(hwnd=existing[0].hwnd, allow_in_assist=True)
                    await asyncio.sleep(0.14)
                    ctrl.hotkey(["ctrl", "t"], allow_in_assist=True)
                    await asyncio.sleep(0.12)
                    self.logger.info(f"Reused existing browser window '{existing[0].title}' ({want_exe}) + Ctrl+T")
                    return f"Focused existing {cleaned_name}".strip()
            except Exception:
                pass

        description = f"Launch application {target}"
        if not self.permissions.request_permission(description):
            return "Action cancelled by user."

        ok, detail = await asyncio.to_thread(self._spawn_detached, target, args_list)
        if not ok:
            fallback_indexed = self._resolve_indexed_app(cleaned_name)
            if fallback_indexed and fallback_indexed != target:
                ok, detail = await asyncio.to_thread(self._spawn_detached, fallback_indexed, args_list)
        if not ok:
            self.logger.error(f"Failed launching '{cleaned_name}': {detail}")
            return f"Error: Could not launch {cleaned_name}: {detail}"

        self.logger.info(f"Launched detached: {detail} {args_list}")
        await asyncio.sleep(0.25)
        return f"Launched {cleaned_name}".strip()

    def _resolve_chrome_profile(self, display_name: str) -> str:
        """
        Reads Chrome Local State to find the internal profile directory name 
        (e.g., "Profile 2") given a display name (e.g., "Ashish").
        """
        import json
        try:
            local_app_data = os.environ.get("LOCALAPPDATA")
            if not local_app_data: return None
            
            state_path = os.path.join(local_app_data, r"Google\Chrome\User Data\Local State")
            if not os.path.exists(state_path):
                self.logger.warning("Chrome Local State file not found.")
                return None

            with open(state_path, 'r', encoding='utf-8') as f:
                data = json.load(f)
            
            info_cache = data.get("profile", {}).get("info_cache", {})
            
            # Search for partial match case-insensitive
            for dir_name, info in info_cache.items():
                name = info.get("name", "").lower()
                if display_name.lower() in name:
                    return dir_name # Return internal name e.g. "Default" or "Profile 1"
            
            return None
        except Exception as e:
            self.logger.error(f"Error resolving Chrome profile: {e}")
            return None

    def _resolve_default_chrome_profile(self) -> str:
        """Return Chrome's last-used or Default profile directory so Chrome opens directly instead of stalling on the profile picker."""
        import json
        try:
            local_app_data = os.environ.get("LOCALAPPDATA")
            if not local_app_data:
                return None
            state_path = os.path.join(local_app_data, r"Google\Chrome\User Data\Local State")
            if not os.path.exists(state_path):
                return None
            with open(state_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            prof = data.get("profile", {}) if isinstance(data, dict) else {}
            info_cache = prof.get("info_cache", {}) if isinstance(prof, dict) else {}
            last_used = str(prof.get("last_used") or "").strip()
            if last_used and (not info_cache or last_used in info_cache):
                return last_used
            last_active = prof.get("last_active_profiles") or []
            if isinstance(last_active, list):
                for p in last_active:
                    ps = str(p or "").strip()
                    if ps and (not info_cache or ps in info_cache):
                        return ps
            if isinstance(info_cache, dict) and info_cache:
                if "Default" in info_cache:
                    return "Default"
                return str(next(iter(info_cache.keys())))
            return None
        except Exception:
            return None
            
    def _find_browser_path(self, exe_name: str) -> str:
        """Finds common browser executables across Program Files, Program Files (x86), and LocalAppData."""
        local_app = os.environ.get("LOCALAPPDATA", "")
        prog_x86 = os.environ.get("ProgramFiles(x86)", "C:\\Program Files (x86)")
        prog = os.environ.get("ProgramFiles", "C:\\Program Files")
        rel_dirs = (
            rf"Google\Chrome\Application\{exe_name}",
            rf"Microsoft\Edge\Application\{exe_name}",
            rf"BraveSoftware\Brave-Browser\Application\{exe_name}",
            rf"Mozilla Firefox\{exe_name}",
        )
        for root in (prog, prog_x86, local_app):
            if not root:
                continue
            for rel in rel_dirs:
                p = os.path.join(root, rel)
                if os.path.exists(p):
                    return p
        return ""
