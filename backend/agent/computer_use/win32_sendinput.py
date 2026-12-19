"""Native Windows SendInput actuator stamped with OUR_TAG (`0x05C7D1FE`).

Ported from Freefall `_win32.py` + `act/windows.py` + `act/interrupt_win.py`:
- Uses virtual-screen `0..65535` normalized coordinates (`SM_XVIRTUALSCREEN..SM_CYVIRTUALSCREEN`).
- Stamps every mouse & keyboard INPUT structure with `OUR_TAG = 0x05C7D1FE` in `dwExtraInfo`
  so low-level hooks distinguish synthetic Indra input from physical user input immediately.
- Sends UTF-16 `KEYEVENTF_UNICODE` characters individually (`TYPE_GAP_S = 0.015`) plus `VK_RETURN`
  / `VK_TAB` virtual-keys so Windows 11 Notepad, Chrome, Explorer, and UWP apps never drop characters.
"""

from __future__ import annotations

import ctypes
import os
import time
from ctypes import wintypes
from typing import Iterable, List, Optional, Tuple

OUR_TAG = 0x05C7D1FE
TYPE_GAP_S = 0.015

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

WHEEL_DELTA = 120

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

ULONG_PTR = ctypes.c_size_t


def normalize_absolute(x: float, y: float, left: int, top: int, width: int, height: int) -> Tuple[int, int]:
    """Convert virtual-screen pixels into SendInput ABSOLUTE `0..65535` coordinates."""

    def _axis(value: float, origin: int, span: int) -> int:
        if span <= 1:
            return 0
        scaled = round((value - origin) * 65535 / (span - 1))
        return max(0, min(65535, int(scaled)))

    return _axis(x, left, width), _axis(y, top, height)


VK_NAMES: dict[str, int] = {}
for _ch in "abcdefghijklmnopqrstuvwxyz":
    VK_NAMES[_ch] = ord(_ch.upper())
for _ch in "0123456789":
    VK_NAMES[_ch] = ord(_ch)
VK_NAMES.update({
    "=": 0xBB,
    "equal": 0xBB,
    "+": 0xBB,
    "-": 0xBD,
    "minus": 0xBD,
    "[": 0xDB,
    "]": 0xDD,
    "'": 0xDE,
    ";": 0xBA,
    "\\": 0xDC,
    ",": 0xBC,
    "/": 0xBF,
    ".": 0xBE,
    "`": 0xC0,
    "enter": 0x0D,
    "return": 0x0D,
    "tab": 0x09,
    "space": 0x20,
    "backspace": 0x08,
    "esc": 0x1B,
    "escape": 0x1B,
    "del": 0x2E,
    "delete": 0x2E,
    "insert": 0x2D,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
    "left": 0x25,
    "up": 0x26,
    "right": 0x27,
    "down": 0x28,
    "capslock": 0x14,
    "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73,
    "f5": 0x74, "f6": 0x75, "f7": 0x76, "f8": 0x77,
    "f9": 0x78, "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
    "volumeup": 0xAF,
    "volumedown": 0xAE,
    "mute": 0xAD,
    "win": 0x5B,
    "cmd": 0x5B,
    "winleft": 0x5B,
    "winright": 0x5C,
    "shift": 0xA0,
    "shiftleft": 0xA0,
    "shiftright": 0xA1,
    "alt": 0xA4,
    "option": 0xA4,
    "altleft": 0xA4,
    "altright": 0xA5,
    "ctrl": 0xA2,
    "control": 0xA2,
    "ctrlleft": 0xA2,
    "ctrlright": 0xA3,
})

EXTENDED_VKS = frozenset({
    0x2D, 0x2E, 0x24, 0x23, 0x21, 0x22, 0x25, 0x26, 0x27, 0x28,
    0x90, 0x2C, 0x91, 0x5B, 0x5C, 0xA3, 0xA5,
})

