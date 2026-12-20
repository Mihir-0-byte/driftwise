# tests/window_driver.py
# Used by test_preview_tools.py. Opens tools/start_preview.ps1 -Practice in a real
# Windows console that has no visible window, presses keys on its keyboard, and reads
# its screen. Prints what it saw as JSON. Only practice keys and made-up ones.

import ctypes
import json
import os
import pathlib
import subprocess
import sys
import time
from ctypes import wintypes

ROOT = pathlib.Path(__file__).resolve().parent.parent
k = ctypes.WinDLL("kernel32", use_last_error=True)
k.CreateFileW.restype = wintypes.HANDLE
k.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]


class KeyEvent(ctypes.Structure):
    _fields_ = [("down", wintypes.BOOL), ("repeat", wintypes.WORD), ("key", wintypes.WORD), ("scan", wintypes.WORD), ("char", wintypes.WCHAR), ("state", wintypes.DWORD)]


class Record(ctypes.Structure):
    _fields_ = [("type", wintypes.WORD), ("event", KeyEvent)]


class ScreenInfo(ctypes.Structure):
    _fields_ = [("size", wintypes._COORD), ("cursor", wintypes._COORD), ("attributes", wintypes.WORD), ("window", wintypes.SMALL_RECT), ("most", wintypes._COORD)]


k.WriteConsoleInputW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Record), wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
k.GetConsoleScreenBufferInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(ScreenInfo)]
k.SetConsoleScreenBufferSize.argtypes = [wintypes.HANDLE, wintypes._COORD]
k.ReadConsoleOutputCharacterW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes._COORD, ctypes.POINTER(wintypes.DWORD)]


def device(name):
    return k.CreateFileW(name, 0xC0000000, 3, None, 3, 0, None)


def press(text):
    keyboard, done = device("CONIN$"), wintypes.DWORD()
    for c in text:
        for down in (True, False):
            record = Record(1, KeyEvent(down, 1, 13 if c == "\r" else 0, 0, c, 0))
            k.WriteConsoleInputW(keyboard, ctypes.byref(record), 1, ctypes.byref(done))
    k.CloseHandle(keyboard)


def screen():
    out, info = device("CONOUT$"), ScreenInfo()
    k.GetConsoleScreenBufferInfo(out, ctypes.byref(info))
    n = info.size.X * (info.cursor.Y + 1)
    text, got = ctypes.create_unicode_buffer(n + 1), wintypes.DWORD()
    k.ReadConsoleOutputCharacterW(out, text, n, wintypes._COORD(0, 0), ctypes.byref(got))
    k.CloseHandle(out)
    lines = [text[i:i + info.size.X].rstrip() for i in range(0, n, info.size.X)]
    return "\n".join(lines)


def wait_for(what, process, count=1, seconds=90):
    end = time.time() + seconds
    while screen().count(what) < count:
        if process.poll() is not None or time.time() > end:
            raise SystemExit(f"never saw {what!r}:\n{screen()[-1500:]}")
        time.sleep(0.05)


def addresses(pid, found):
    """Which addresses the program and its children are connected to, as Windows sees it."""
    script = ("$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId; $ids = @(%d); "
              "1..3 | ForEach-Object { $ids += ($all | Where-Object { $ids -contains $_.ParentProcessId }).ProcessId }; "
              "Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess -and $_.RemotePort -ne 0 } | "
              "Select-Object -ExpandProperty RemoteAddress -Unique") % pid
    r = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True, stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    found.update(r.stdout.split())


def start():
    return subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "tools" / "start_preview.ps1"), "-Practice"],
                            stdin=console_in, stdout=console_out, stderr=console_out, close_fds=False)


# This program was started with a console of its own that nobody can see. The script
# gets that console as its keyboard and screen (our own output goes to the test).
console_in, console_out = open("CONIN$", "r"), open("CONOUT$", "w")
big = device("CONOUT$")
k.SetConsoleScreenBufferSize(big, wintypes._COORD(160, 2000))

history = pathlib.Path(os.environ["APPDATA"], "Microsoft/Windows/PowerShell/PSReadLine/ConsoleHost_history.txt")
before = history.read_bytes() if history.exists() else b""
result = {"addresses": set()}

# 1. someone types a key that looks real, by mistake
p = start()
wait_for("Publishable key (hidden):", p)
press("sb_publishable_MadeUpPublic0123456789\r")
wait_for("Secret key (hidden):", p)
press("sb_secret_MadeUpSecret0123456789\r")
p.wait(30)
result["wrong_key"] = {"refused": "Never type a real key in practice mode" in screen(), "shown": screen().count("MadeUp")}

# 2. the whole thing, with the practice keys
size = len(screen())
p = start()
wait_for("Publishable key (hidden):", p, 2)
press("sb_publishable_test\r")
wait_for("Secret key (hidden):", p, 2)
press("fake-secret\r")
wait_for("Choose:", p)
press("1\r")
wait_for("Connection:", p)
wait_for("Choose:", p, 2)
press("3\r")
wait_for("to go on:", p)
press("create test accounts\r")
wait_for("Making three throwaway accounts", p)
while "keeping people apart:" not in screen():
    addresses(p.pid, result["addresses"])
    if p.poll() is not None:
        raise SystemExit(screen()[-1500:])
wait_for("Choose:", p, 3)
press("4\r")
result["exit"] = p.wait(30)
result["screen"] = screen()[size:]
after = history.read_bytes() if history.exists() else b""
result["history"] = any(word in after[len(before):] if after.startswith(before) else word in after and word not in before
                        for word in (b"sb_publishable_test", b"fake-secret", b"MadeUp"))
result["addresses"] = sorted(result["addresses"])
print(json.dumps(result))
sys.exit(0)
