#!/usr/bin/env python3
"""Local server for the HNU charge map: static files plus a cached scan-code proxy."""

import argparse
import base64
import json
import os
import re
from copy import deepcopy
from qrlib import make_qr_png
from analytics import (
    AdminSessionAuth,
    AnalyticsStore,
    handle_admin_export,
    handle_admin_stats,
    handle_track_request,
)
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
API_URL = "https://union.zhumanggroup.com/api/rent/scan-code"
TOKEN = os.environ.get("ZHUMANG_TOKEN", "").strip()
CACHE_TTL = 60
FORCE_COOLDOWN = 30
TZ = timezone(timedelta(hours=8))
STATE_FILE = Path(os.environ.get("STATE_FILE") or (ROOT / ".state" / "occupied.json"))
ANALYTICS_DB = Path(os.environ.get("ANALYTICS_DB") or (STATE_FILE.parent / "analytics.db"))
ANALYTICS_STORE = None
ADMIN_SESSION = None
STATE_LOCK = threading.Lock()
OCCUPIED = {}
LAST_SAMPLE = {}
SHORT_SESSION_SECONDS = int(os.environ.get("SHORT_SESSION_SECONDS", "600"))
ABNORMAL_WINDOW_SECONDS = int(os.environ.get("ABNORMAL_WINDOW_SECONDS", str(24 * 3600)))
ABNORMAL_EVENT_LIMIT = int(os.environ.get("ABNORMAL_EVENT_LIMIT", "3"))
POLL_INTERVAL_SECONDS = int(os.environ.get("POLL_INTERVAL_SECONDS", "60"))
EXACT_MAX_GAP_SECONDS = max(300, POLL_INTERVAL_SECONDS * 3 if POLL_INTERVAL_SECONDS > 0 else 600)
STUCK_SESSION_SECONDS = int(os.environ.get("STUCK_SESSION_SECONDS", str(24 * 3600)))

DEVICES = [
    {"id": "xua10001", "code": "XUA10001", "label": "1号桩", "power": 1200, "station": "first-field"},
    {"id": "xua10002", "code": "XUA10002", "label": "2号桩", "power": 1200, "station": "first-field"},
    {"id": "xua10003", "code": "XUA10003", "label": "3号桩", "power": 1200, "station": "first-field"},
    {"id": "xua10004", "code": "XUA10004", "label": "4号桩", "power": 1200, "station": "first-field"},
    {"id": "xua10005", "code": "XUA10005", "label": "1号桩", "power": 1200, "station": "second-field-west"},
    {"id": "xua10006", "code": "XUA10006", "label": "2号桩", "power": 1200, "station": "second-field-west"},
    {"id": "xua10007", "code": "XUA10007", "label": "3号桩", "power": 1200, "station": "second-field-west"},
    {"id": "xua10008", "code": "XUA10008", "label": "4号桩", "power": 1200, "station": "second-field-west"},
    {"id": "xua10009", "code": "XUA10009", "label": "1号桩", "power": 1200, "station": "gym-east"},
    {"id": "xua10010", "code": "XUA10010", "label": "2号桩", "power": 1200, "station": "gym-east"},
    {"id": "xua10011", "code": "XUA10011", "label": "3号桩", "power": 1200, "station": "gym-east"},
    {"id": "xua10012", "code": "XUA10012", "label": "4号桩", "power": 1200, "station": "gym-east"},
]

STATIONS = [
    {"id": "first-field", "name": "第一运动场（1期）", "lat": 30.00025, "lng": 120.0},
    {"id": "second-field-west", "name": "第二田径场（西侧）", "lat": 30.0018, "lng": 119.999},
    {"id": "gym-east", "name": "体育馆（东侧）", "lat": 30.0009, "lng": 120.0011},
]

CACHE_LOCK = threading.Lock()
CACHE = {"at": 0.0, "payload": None}
FORCE_LOCK = threading.Lock()
LAST_FORCE = 0.0
QR_CODE_RE = re.compile(r"^[A-Za-z0-9_-]{3,32}$")
QR_CACHE_LOCK = threading.Lock()
QR_CACHE = {}
PILE_PHOTOS_DIR = ROOT / "assets" / "pile-photos"
PILE_PHOTO_CODES = {d["code"].upper() for d in DEVICES if d.get("station") == "first-field"}
PILE_PHOTO_MIME = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}