BUTTON_DOWN = {
    "left": MOUSEEVENTF_LEFTDOWN,
    "right": MOUSEEVENTF_RIGHTDOWN,
    "middle": MOUSEEVENTF_MIDDLEDOWN,
}
BUTTON_UP = {
    "left": MOUSEEVENTF_LEFTUP,
    "right": MOUSEEVENTF_RIGHTUP,
    "middle": MOUSEEVENTF_MIDDLEUP,
}


if os.name == "nt":
    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [
            ("dx", wintypes.LONG),
            ("dy", wintypes.LONG),
            ("mouseData", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wintypes.WORD),
            ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [
            ("uMsg", wintypes.DWORD),
            ("wParamL", wintypes.WORD),
            ("wParamH", wintypes.WORD),
        ]

    class _INPUTUNION(ctypes.Union):
        _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

    class INPUT(ctypes.Structure):
        _anonymous_ = ("u",)
        _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]


def _mouse_input(flags: int, dx: int = 0, dy: int = 0, data: int = 0) -> "INPUT":
    inp = INPUT()
    inp.type = INPUT_MOUSE
    inp.mi = MOUSEINPUT(dx, dy, data & 0xFFFFFFFF, flags, 0, OUR_TAG)
    return inp


def _key_input(vk: int = 0, scan: int = 0, flags: int = 0) -> "INPUT":
    inp = INPUT()
    inp.type = INPUT_KEYBOARD
    inp.ki = KEYBDINPUT(vk, scan, flags, 0, OUR_TAG)
    return inp


