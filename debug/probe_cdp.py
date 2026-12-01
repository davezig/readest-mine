# One-shot probe: attach to the Readest Inspect WebView over the forwarded
# DevTools socket and report whether Tauri's invoke reaches the native player.
# Usage: uv run --with websockets python debug/probe_cdp.py [ws-url]
import asyncio, json, sys, urllib.request
import websockets

BASE = "http://localhost:9222"

def page_ws_url() -> str:
    with urllib.request.urlopen(f"{BASE}/json/list", timeout=8) as r:
        pages = json.load(r)
    for p in pages:
        if p.get("type") == "page" and "tauri.localhost" in p.get("url", ""):
            return p["webSocketDebuggerUrl"]
    raise SystemExit("no Readest page target found")

EXPR = """(async () => ({
  hasTauri: !!(window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke),
  url: location.href,
  visible: document.visibilityState,
  pos: await window.__TAURI_INTERNALS__.invoke('plugin:native-tts|playout_position').catch(e => 'ERR: ' + e),
}))()"""

async def main() -> None:
    ws_url = sys.argv[1] if len(sys.argv) > 1 else page_ws_url()
    async with websockets.connect(ws_url, max_size=None) as ws:
        await ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate",
                                  "params": {"expression": EXPR, "awaitPromise": True,
                                             "returnByValue": True}}))
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("id") == 1:
                print(json.dumps(msg.get("result", msg), indent=2))
                return

asyncio.run(main())