def find_pile_photo(code):
    code = (code or "").strip()
    if not QR_CODE_RE.match(code):
        return None, None, "invalid"
    target = code.upper()
    if target not in PILE_PHOTO_CODES:
        return None, None, "unsupported"
    if not PILE_PHOTOS_DIR.is_dir():
        return None, None, "missing"
    try:
        for entry in PILE_PHOTOS_DIR.iterdir():
            if not entry.is_file():
                continue
            ext = entry.suffix.lower()
            if ext in PILE_PHOTO_MIME and entry.stem.upper() == target:
                return entry, PILE_PHOTO_MIME[ext], "ok"
    except OSError:
        return None, None, "missing"
    return None, None, "missing"


def list_pile_photos():
    photos = {}
    if not PILE_PHOTOS_DIR.is_dir():
        return photos
    try:
        for entry in sorted(PILE_PHOTOS_DIR.iterdir(), key=lambda p: p.name.upper()):
            if not entry.is_file():
                continue
            ext = entry.suffix.lower()
            if ext not in PILE_PHOTO_MIME:
                continue
            code = entry.stem.upper()
            if code not in PILE_PHOTO_CODES or code in photos:
                continue
            stat = entry.stat()
            mtime = int(stat.st_mtime)
            photos[code] = {
                "url": f"api/pile-photo?code={code}&v={mtime}",
                "size": stat.st_size,
                "updatedAt": datetime.fromtimestamp(stat.st_mtime, TZ).isoformat(timespec="seconds"),
            }
    except OSError:
        pass
    return photos


def get_qr_png(code):
    code = (code or "").strip()
    if not QR_CODE_RE.match(code):
        return None
    with QR_CACHE_LOCK:
        cached = QR_CACHE.get(code)
    if cached is not None:
        return cached
    png = make_qr_png(f"https://union.zhumanggroup.com/pile?id={code}", scale=10, border=4)
    with QR_CACHE_LOCK:
        if len(QR_CACHE) > 256:
            QR_CACHE.clear()
        QR_CACHE[code] = png
    return png


class ApiError(Exception):
    pass


class TokenExpired(ApiError):
    pass


def now_iso():
    return datetime.now(TZ).isoformat(timespec="seconds")


def load_occupied():
    try:
        raw = json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(raw, dict):
        return {}
    state = {}
    for code, slots in raw.items():
        if not isinstance(slots, dict):
            continue
        bucket = {}
        for slot_id, value in slots.items():
            try:
                if isinstance(value, dict):
                    record = {}
                    if value.get("since") is not None:
                        record["since"] = float(value["since"])
                        record["exact"] = bool(value.get("exact"))
                    events = []
                    for item in value.get("events") or []:
                        try:
                            events.append(float(item))
                        except (TypeError, ValueError):
                            continue
                    if events:
                        record["events"] = events
                    if record:
                        bucket[str(slot_id)] = record
                else:
                    bucket[str(slot_id)] = {"since": float(value), "events": []}
            except (TypeError, ValueError):
                continue
        if bucket:
            state[str(code)] = bucket
    return state


def save_occupied():
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE_FILE.with_name(STATE_FILE.name + ".tmp")
        tmp.write_text(json.dumps(OCCUPIED, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, STATE_FILE)
    except OSError as error:
        print("state save failed:", error)


def annotate_durations(piles):
    global OCCUPIED
    now = time.time()
    with STATE_LOCK:
        for pile in piles:
            code = pile["code"]
            bucket = OCCUPIED.setdefault(code, {})
            valid = set()
            for slot in pile["slots"]:
                key = str(slot["slotId"])
                valid.add(key)
                record = bucket.get(key)
                if not isinstance(record, dict):
                    record = {"events": []}
                record.setdefault("events", [])
                status = int(slot.get("status", 0))
                previous = LAST_SAMPLE.get((code, key))
                if status != 0:
                    if record.get("since") is None:
                        exact = (
                            previous is not None
                            and previous[0] == 0
                            and now - previous[1] <= EXACT_MAX_GAP_SECONDS
                        )
                        record["since"] = now
                        record["exact"] = exact
                    else:
                        record.setdefault("exact", False)
                else:
                    since = record.pop("since", None)
                    record.pop("exact", None)
                    if since is not None and now - since <= SHORT_SESSION_SECONDS:
                        record["events"].append(now)
                record["events"] = [item for item in record["events"] if now - item <= ABNORMAL_WINDOW_SECONDS]
                LAST_SAMPLE[(code, key)] = (status, now)
                if record.get("since") is None and not record["events"]:
                    bucket.pop(key, None)
                else:
                    bucket[key] = record
            for key in list(bucket):
                if key not in valid:
                    bucket.pop(key, None)
            if not bucket:
                OCCUPIED.pop(code, None)
        for pile in piles:
            bucket = OCCUPIED.get(pile["code"], {})
            for slot in pile["slots"]:
                record = bucket.get(str(slot["slotId"]), {})
                events = record.get("events", []) if isinstance(record, dict) else []
                short_abnormal = len(events) >= ABNORMAL_EVENT_LIMIT
                since = record.get("since") if isinstance(record, dict) else None
                status = int(slot.get("status", 0))
                busy_seconds = None
                stuck = False
                if since is not None and status != 0:
                    busy_seconds = max(0, int(now - since))
                    stuck = not bool(record.get("exact")) and busy_seconds >= STUCK_SESSION_SECONDS
                slot["abnormal"] = short_abnormal or stuck
                if stuck:
                    slot["abnormalReason"] = "stuck"
                elif short_abnormal:
                    slot["abnormalReason"] = "short_sessions"
                else:
                    slot.pop("abnormalReason", None)
                if since is None or status == 0:
                    continue
                slot["busySince"] = datetime.fromtimestamp(since, TZ).isoformat(timespec="seconds")
                slot["busySeconds"] = busy_seconds
                slot["busyExact"] = bool(record.get("exact"))
        save_occupied()


def strip_durations(payload):
    data = deepcopy(payload)
    for station in data.get("stations", []):
        for pile in station.get("piles", []):
            for slot in pile.get("slots", []):
                slot.pop("busySince", None)
                slot.pop("busySeconds", None)
                slot.pop("busyExact", None)
    return data


def token_expiry():
    if not TOKEN:
        return None
    try:
        payload = TOKEN.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload.encode("ascii")))
        return datetime.fromtimestamp(int(data["exp"]), tz=TZ).isoformat(timespec="seconds")
    except (IndexError, ValueError, KeyError, TypeError):
        return None


