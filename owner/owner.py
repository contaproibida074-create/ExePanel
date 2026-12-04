"""ENMITY.EXE — owner console (runs ONLY on the owner's own machine).

    python owner.py            -> http://127.0.0.1:8787

* Listens on 127.0.0.1 only: nobody else on the network or internet can open it.
* Holds the Supabase service_role key (read from owner/.env), which never goes to the public site.
* Manages the staff list (name, avatar, rank) and issues/revokes each person's login key.
* Without owner/.env it runs in DEMO mode (in-memory data, nothing saved).
Standard library only — no pip install needed.
"""
import json, os, re, secrets, sys, urllib.error, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime, timezone

HERE = Path(__file__).resolve().parent
WEB = HERE.parent / "web"


def load_env():
    env = {}
    f = HERE / ".env"
    if f.exists():
        for line in f.read_text(encoding="utf-8-sig").splitlines():  # -sig: Notepad may add a BOM
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


ENV = load_env()
URL = ENV.get("SUPABASE_URL", "").rstrip("/")
KEY = ENV.get("SUPABASE_SERVICE_ROLE_KEY", "")
if not (KEY.startswith("eyJ") or KEY.startswith("sb_secret_")):
    KEY = ""  # empty or still the placeholder text
PORT = int(ENV.get("OWNER_PORT", "8787"))
DEMO = not (URL and KEY)
RANKS = ("helper", "mod", "admin")
now = lambda: datetime.now(timezone.utc).isoformat()


class ApiError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


# ─── Supabase REST (service_role) ─────────────────────────────
def sb(method, path, body=None, prefer=None):
    headers = {"apikey": KEY, "Content-Type": "application/json"}
    if KEY.startswith("eyJ"):  # legacy JWT keys also go in Authorization
        headers["Authorization"] = "Bearer " + KEY
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{URL}/rest/v1/{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("message") or str(e)
        except Exception:
            msg = str(e)
        raise ApiError(msg, 502)
    except urllib.error.URLError as e:
        raise ApiError(f"Cannot reach Supabase: {e.reason}", 502)


# ─── demo store ───────────────────────────────────────────────
_demo = {"mods": [], "keys": {}}  # preview starts empty: no fictional staff


def new_key():
    raw = secrets.token_hex(10).upper()
    return "ENM-" + "-".join(raw[i:i + 5] for i in range(0, 20, 5))


# ─── operations ───────────────────────────────────────────────
def list_staff():
    if DEMO:
        mods, keys = _demo["mods"], _demo["keys"]
    else:
        mods = sb("GET", "moderators?select=discord_id,username,rank,avatar_url,created_at&order=created_at")
        keys = {t["discord_id"]: t for t in sb("GET", "panel_tokens?select=discord_id,created_at,last_used_at,expires_at")}
    return [{**m, "key": keys.get(m["discord_id"])} for m in mods]


def save_staff(b):
    did = str(b.get("discord_id") or "").strip()
    name = str(b.get("username") or "").strip()
    rank = b.get("rank")
    avatar = str(b.get("avatar_url") or "").strip() or None
    if not did:
        did = "local-" + secrets.token_hex(4)
    if not re.fullmatch(r"\d{15,21}|local-[0-9a-f]{8}", did):
        raise ApiError("Discord ID must be 15–21 digits (or leave it empty).")
    if not 1 <= len(name) <= 40:
        raise ApiError("Name must have 1 to 40 characters.")
    if rank not in RANKS:
        raise ApiError("Invalid rank.")
    if avatar and not re.fullmatch(r"https://[^\s\"'<>]{4,400}", avatar):
        raise ApiError("Avatar must be an https:// image link.")
    row = {"discord_id": did, "username": name, "rank": rank, "avatar_url": avatar}
    if DEMO:
        cur = next((m for m in _demo["mods"] if m["discord_id"] == did), None)
        if cur:
            cur.update(row)
        else:
            _demo["mods"].append({**row, "created_at": now()})
    else:
        sb("POST", "moderators?on_conflict=discord_id", {**row, "added_by": "owner"},
           prefer="resolution=merge-duplicates,return=minimal")
    return {"discord_id": did}


def remove_staff(did):
    if DEMO:
        _demo["mods"] = [m for m in _demo["mods"] if m["discord_id"] != did]
        _demo["keys"].pop(did, None)
    else:
        sb("DELETE", "moderators?discord_id=eq." + urllib.parse.quote(did), prefer="return=minimal")
    return {}


def issue_key(did):
    if DEMO:
        if not any(m["discord_id"] == did for m in _demo["mods"]):
            raise ApiError("Not on the staff list.")
        _demo["keys"][did] = {"created_at": now(), "last_used_at": None}
        return {"key": new_key()}
    return {"key": sb("POST", "rpc/mint_panel_key", {"target": did, "issuer": "owner"})}


def revoke_key(did):
    if DEMO:
        _demo["keys"].pop(did, None)
    else:
        sb("POST", "rpc/revoke_panel_key", {"target": did})
    return {}


# ─── HTTP ─────────────────────────────────────────────────────
STATIC = {
    "/": (HERE / "owner.html", "text/html; charset=utf-8"),
    "/style.css": (WEB / "style.css", "text/css; charset=utf-8"),
}


class Handler(BaseHTTPRequestHandler):
    server_version = "enmity-owner"

    def log_message(self, fmt, *args):
        sys.stderr.write("[owner] " + (fmt % args) + "\n")

    def _host_ok(self):
        # blocks DNS-rebinding: only accept requests addressed to this machine
        return self.headers.get("Host", "") in (f"127.0.0.1:{PORT}", f"localhost:{PORT}")

    def _send(self, status, body, ctype="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, {"error": "Forbidden"})
        path = urllib.parse.urlparse(self.path).path
        if path in STATIC:
            f, ctype = STATIC[path]
            return self._send(200, f.read_bytes(), ctype)
        if path == "/api/staff":
            return self._api(lambda: {"demo": DEMO, "staff": list_staff()})
        self._send(404, {"error": "Not found"})

    def do_POST(self):
        # the custom header can't be sent cross-site without a CORS preflight,
        # which this server never approves → other websites can't drive it
        if not self._host_ok() or self.headers.get("X-Owner") != "1":
            return self._send(403, {"error": "Forbidden"})
        try:
            n = min(int(self.headers.get("Content-Length") or 0), 10_000)
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self._send(400, {"error": "Bad JSON"})
        did = str(body.get("discord_id") or "")
        routes = {
            "/api/staff/save": lambda: save_staff(body),
            "/api/staff/remove": lambda: remove_staff(did),
            "/api/key/issue": lambda: issue_key(did),
            "/api/key/revoke": lambda: revoke_key(did),
        }
        fn = routes.get(urllib.parse.urlparse(self.path).path)
        if not fn:
            return self._send(404, {"error": "Not found"})
        self._api(fn)

    def _api(self, fn):
        try:
            self._send(200, fn())
        except ApiError as e:
            self._send(e.status, {"error": str(e)})
        except Exception as e:  # pragma: no cover
            self._send(500, {"error": f"Unexpected error: {e}"})


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"ENMITY owner console → http://127.0.0.1:{PORT}  ({'DEMO mode' if DEMO else 'connected to ' + URL})")
    print("Only this computer can open it. Ctrl+C to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
