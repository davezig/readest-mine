# Once-a-second monitor for Read Aloud (media overlay) on the Readest Inspect app.
# Reads the native narration player through Tauri's invoke inside the WebView
# (plugin:native-tts|playout_position) and the screen state over adb.
#
# JS private flags (`#ended`, `#cache.playing`, `#userPaused`, poll state) come from
# the debug-build hook window.__readestNarration (NativeNarrationPlayer.debugState).
# They are null on builds without the hook.
#
# Usage: uv run --with websockets python debug/monitor_narration.py [logfile]
import asyncio, json, os, subprocess, sys, time, urllib.request
from datetime import datetime
import websockets

ADB = os.environ.get("ADB", os.path.expanduser(
    "~/.local/share/android-platform-tools-r34/platform-tools/adb"))
PKG = "com.davezig.readestinspect"
BASE = "http://localhost:9222"
INTERVAL = 1.0

EXPR = """(async () => ({
  visible: document.visibilityState,
  js: window.__readestNarration ? window.__readestNarration() : null,
  native: await window.__TAURI_INTERNALS__.invoke('plugin:native-tts|playout_position')
          .catch(e => ({ error: String(e) })),
}))()"""

def adb(*args: str) -> str:
    return subprocess.run([ADB, *args], capture_output=True, text=True, timeout=8).stdout

def app_pid() -> str | None:
    pid = adb("shell", "pidof", PKG).strip()
    return pid.split()[0] if pid else None

def forward(pid: str) -> None:
    adb("forward", "--remove", "tcp:9222")
    adb("forward", "tcp:9222", f"localabstract:webview_devtools_remote_{pid}")

def page_ws_url() -> str:
    with urllib.request.urlopen(f"{BASE}/json/list", timeout=8) as r:
        pages = json.load(r)
    for p in pages:
        if p.get("type") == "page" and "tauri.localhost" in p.get("url", ""):
            return p["webSocketDebuggerUrl"]
    raise RuntimeError("no Readest page target")

def screen_state() -> str:
    out = adb("shell", "dumpsys", "power")
    for line in out.splitlines():
        if "mWakefulness=" in line:
            return line.strip().split("=", 1)[1]
    return "?"

async def run(logfile) -> None:
    pid = app_pid()
    if not pid:
        raise SystemExit(f"{PKG} is not running")
    forward(pid)
    ws_url = page_ws_url()
    last_pos = None
    print(f"attached pid={pid} target={ws_url}", flush=True)
    async with websockets.connect(ws_url, max_size=None) as ws:
        msg_id = 0
        while True:
            t0 = time.time()
            msg_id += 1
            await ws.send(json.dumps({"id": msg_id, "method": "Runtime.evaluate",
                "params": {"expression": EXPR, "awaitPromise": True, "returnByValue": True}}))
            value = {}
            while True:
                reply = json.loads(await ws.recv())
                if reply.get("id") == msg_id:
                    value = reply.get("result", {}).get("result", {}).get("value", {})
                    break
            native = value.get("native", {})
            pos = native.get("positionMs")
            # Flags a native clock that stopped moving while it reports playing.
            stalled = (last_pos is not None and pos == last_pos
                       and native.get("playing") is True)
            last_pos = pos
            row = {
                "ts": datetime.now().isoformat(timespec="milliseconds"),
                "js": value.get("js"),
                "visible": value.get("visible"),
                "screen": screen_state(),
                "native_index": native.get("index"),
                "native_endedIndex": native.get("endedIndex"),
                "native_positionMs": pos,
                "native_playing": native.get("playing"),
                "native_error": native.get("error"),
                "native_clock_stalled": stalled,
            }
            line = json.dumps(row)
            print(line, flush=True)
            if logfile:
                logfile.write(line + "\n"); logfile.flush()
            await asyncio.sleep(max(0.0, INTERVAL - (time.time() - t0)))

if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else None
    f = open(path, "a") if path else None
    try:
        asyncio.run(run(f))
    finally:
        if f: f.close()