def token_is_expired():
    expiry = token_expiry()
    if not expiry:
        return False
    return datetime.fromisoformat(expiry) <= datetime.now(TZ)


def api_headers():
    return {
        "Authorization": f"Bearer {TOKEN}",
        "Content-Type": "application/json",
        "sd-env": "PROD",
        "xweb_xhr": "1",
        "sd-version": "1.18.0",
        "zm-origin": "1",
        "app-source": "jd",
        "Accept": "*/*",
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 "
            "MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Mac "
            "MacWechat/WMPF MacWechat/3.8.7(0x13080712) UnifiedPCMacWechat(0xf2641f50) "
            "XWEB/25755"
        ),
        "Referer": "https://servicewechat.com/wxc73fedf63187e001/128/page-frame.html",
    }


def fetch_pile(device):
    body = json.dumps({"out_number": device["code"]}, separators=(",", ":")).encode("utf-8")
    request = urllib.request.Request(API_URL, data=body, headers=api_headers(), method="POST")
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            raw = response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        if error.code == 401:
            raise TokenExpired("接口返回 401，token 已失效")
        raise ApiError(f"{device['code']} HTTP {error.code}")
    except (urllib.error.URLError, TimeoutError) as error:
        raise ApiError(f"{device['code']} 网络错误：{error}")

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ApiError(f"{device['code']} 响应不是 JSON：{error}")

    if payload.get("code") != 200:
        message = payload.get("message") or payload.get("msg") or "接口返回失败"
        raise ApiError(f"{device['code']}：{message}")

    data = payload.get("data") or {}
    slots = []
    for slot in data.get("slotsData") or []:
        try:
            slots.append({
                "slotId": int(slot.get("slotId")),
                "status": int(slot.get("status"))
            })
        except (TypeError, ValueError):
            continue

    return {
        "id": device["id"],
        "station": device["station"],
        "label": device["label"],
        "code": device["code"],
        "power": data.get("powerMax") or device["power"],
        "totalPorts": len(slots),
        "slots": slots,
        "shopName": data.get("shopName") or "",
        "equipId": data.get("equipId") or ""
    }


def fetch_status():
    if not TOKEN:
        raise ApiError("missing_token")
    if token_is_expired():
        raise TokenExpired("token 已过期，请重新抓取 Authorization")

    with ThreadPoolExecutor(max_workers=6) as executor:
        futures = {device["code"]: executor.submit(fetch_pile, device) for device in DEVICES}
        piles = []
        errors = []
        for code, future in futures.items():
            try:
                piles.append(future.result())
            except ApiError as error:
                errors.append(str(error))
            except Exception as error:
                errors.append(f"{code}：{error}")

    if not piles:
        raise ApiError("; ".join(errors) or "没有拿到任何桩的数据")

    annotate_durations(piles)

    by_station = {}
    for pile in piles:
        by_station.setdefault(pile["station"], []).append(pile)

    stations = []
    for meta in STATIONS:
        station_piles = by_station.get(meta["id"])
        if not station_piles:
            continue
        stations.append({
            "id": meta["id"],
            "name": meta["name"],
            "lat": meta["lat"],
            "lng": meta["lng"],
            "piles": station_piles
        })

    return {
        "ok": True,
        "updatedAt": now_iso(),
        "source": "union.zhumanggroup.com/api/rent/scan-code",
        "stale": False,
        "tokenExpiresAt": token_expiry(),
        "stations": stations,
        "errors": errors
    }