class Win32SendInputBackend:
    """Thread-safe Windows ctypes SendInput driver tagged with OUR_TAG."""

    def __init__(self) -> None:
        if os.name != "nt":
            raise RuntimeError("Win32SendInputBackend requires Windows")
        self._user32 = ctypes.WinDLL("user32", use_last_error=True)
        self._user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
        self._user32.SendInput.restype = wintypes.UINT

    def _dispatch(self, inputs: List["INPUT"]) -> None:
        if not inputs:
            return
        arr = (INPUT * len(inputs))(*inputs)
        sent = int(self._user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT)))
        if sent != len(inputs):
            err = ctypes.get_last_error()
            raise PermissionError(
                f"SendInput failed ({sent}/{len(inputs)}, winerr={err}); target window may require elevation (UIPI)."
            )

    def _virtual_screen(self) -> Tuple[int, int, int, int]:
        gm = self._user32.GetSystemMetrics
        left = int(gm(SM_XVIRTUALSCREEN))
        top = int(gm(SM_YVIRTUALSCREEN))
        width = int(gm(SM_CXVIRTUALSCREEN)) or int(gm(0) or 1920)
        height = int(gm(SM_CYVIRTUALSCREEN)) or int(gm(1) or 1080)
        return left, top, width, height

    def _move_inputs(self, x: float, y: float) -> List["INPUT"]:
        left, top, width, height = self._virtual_screen()
        nx, ny = normalize_absolute(x, y, left, top, width, height)
        return [_mouse_input(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, nx, ny)]

    def _vk_inputs(self, vk: int, *, up: bool) -> List["INPUT"]:
        scan = int(self._user32.MapVirtualKeyW(vk, 0)) & 0xFF
        flags = KEYEVENTF_KEYUP if up else 0
        if vk in EXTENDED_VKS:
            flags |= KEYEVENTF_EXTENDEDKEY
        return [_key_input(vk=vk, scan=scan, flags=flags)]

    def move_to(self, x: int, y: int) -> None:
        self._dispatch(self._move_inputs(x, y))

    def mouse_down(self, x: Optional[int] = None, y: Optional[int] = None, button: str = "left") -> None:
        btn = (button or "left").lower()
        if btn not in BUTTON_DOWN:
            raise ValueError(f"Unsupported mouse button {button!r}")
        inputs: List["INPUT"] = []
        if x is not None and y is not None:
            inputs.extend(self._move_inputs(x, y))
        inputs.append(_mouse_input(BUTTON_DOWN[btn]))
        self._dispatch(inputs)

    def mouse_up(self, x: Optional[int] = None, y: Optional[int] = None, button: str = "left") -> None:
        btn = (button or "left").lower()
        if btn not in BUTTON_UP:
            raise ValueError(f"Unsupported mouse button {button!r}")
        inputs: List["INPUT"] = []
        if x is not None and y is not None:
            inputs.extend(self._move_inputs(x, y))
        inputs.append(_mouse_input(BUTTON_UP[btn]))
        self._dispatch(inputs)

    def click(self, x: int, y: int, *, button: str = "left", clicks: int = 1, interval_s: float = 0.05) -> None:
        btn = (button or "left").lower()
        if btn not in BUTTON_DOWN:
            raise ValueError(f"Unsupported mouse button {button!r}")
        self.move_to(x, y)
        time.sleep(0.012)
        for idx in range(max(1, int(clicks))):
            if idx:
                time.sleep(interval_s)
            self._dispatch([
                _mouse_input(BUTTON_DOWN[btn]),
                _mouse_input(BUTTON_UP[btn]),
            ])

    def scroll(self, clicks: int, *, direction: str = "down", x: Optional[int] = None, y: Optional[int] = None) -> None:
        inputs: List["INPUT"] = []
        if x is not None and y is not None:
            inputs.extend(self._move_inputs(x, y))
        mag = max(1, abs(int(clicks))) * WHEEL_DELTA
        d = (direction or "down").lower()
        if d in ("left", "right"):
            delta = mag if d == "right" else -mag
            inputs.append(_mouse_input(MOUSEEVENTF_HWHEEL, data=delta))
        else:
            delta = -mag if d == "down" else mag
            inputs.append(_mouse_input(MOUSEEVENTF_WHEEL, data=delta))
        self._dispatch(inputs)

    def key_down(self, key: str) -> None:
        vk = VK_NAMES.get((key or "").strip().lower())
        if vk is None:
            raise ValueError(f"Unsupported Win32 virtual key: {key!r}")
        self._dispatch(self._vk_inputs(vk, up=False))

    def key_up(self, key: str) -> None:
        vk = VK_NAMES.get((key or "").strip().lower())
        if vk is None:
            raise ValueError(f"Unsupported Win32 virtual key: {key!r}")
        self._dispatch(self._vk_inputs(vk, up=True))

    def press_key(self, key: str) -> None:
        vk = VK_NAMES.get((key or "").strip().lower())
        if vk is None:
            raise ValueError(f"Unsupported Win32 virtual key: {key!r}")
        self._dispatch(self._vk_inputs(vk, up=False) + self._vk_inputs(vk, up=True))

    def hotkey(self, keys: Iterable[str]) -> None:
        vks: List[int] = []
        for k in keys:
            vk = VK_NAMES.get(str(k or "").strip().lower())
            if vk is None:
                raise ValueError(f"Unsupported Win32 virtual key: {k!r}")
            vks.append(vk)
        if not vks:
            return
        downs: List["INPUT"] = []
        ups: List["INPUT"] = []
        for vk in vks:
            downs.extend(self._vk_inputs(vk, up=False))
        for vk in reversed(vks):
            ups.extend(self._vk_inputs(vk, up=True))
        self._dispatch(downs)
        time.sleep(0.012)
        self._dispatch(ups)

    def type_char_unicode(self, ch: str) -> None:
        """Type a single character via UTF-16 KEYEVENTF_UNICODE (or VK_RETURN/VK_TAB)."""
        if ch in ("\n", "\r"):
            self._dispatch(self._vk_inputs(VK_NAMES["return"], up=False) + self._vk_inputs(VK_NAMES["return"], up=True))
            return
        if ch == "\t":
            self._dispatch(self._vk_inputs(VK_NAMES["tab"], up=False) + self._vk_inputs(VK_NAMES["tab"], up=True))
            return
        units = ch.encode("utf-16-le")
        inputs: List["INPUT"] = []
        for i in range(0, len(units), 2):
            code_unit = units[i] | (units[i + 1] << 8)
            inputs.append(_key_input(scan=code_unit, flags=KEYEVENTF_UNICODE))
            inputs.append(_key_input(scan=code_unit, flags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))
        self._dispatch(inputs)
