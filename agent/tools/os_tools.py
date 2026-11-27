import os
import re
import asyncio
import difflib
import shutil
import subprocess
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
        Scans common Start Menu locations to build a map of App Name -> Shortcut Path.
        """
        try:
            paths = [
                os.path.join(os.environ.get("ProgramData", "C:\\ProgramData"), r"Microsoft\Windows\Start Menu\Programs"),
                os.path.join(os.environ.get("APPDATA", "C:\\Users\\Default\\AppData"), r"Microsoft\Windows\Start Menu\Programs")
            ]

            for root_path in paths:
                if not os.path.exists(root_path): continue
                
                for root, dirs, files in os.walk(root_path):
                    for file in files:
                        if file.lower().endswith(".lnk"):
                            # Normalize name: "Google Chrome.lnk" -> "google chrome"
                            name = file[:-4].lower()
                            full_path = os.path.join(root, file)
                            self.app_index[name] = full_path
            
            # Index Store Apps
            self._index_store_apps()
            
            self.logger.info(f"Indexed {len(self.app_index)} applications from Start Menu & Store.")
        except Exception as e:
            self.logger.error(f"Error indexing apps: {e}")

    def _index_store_apps(self):
        """
        Indexes UWP/Store apps using PowerShell Get-StartApps.
        """
        try:
            cmd = ["powershell", "-NoProfile", "-Command", "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json"]
            out = subprocess.check_output(cmd, timeout=4, creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0).decode('utf-8', errors='ignore')
            data = json.loads(out)
            
            if isinstance(data, dict):
                data = [data]
                
            for item in data:
                name = item.get("Name", "").lower()
                appid = item.get("AppID", "")
                if name and appid:
                    self.app_index[name] = f"shell:AppsFolder\\{appid}"
        except Exception as e:
            self.logger.warning(f"Could not index Store apps: {e}")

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

    async def launch_app(self, app_name: str, extra_args: str = None) -> str:
        """
        Launches an application. 
        1. Checks hardcoded safe aliases.
        2. Checks dynamically indexed Start Menu shortcuts & Store Apps.
        3. Falls back to raw system shell launch.
        """
        cleaned_name = re.sub(r'^(?:the|my|a|an)\s+', '', (app_name or "").lower().strip())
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

        if cleaned_name in ["chrome", "google chrome"]:
            target = self._find_browser_path("chrome.exe") or "chrome.exe"
        elif cleaned_name in ["edge", "microsoft edge", "browser"]:
            target = self._find_browser_path("msedge.exe") or "msedge.exe"
        else:
            target = app_map.get(cleaned_name)

        if not target:
            target = self._resolve_indexed_app(cleaned_name)
        
        cmd_args = ""
        # Handle Chrome Profile Logic
        if "chrome" in cleaned_name and extra_args and extra_args.startswith("profile:"):
            # Resolving profile name to directory
            requested_name = extra_args.replace("profile:", "").strip()
            profile_dir = self._resolve_chrome_profile(requested_name)
            if profile_dir:
                cmd_args = f' --profile-directory="{profile_dir}"'
                self.logger.info(f"Resolved Chrome profile '{requested_name}' to '{profile_dir}'")
            else:
                return f"Error: Could not find Chrome profile named '{requested_name}'"
        elif extra_args:
             # Generic Argument Support (e.g. file paths)
             cmd_args = f' "{extra_args}"'

        if not target:
            description = f"Launch UNKNOWN application '{cleaned_name}' (System Shell)"
            target = cleaned_name
        else:
            description = f"Launch application {target}"

        if not self.permissions.request_permission(description):
            return "Action cancelled by user."

        try:
            if str(target).lower().startswith("shell:appsfolder"):
                cmd = f'explorer {target}'
            elif cmd_args:
                if target.lower().endswith(".exe"):
                    raw_arg = cmd_args.strip()
                    if raw_arg.startswith('"') and raw_arg.endswith('"'):
                        raw_arg = raw_arg[1:-1]
                    self.logger.info(f"Direct Popen: '{target}' '{raw_arg}'")
                    await self.command_runner.run(f"{target} {raw_arg}")
                    return f"Launched {cleaned_name} directly"
                cmd = f'start "" "{target}"{cmd_args}'
            else:
                cmd = f'start "" "{target}"'

            self.logger.info(f"Executing: {cmd}")
            await self.command_runner.run(cmd)
            await asyncio.sleep(0.8)
            return f"Launched {cleaned_name} {cmd_args}".strip()
        except Exception as e:
            return f"Error launching app: {e}"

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
            
    def _find_browser_path(self, exe_name: str) -> str:
        """Finds common browser executables."""
        paths = [
            os.path.join(os.environ.get("ProgramFiles(x86)", "C:\\Program Files (x86)"), f"Microsoft\\Edge\\Application\\{exe_name}"),
            os.path.join(os.environ.get("ProgramFiles", "C:\\Program Files"), f"Microsoft\\Edge\\Application\\{exe_name}"),
            os.path.join(os.environ.get("ProgramFiles(x86)", "C:\\Program Files (x86)"), f"Google\\Chrome\\Application\\{exe_name}"),
            os.path.join(os.environ.get("ProgramFiles", "C:\\Program Files"), f"Google\\Chrome\\Application\\{exe_name}"),
        ]
        for p in paths:
             if os.path.exists(p): return p
        return None