def get_status(force=False):
    global LAST_FORCE
    now = time.time()
    if force:
        with FORCE_LOCK:
            if now - LAST_FORCE < FORCE_COOLDOWN:
                force = False
            else:
                LAST_FORCE = now
    with CACHE_LOCK:
        cached = CACHE["payload"]
        cached_at = CACHE["at"]
    if not force and cached and now - cached_at < CACHE_TTL:
        return cached

    try:
        payload = fetch_status()
    except ApiError as error:
        message = str(error)
        with CACHE_LOCK:
            previous = CACHE["payload"]
        if previous:
            stale = dict(previous)
            stale["stale"] = True
            stale["error"] = message
            return stale
        code = "missing_token" if message == "missing_token" else "fetch_failed"
        return {"ok": False, "error": code, "message": message}
    except Exception as error:
        message = f"{type(error).__name__}: {error}"
        with CACHE_LOCK:
            previous = CACHE["payload"]
        if previous:
            stale = dict(previous)
            stale["stale"] = True
            stale["error"] = message
            return stale
        return {"ok": False, "error": "fetch_failed", "message": message}

    with CACHE_LOCK:
        CACHE["at"] = now
        CACHE["payload"] = payload
    return payload


def poll_loop(interval):
    while True:
        try:
            get_status(force=True)
        except Exception as error:
            print("background poll failed:", error)
        time.sleep(interval)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_unauthorized(self, clear_cookie=False):
        body = b"Unauthorized"
        self.send_response(401)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("WWW-Authenticate", 'Basic realm="restricted"')
        self.send_header("Cache-Control", "no-store")
        if clear_cookie and ADMIN_SESSION is not None:
            self.send_header("Set-Cookie", ADMIN_SESSION.clear_cookie_header(self))
        self.end_headers()
        self.wfile.write(body)

    def _check_protected_auth(self):
        entry = (self.headers.get("X-Hnu-Entry") or "").strip().lower()
        authed = (self.headers.get("X-Hnu-Authed") or "").strip().lower()
        if entry == "guest":
            return "guest", None
        if authed == "basic":
            cookie_hdr = ADMIN_SESSION.issue_cookie_header(self) if ADMIN_SESSION is not None else None
            return "ok", cookie_hdr
        if authed == "cookie":
            if ADMIN_SESSION is not None and ADMIN_SESSION.verify_request(self):
                return "ok", None
            self._send_unauthorized(clear_cookie=True)
            return "rejected", None
        # Fallback for direct loopback health checks without Caddy proxy headers
        client_ip = self.client_address[0] if getattr(self, "client_address", None) else ""
        if client_ip in ("127.0.0.1", "::1") and not entry:
            return "ok", None
        self._send_unauthorized(clear_cookie=False)
        return "rejected", None

    def _serve_root_index(self, set_cookie=None):
        index_file = ROOT / "index.html"
        if not index_file.is_file():
            self.send_json({"ok": False, "error": "index_missing"}, status=404)
            return
        html = index_file.read_text(encoding="utf-8")
        admin_btn = (
            '        <a class="button button--ghost button--admin" id="topAdminButton" href="/admin">\n'
            '          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19h16M7 15v-4M12 15V7M17 15v-6"/></svg>\n'
            '          数据后台\n'
            '        </a>\n'
        )
        anchor = '        <button class="button button--ghost button--tip" id="topTipButton" type="button">'
        if 'id="topAdminButton"' not in html and anchor in html:
            html = html.replace(anchor, admin_btn + anchor, 1)
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Vary", "Authorization, Cookie")
        if set_cookie:
            self.send_header("Set-Cookie", set_cookie)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.endswith(".py") or "/.deploy-backup" in parsed.path:
            self.send_json({"ok": False, "error": "forbidden"}, status=403)
            return
        if parsed.path in ("/", "/index.html"):
            entry = (self.headers.get("X-Hnu-Entry") or "").strip().lower()
            if entry == "auth":
                auth_state, set_cookie = self._check_protected_auth()
                if auth_state == "rejected":
                    return
                self._serve_root_index(set_cookie=set_cookie)
                return
        if parsed.path in ("/admin", "/admin/", "/admin.html", "/admin/api/stats", "/admin/api/export.csv"):
            auth_state, set_cookie = self._check_protected_auth()
            if auth_state == "guest":
                self.send_json({"ok": False, "error": "forbidden"}, status=403)
                return
            if auth_state == "rejected":
                return
            if parsed.path in ("/admin", "/admin/", "/admin.html"):
                admin_file = ROOT / "admin.html"
                if not admin_file.is_file():
                    self.send_json({"ok": False, "error": "admin_missing"}, status=404)
                    return
                body = admin_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Vary", "Authorization, Cookie")
                if set_cookie:
                    self.send_header("Set-Cookie", set_cookie)
                self.end_headers()
                self.wfile.write(body)
                return
            if parsed.path == "/admin/api/stats":
                handle_admin_stats(self, ANALYTICS_STORE, parse_qs(parsed.query))
                return
            if parsed.path == "/admin/api/export.csv":
                handle_admin_export(self, ANALYTICS_STORE, parse_qs(parsed.query))
                return
        if parsed.path == "/api/pile-photos":
            photos = list_pile_photos()
            self.send_json({"ok": True, "count": len(photos), "photos": photos}, 200)
            return
        if parsed.path == "/api/pile-photo":
            params = parse_qs(parsed.query)
            code = params.get("code", [""])[0]
            photo_path, mime, state_flag = find_pile_photo(code)
            if state_flag == "invalid":
                self.send_json({"ok": False, "error": "invalid_code"}, status=400)
                return
            if photo_path is None:
                err = "photo_not_supported" if state_flag == "unsupported" else "photo_not_found"
                self.send_json({"ok": False, "error": err, "code": code.upper()}, status=404)
                return
            try:
                body = photo_path.read_bytes()
            except OSError:
                self.send_json({"ok": False, "error": "photo_read_error"}, status=500)
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=60")
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/qr":
            params = parse_qs(parsed.query)
            code = params.get("code", [""])[0]
            png = get_qr_png(code)
            if png is None:
                self.send_json({"ok": False, "error": "invalid_code"}, status=400)
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(png)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            self.wfile.write(png)
            return
        if parsed.path == "/api/status":
            params = parse_qs(parsed.query)
            force = params.get("force", ["0"])[0] == "1"
            include_durations = params.get("durations", ["0"])[0] == "1"
            payload = get_status(force=force)
            if not include_durations:
                payload = strip_durations(payload)
            if payload.get("ok"):
                status = 200
            elif payload.get("error") == "missing_token":
                status = 503
            else:
                status = 502
            self.send_json(payload, status)
            return
        super().do_GET()

    def do_HEAD(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/pile-photos":
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        if parsed.path == "/api/pile-photo":
            params = parse_qs(parsed.query)
            code = params.get("code", [""])[0]
            photo_path, mime, state_flag = find_pile_photo(code)
            if state_flag == "invalid":
                self.send_response(400)
                self.end_headers()
                return
            if photo_path is None:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(photo_path.stat().st_size))
            self.send_header("Cache-Control", "public, max-age=60")
            self.end_headers()
            return
        if parsed.path == "/api/qr":
            params = parse_qs(parsed.query)
            code = params.get("code", [""])[0]
            png = get_qr_png(code)
            if png is None:
                self.send_response(400)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(png)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            return
        if parsed.path == "/api/status":
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        super().do_HEAD()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/track":
            handle_track_request(self, ANALYTICS_STORE)
            return
        self.send_json({"ok": False, "error": "not_found"}, status=404)

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


def main():
    global OCCUPIED, ANALYTICS_STORE, ADMIN_SESSION
    OCCUPIED = load_occupied()
    ANALYTICS_STORE = AnalyticsStore(ANALYTICS_DB)
    ADMIN_SESSION = AdminSessionAuth(ANALYTICS_DB.parent / "admin_secret.key")
    parser = argparse.ArgumentParser(description="Serve the HNU charge map and cached status API.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8791)
    args = parser.parse_args()

    if POLL_INTERVAL_SECONDS > 0 and TOKEN:
        threading.Thread(target=poll_loop, args=(POLL_INTERVAL_SECONDS,), daemon=True).start()
        print(f"background polling every {POLL_INTERVAL_SECONDS}s")
    elif POLL_INTERVAL_SECONDS > 0:
        print("background polling disabled: token missing")

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"serving http://{args.host}:{args.port}/")
    print("token:", "configured" if TOKEN else "missing (set ZHUMANG_TOKEN)")
    expiry = token_expiry()
    if expiry:
        print("token expires:", expiry)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
