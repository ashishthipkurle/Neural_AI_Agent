import os
import sys
import tempfile
import datetime
from PIL import ImageGrab


def get_system_screenshots_dir() -> str:
    """Resolve the user's native OS Screenshots directory cleanly for packaged & source installs."""
    candidates = []

    if sys.platform == "win32":
        try:
            import winreg
            key_path = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as key:
                # 1. Explicit Windows Screenshots Known Folder GUID
                try:
                    raw_ss, _ = winreg.QueryValueEx(key, "{B7BEDE81-DF94-4682-A7D8-57A52620B86F}")
                    if raw_ss:
                        candidates.append(os.path.expandvars(raw_ss))
                except FileNotFoundError:
                    pass

                # 2. Pictures folder (captures OneDrive redirection such as OneDrive\Pictures)
                try:
                    raw_pic, _ = winreg.QueryValueEx(key, "My Pictures")
                    if raw_pic:
                        candidates.append(os.path.join(os.path.expandvars(raw_pic), "Screenshots"))
                except FileNotFoundError:
                    pass
        except Exception:
            pass

        user_profile = os.environ.get("USERPROFILE") or os.path.expanduser("~")
        candidates.extend([
            os.path.join(user_profile, "OneDrive", "Pictures", "Screenshots"),
            os.path.join(user_profile, "Pictures", "Screenshots"),
        ])
    elif sys.platform == "darwin":
        candidates.append(os.path.join(os.path.expanduser("~"), "Desktop"))
        candidates.append(os.path.join(os.path.expanduser("~"), "Pictures", "Screenshots"))
    else:
        candidates.append(os.path.join(os.path.expanduser("~"), "Pictures", "Screenshots"))
        candidates.append(os.path.join(os.path.expanduser("~"), "Screenshots"))

    # Prefer an existing, writable Screenshots folder first
    for folder in candidates:
        expanded = os.path.abspath(os.path.expanduser(folder))
        if os.path.isdir(expanded):
            return expanded

    # Otherwise create the first writable candidate in priority order
    for folder in candidates:
        expanded = os.path.abspath(os.path.expanduser(folder))
        try:
            os.makedirs(expanded, exist_ok=True)
            return expanded
        except OSError:
            continue

    # Last-resort writable user-temp location (never inside app/repo install directory)
    fallback = os.path.join(tempfile.gettempdir(), "Screenshots")
    os.makedirs(fallback, exist_ok=True)
    return os.path.abspath(fallback)


class ScreenCapture:
    def __init__(self, output_dir: str = None):
        self.output_dir = output_dir or get_system_screenshots_dir()
        os.makedirs(self.output_dir, exist_ok=True)

    def capture(self) -> str:
        """Capture the screen and save to the system Screenshots folder."""
        timestamp = datetime.datetime.now().strftime("%Y-%m-%d %H%M%S")
        filename = f"Screenshot {timestamp}.png"
        filepath = os.path.join(self.output_dir, filename)

        try:
            screenshot = ImageGrab.grab()
            screenshot.save(filepath)
            return os.path.abspath(filepath)
        except Exception as grab_err:
            # Fallback to mss when BitBlt / ImageGrab fails (e.g. DPI or desktop context quirks)
            try:
                import mss
                import mss.tools
                with mss.mss() as sct:
                    monitor = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
                    sct_img = sct.grab(monitor)
                    mss.tools.to_png(sct_img.rgb, sct_img.size, output=filepath)
                return os.path.abspath(filepath)
            except Exception as mss_err:
                raise Exception(f"Failed to capture screen: {grab_err} (mss fallback: {mss_err})")
