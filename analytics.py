#!/usr/bin/env python3
"""
海大校园充电桩地图 - 访问与使用统计模块（SQLite）
供 server.py 引入使用，仅依赖 Python 标准库。
"""

from __future__ import annotations

from contextlib import closing
import csv
import hashlib
import io
import json
import re
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

TZ = timezone(timedelta(hours=8))

ALLOWED_EVENTS = {
    "page_view",
    "station_view",
    "pile_view",
    "qr_open",
    "photo_open",
    "weapp_click",
    "toggle_durations",
    "refresh",
    "tip_open",
    "info_open",
    "notice_open",
    "search",
    "filter_status",
    "filter_area",
    "locate",
    "navigate_amap",
    "heartbeat",
    "page_leave",
}

INTERACTION_EVENTS = (
    "station_view",
    "pile_view",
    "qr_open",
    "photo_open",
    "weapp_click",
    "toggle_durations",
    "refresh",
    "tip_open",
    "info_open",
    "notice_open",
    "search",
    "filter_status",
    "filter_area",
    "locate",
    "navigate_amap",
)

EVENT_LABELS = {
    "page_view": "打开页面",
    "station_view": "切换点位",
    "pile_view": "查看充电桩",
    "qr_open": "打开扫码/小程序",
    "photo_open": "查看位置参考图",
    "weapp_click": "微信内跳转小程序",
    "toggle_durations": "切换占用时长",
    "refresh": "手动刷新",
    "tip_open": "打开赞赏",
    "info_open": "查看使用说明",
    "notice_open": "查看更新通告",
    "search": "搜索站点",
    "filter_status": "空位筛选",
    "filter_area": "区域筛选",
    "locate": "使用定位",
    "navigate_amap": "高德地图查看",
}

DEVICE_LABELS = {
    "mobile": "手机",
    "desktop": "电脑",
    "tablet": "平板",
}


def now_bj() -> datetime:
    return datetime.now(TZ)


def sanitize_text(value: Any, max_len: int = 100) -> str:
    if value is None:
        return ""
    text = re.sub(r"[\r\n\t]+", " ", str(value)).strip()
    return text[:max_len]


def parse_user_agent(ua: str) -> tuple[str, str, str]:
    ua_lower = (ua or "").lower()

    if "ipad" in ua_lower or ("tablet" in ua_lower) or ("android" in ua_lower and "mobile" not in ua_lower):
        device = "tablet"
    elif any(k in ua_lower for k in ("iphone", "android", "mobile", "harmonyos", "micromessenger", "windows phone")):
        device = "mobile"
    else:
        device = "desktop"

    if "iphone" in ua_lower or "ipad" in ua_lower or "ios" in ua_lower:
        os_name = "iOS"
    elif "harmonyos" in ua_lower:
        os_name = "HarmonyOS"
    elif "android" in ua_lower:
        os_name = "Android"
    elif "windows" in ua_lower:
        os_name = "Windows"
    elif "mac os x" in ua_lower or "macintosh" in ua_lower:
        os_name = "macOS"
    elif "linux" in ua_lower:
        os_name = "Linux"
    else:
        os_name = "其他"

    if "micromessenger" in ua_lower:
        browser = "微信内置"
    elif "qq/" in ua_lower or "mqqbrowser" in ua_lower:
        browser = "QQ浏览器"
    elif "edg/" in ua_lower or "edga/" in ua_lower or "edgios/" in ua_lower:
        browser = "Edge"
    elif "firefox/" in ua_lower or "fxios/" in ua_lower:
        browser = "Firefox"
    elif "chrome/" in ua_lower or "crios/" in ua_lower:
        browser = "Chrome"
    elif "safari/" in ua_lower:
        browser = "Safari"
    else:
        browser = "其他"

    return device, os_name, browser


def clean_referrer(raw_ref: str, host_header: str) -> str:
    ref = (raw_ref or "").strip()
    if not ref:
        return "直接访问"
    try:
        parsed = urlparse(ref)
        if not parsed.netloc:
            return "直接访问"
        if host_header and parsed.netloc.lower() == host_header.lower():
            return "站内跳转"
        return parsed.netloc[:80]
    except Exception:
        return "直接访问"


class AnalyticsStore:
    """SQLite 访问统计存储与聚合查询。"""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._write_lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_db(self) -> None:
        with self._write_lock, closing(self._connect()) as conn:
            with conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        ts INTEGER NOT NULL,
                        date TEXT NOT NULL,
                        hour INTEGER NOT NULL,
                        visitor_id TEXT NOT NULL,
                        session_id TEXT NOT NULL,
                        event_type TEXT NOT NULL,
                        target TEXT NOT NULL DEFAULT '',
                        meta TEXT NOT NULL DEFAULT '{}',
                        entry TEXT NOT NULL DEFAULT '访客入口',
                        device_type TEXT NOT NULL DEFAULT 'desktop',
                        os_name TEXT NOT NULL DEFAULT '其他',
                        browser TEXT NOT NULL DEFAULT '其他',
                        referrer TEXT NOT NULL DEFAULT '直接访问',
                        path TEXT NOT NULL DEFAULT '/',
                        ip_hash TEXT NOT NULL DEFAULT ''
                    );
                    CREATE INDEX IF NOT EXISTS idx_events_date_type ON events(date, event_type);
                    CREATE INDEX IF NOT EXISTS idx_events_date_visitor ON events(date, visitor_id);
                    CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
                    CREATE INDEX IF NOT EXISTS idx_events_type_target ON events(event_type, target);
                    CREATE INDEX IF NOT EXISTS idx_events_session ON events(date, session_id);
                    """
                )

    def record_event(self, record: dict[str, Any]) -> None:
        with self._write_lock, closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    """
                    INSERT INTO events (
                        ts, date, hour, visitor_id, session_id, event_type,
                        target, meta, entry, device_type, os_name, browser, referrer, path, ip_hash
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        record["ts"],
                        record["date"],
                        record["hour"],
                        record["visitor_id"],
                        record["session_id"],
                        record["event_type"],
                        record["target"],
                        record["meta"],
                        record["entry"],
                        record["device_type"],
                        record["os_name"],
                        record["browser"],
                        record["referrer"],
                        record["path"],
                        record["ip_hash"],
                    ),
                )

    def get_dashboard_stats(self, days: int = 14) -> dict[str, Any]:
        days = max(1, min(90, int(days)))
        now = now_bj()
        now_ts = int(now.timestamp())
        today_str = now.strftime("%Y-%m-%d")
        yesterday_str = (now - timedelta(days=1)).strftime("%Y-%m-%d")
        start_date = (now - timedelta(days=days - 1)).date()
        start_str = start_date.strftime("%Y-%m-%d")
        online_since = now_ts - 300

        interaction_placeholders = ",".join("?" for _ in INTERACTION_EVENTS)

        with closing(self._connect()) as conn:
            online_now = conn.execute(
                "SELECT COUNT(DISTINCT visitor_id) AS c FROM events WHERE ts >= ?",
                (online_since,),
            ).fetchone()["c"]

            def day_metrics(day_str: str) -> dict[str, int]:
                row = conn.execute(
                    f"""
                    SELECT
                        COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                        SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                        SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions,
                        COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id END) AS sessions
                    FROM events
                    WHERE date = ?
                    """,
                    (*INTERACTION_EVENTS, day_str),
                ).fetchone()
                return {
                    "uv": int(row["uv"] or 0),
                    "pv": int(row["pv"] or 0),
                    "interactions": int(row["interactions"] or 0),
                    "sessions": int(row["sessions"] or 0),
                }

            today_m = day_metrics(today_str)
            yesterday_m = day_metrics(yesterday_str)

            range_row = conn.execute(
                f"""
                SELECT
                    COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                    SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                    SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions,
                    COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id END) AS sessions
                FROM events
                WHERE date >= ?
                """,
                (*INTERACTION_EVENTS, start_str),
            ).fetchone()

            total_row = conn.execute(
                f"""
                SELECT
                    COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                    SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                    SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions
                FROM events
                """,
                INTERACTION_EVENTS,
            ).fetchone()

            dur_row = conn.execute(
                """
                SELECT AVG(dur) AS avg_dur
                FROM (
                    SELECT MIN(1800, MAX(ts) - MIN(ts)) AS dur
                    FROM events
                    WHERE date >= ?
                    GROUP BY session_id
                    HAVING COUNT(*) >= 2 AND (MAX(ts) - MIN(ts)) > 0
                )
                """,
                (start_str,),
            ).fetchone()
            avg_duration_sec = int(round(dur_row["avg_dur"] or 0))

            daily_rows = conn.execute(
                f"""
                SELECT
                    date,
                    COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                    SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                    SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions,
                    COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id END) AS sessions
                FROM events
                WHERE date >= ?
                GROUP BY date
                ORDER BY date ASC
                """,
                (*INTERACTION_EVENTS, start_str),
            ).fetchall()
            daily_map = {r["date"]: dict(r) for r in daily_rows}
            daily = []
            for offset in range(days):
                d = start_date + timedelta(days=offset)
                d_str = d.strftime("%Y-%m-%d")
                item = daily_map.get(d_str)
                daily.append(
                    {
                        "date": d_str,
                        "label": d.strftime("%m-%d"),
                        "uv": int(item["uv"] or 0) if item else 0,
                        "pv": int(item["pv"] or 0) if item else 0,
                        "interactions": int(item["interactions"] or 0) if item else 0,
                        "sessions": int(item["sessions"] or 0) if item else 0,
                    }
                )

            def hourly_query(where_clause: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
                rows = conn.execute(
                    f"""
                    SELECT
                        hour,
                        COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                        SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                        SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions
                    FROM events
                    WHERE {where_clause}
                    GROUP BY hour
                    """,
                    (*INTERACTION_EVENTS, *params),
                ).fetchall()
                by_hour = {int(r["hour"]): dict(r) for r in rows}
                return [
                    {
                        "hour": h,
                        "label": f"{h:02d}:00",
                        "uv": int(by_hour[h]["uv"] or 0) if h in by_hour else 0,
                        "pv": int(by_hour[h]["pv"] or 0) if h in by_hour else 0,
                        "interactions": int(by_hour[h]["interactions"] or 0) if h in by_hour else 0,
                    }
                    for h in range(24)
                ]

            hourly_today = hourly_query("date = ?", (today_str,))
            hourly_range = hourly_query("date >= ?", (start_str,))

            # 完整日历热力图数据（近 365 天内所有有记录的日期，轻量返回供前端渲染任意月份日历）
            cal_start_str = (now - timedelta(days=364)).strftime("%Y-%m-%d")
            cal_rows = conn.execute(
                f"""
                SELECT
                    date,
                    COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                    SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                    SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions,
                    COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id END) AS sessions
                FROM events
                WHERE date >= ?
                GROUP BY date
                ORDER BY date ASC
                """,
                (*INTERACTION_EVENTS, cal_start_str),
            ).fetchall()
            calendar_days = [
                {
                    "date": r["date"],
                    "uv": int(r["uv"] or 0),
                    "pv": int(r["pv"] or 0),
                    "interactions": int(r["interactions"] or 0),
                    "sessions": int(r["sessions"] or 0),
                }
                for r in cal_rows
            ]

            # 近 90 天按日分时明细（仅返回有数据的时段，便于前端即时切换任意一天的 24 小时分布）
            hourly90_start_str = (now - timedelta(days=89)).strftime("%Y-%m-%d")
            hourly_by_date_rows = conn.execute(
                f"""
                SELECT
                    date,
                    hour,
                    COUNT(DISTINCT CASE WHEN event_type != 'page_leave' THEN visitor_id END) AS uv,
                    SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS pv,
                    SUM(CASE WHEN event_type IN ({interaction_placeholders}) THEN 1 ELSE 0 END) AS interactions
                FROM events
                WHERE date >= ?
                GROUP BY date, hour
                ORDER BY date ASC, hour ASC
                """,
                (*INTERACTION_EVENTS, hourly90_start_str),
            ).fetchall()
            hourly_by_date: dict[str, list[list[int]]] = {}
            for r in hourly_by_date_rows:
                d_key = r["date"]
                uv_v = int(r["uv"] or 0)
                pv_v = int(r["pv"] or 0)
                inter_v = int(r["interactions"] or 0)
                if uv_v or pv_v or inter_v:
                    hourly_by_date.setdefault(d_key, []).append([int(r["hour"]), uv_v, pv_v, inter_v])

            # 热门查看充电桩（包含扫码与实拍图次数）
            pile_rows = conn.execute(
                """
                SELECT
                    target AS name,
                    SUM(CASE WHEN event_type = 'pile_view' THEN 1 ELSE 0 END) AS views,
                    SUM(CASE WHEN event_type IN ('qr_open', 'weapp_click') THEN 1 ELSE 0 END) AS qr_count,
                    SUM(CASE WHEN event_type = 'photo_open' THEN 1 ELSE 0 END) AS photo_count,
                    MAX(meta) AS sample_meta
                FROM events
                WHERE date >= ? AND event_type IN ('pile_view', 'qr_open', 'photo_open', 'weapp_click') AND target != ''
                GROUP BY target
                ORDER BY (views + qr_count + photo_count) DESC
                LIMIT 10
                """,
                (start_str,),
            ).fetchall()
            top_piles = []
            for r in pile_rows:
                station_name = ""
                try:
                    meta_obj = json.loads(r["sample_meta"] or "{}")
                    station_name = str(meta_obj.get("station") or "")
                except Exception:
                    station_name = ""
                top_piles.append(
                    {
                        "name": r["name"],
                        "station": station_name,
                        "views": int(r["views"] or 0),
                        "qrCount": int(r["qr_count"] or 0),
                        "photoCount": int(r["photo_count"] or 0),
                        "total": int((r["views"] or 0) + (r["qr_count"] or 0) + (r["photo_count"] or 0)),
                    }
                )

            # 热门切换点位
            station_rows = conn.execute(
                """
                SELECT target AS name, COUNT(*) AS count
                FROM events
                WHERE date >= ? AND event_type = 'station_view' AND target != ''
                GROUP BY target
                ORDER BY count DESC
                LIMIT 10
                """,
                (start_str,),
            ).fetchall()
            top_stations = [{"name": r["name"], "count": int(r["count"])} for r in station_rows]

            # 功能交互分布
            event_rows = conn.execute(
                f"""
                SELECT event_type, COUNT(*) AS count
                FROM events
                WHERE date >= ? AND event_type IN ({interaction_placeholders})
                GROUP BY event_type
                ORDER BY count DESC
                """,
                (start_str, *INTERACTION_EVENTS),
            ).fetchall()
            event_breakdown = [
                {
                    "type": r["event_type"],
                    "label": EVENT_LABELS.get(r["event_type"], r["event_type"]),
                    "count": int(r["count"]),
                }
                for r in event_rows
            ]

            # 入口渠道（/guest/ vs /）
            entry_rows = conn.execute(
                """
                SELECT entry, COUNT(DISTINCT visitor_id) AS uv, COUNT(*) AS pv
                FROM events
                WHERE date >= ? AND event_type = 'page_view'
                GROUP BY entry
                ORDER BY pv DESC
                """,
                (start_str,),
            ).fetchall()
            entries = [
                {"name": r["entry"], "uv": int(r["uv"]), "pv": int(r["pv"])}
                for r in entry_rows
            ]

            # 终端与浏览器
            device_rows = conn.execute(
                """
                SELECT device_type, COUNT(DISTINCT visitor_id) AS uv, COUNT(*) AS pv
                FROM events
                WHERE date >= ? AND event_type = 'page_view' AND device_type != 'unknown'
                GROUP BY device_type
                ORDER BY uv DESC
                """,
                (start_str,),
            ).fetchall()
            devices = [
                {
                    "key": r["device_type"],
                    "label": DEVICE_LABELS.get(r["device_type"], r["device_type"]),
                    "uv": int(r["uv"]),
                    "pv": int(r["pv"]),
                }
                for r in device_rows
            ]

            browser_rows = conn.execute(
                """
                SELECT browser, COUNT(DISTINCT visitor_id) AS uv, COUNT(*) AS pv
                FROM events
                WHERE date >= ? AND event_type = 'page_view' AND browser != '历史日志'
                GROUP BY browser
                ORDER BY uv DESC
                LIMIT 6
                """,
                (start_str,),
            ).fetchall()
            browsers = [
                {"name": r["browser"], "uv": int(r["uv"]), "pv": int(r["pv"])}
                for r in browser_rows
            ]

            # 最近 25 条有效记录
            recent_rows = conn.execute(
                """
                SELECT id, ts, event_type, target, entry, device_type, os_name, browser
                FROM events
                WHERE event_type NOT IN ('heartbeat', 'page_leave')
                ORDER BY ts DESC, id DESC
                LIMIT 25
                """
            ).fetchall()
            recent_events = []
            for r in recent_rows:
                dt = datetime.fromtimestamp(int(r["ts"]), TZ)
                recent_events.append(
                    {
                        "id": int(r["id"]),
                        "time": dt.strftime("%m-%d %H:%M:%S"),
                        "type": r["event_type"],
                        "label": EVENT_LABELS.get(r["event_type"], r["event_type"]),
                        "target": r["target"] or "—",
                        "entry": r["entry"],
                        "device": DEVICE_LABELS.get(r["device_type"], r["device_type"]),
                        "os": r["os_name"],
                        "browser": r["browser"],
                    }
                )

        return {
            "generatedAt": now.strftime("%Y-%m-%d %H:%M:%S"),
            "today": today_str,
            "days": days,
            "summary": {
                "onlineNow": int(online_now or 0),
                "todayUv": today_m["uv"],
                "todayPv": today_m["pv"],
                "todayInteractions": today_m["interactions"],
                "todaySessions": today_m["sessions"],
                "yesterdayUv": yesterday_m["uv"],
                "yesterdayPv": yesterday_m["pv"],
                "yesterdayInteractions": yesterday_m["interactions"],
                "rangeUv": int(range_row["uv"] or 0),
                "rangePv": int(range_row["pv"] or 0),
                "rangeInteractions": int(range_row["interactions"] or 0),
                "rangeSessions": int(range_row["sessions"] or 0),
                "totalUv": int(total_row["uv"] or 0),
                "totalPv": int(total_row["pv"] or 0),
                "totalInteractions": int(total_row["interactions"] or 0),
                "avgDurationSec": avg_duration_sec,
            },
            "daily": daily,
            "calendarDays": calendar_days,
            "hourlyByDate": hourly_by_date,
            "hourlyToday": hourly_today,
            "hourlyRange": hourly_range,
            "topPiles": top_piles,
            "topStations": top_stations,
            "eventBreakdown": event_breakdown,
            "entries": entries,
            "devices": devices,
            "browsers": browsers,
            "recentEvents": recent_events,
        }

    def export_csv(self, days: int = 30) -> bytes:
        stats = self.get_dashboard_stats(days=days)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["日期", "独立访客(UV)", "页面浏览(PV)", "功能交互次数", "访问会话数"])
        for row in stats["daily"]:
            writer.writerow([row["date"], row["uv"], row["pv"], row["interactions"], row["sessions"]])
        return ("\ufeff" + buf.getvalue()).encode("utf-8")


def _client_ip(handler: Any) -> str:
    forwarded = handler.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()
    real_ip = handler.headers.get("X-Real-IP")
    if real_ip:
        return real_ip.strip()
    return handler.client_address[0] if getattr(handler, "client_address", None) else "unknown"


def handle_track_request(handler: Any, store: AnalyticsStore) -> None:
    try:
        length = int(handler.headers.get("Content-Length") or "0")
    except ValueError:
        handler.send_json({"ok": False, "error": "bad_length"}, status=400)
        return
    if length <= 0 or length > 16384:
        handler.send_json({"ok": False, "error": "invalid_payload"}, status=400)
        return
    raw = handler.rfile.read(length)
    try:
        body = json.loads(raw.decode("utf-8"))
        if not isinstance(body, dict):
            raise ValueError("not dict")
    except Exception:
        handler.send_json({"ok": False, "error": "invalid_json"}, status=400)
        return

    event_type = sanitize_text(body.get("type"), 32)
    if event_type not in ALLOWED_EVENTS:
        handler.send_json({"ok": False, "error": "invalid_event"}, status=400)
        return

    now = now_bj()
    date_str = now.strftime("%Y-%m-%d")
    ua = handler.headers.get("User-Agent") or ""
    ip = _client_ip(handler)
    ip_hash = hashlib.sha256(f"{date_str}|{ip}".encode("utf-8")).hexdigest()[:16]

    visitor_id = sanitize_text(body.get("visitorId"), 64)
    if not visitor_id:
        visitor_id = f"anon-{hashlib.sha256(f'{date_str}|{ip}|{ua}'.encode('utf-8')).hexdigest()[:16]}"
    session_id = sanitize_text(body.get("sessionId"), 64) or f"sess-{visitor_id}"
    target = sanitize_text(body.get("target"), 100)
    path = sanitize_text(body.get("path") or "/", 120) or "/"

    entry_hdr = (handler.headers.get("X-Hnu-Entry") or "").strip().lower()
    if entry_hdr == "guest" or path.startswith("/guest"):
        entry = "访客入口 /guest/"
    elif entry_hdr == "auth":
        entry = "内部入口 /"
    else:
        entry = "主入口 /"

    raw_meta = body.get("meta")
    clean_meta: dict[str, Any] = {}
    if isinstance(raw_meta, dict):
        for k, v in list(raw_meta.items())[:10]:
            key = sanitize_text(k, 32)
            if not key:
                continue
            if isinstance(v, (bool, int, float)):
                clean_meta[key] = v
            elif v is not None:
                clean_meta[key] = sanitize_text(v, 80)

    device_type, os_name, browser = parse_user_agent(ua)
    referrer = clean_referrer(
        sanitize_text(body.get("referrer"), 240),
        handler.headers.get("Host") or "",
    )

    store.record_event(
        {
            "ts": int(now.timestamp()),
            "date": date_str,
            "hour": now.hour,
            "visitor_id": visitor_id,
            "session_id": session_id,
            "event_type": event_type,
            "target": target,
            "meta": json.dumps(clean_meta, ensure_ascii=False),
            "entry": entry,
            "device_type": device_type,
            "os_name": os_name,
            "browser": browser,
            "referrer": referrer,
            "path": path,
            "ip_hash": ip_hash,
        }
    )
    handler.send_json({"ok": True}, status=200)


def handle_admin_stats(handler: Any, store: AnalyticsStore, params: dict[str, list[str]]) -> None:
    try:
        days = int((params.get("days") or ["14"])[0])
    except ValueError:
        days = 14
    payload = store.get_dashboard_stats(days=days)
    handler.send_json(payload, status=200)


def handle_admin_export(handler: Any, store: AnalyticsStore, params: dict[str, list[str]]) -> None:
    try:
        days = int((params.get("days") or ["30"])[0])
    except ValueError:
        days = 30
    days = max(1, min(90, days))
    csv_bytes = store.export_csv(days=days)
    filename = f"hnu-charge-stats-{days}d.csv"
    handler.send_response(200)
    handler.send_header("Content-Type", "text/csv; charset=utf-8")
    handler.send_header("Content-Length", str(len(csv_bytes)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Content-Disposition", f'attachment; filename="{filename}"')
    handler.end_headers()
    handler.wfile.write(csv_bytes)


SESSION_COOKIE_NAME = "hnu_admin_sess"
SESSION_TTL_SECONDS = 30 * 24 * 3600


class AdminSessionAuth:
    """HMAC-SHA256 signed HttpOnly session cookie issued after Caddy Basic Auth."""

    def __init__(self, secret_path: Path) -> None:
        self.secret_path = secret_path
        self._lock = threading.Lock()
        self._secret = self._load_or_create_secret()

    def _load_or_create_secret(self) -> str:
        import secrets as _secrets
        with self._lock:
            self.secret_path.parent.mkdir(parents=True, exist_ok=True)
            if self.secret_path.is_file():
                existing = self.secret_path.read_text(encoding="utf-8").strip()
                if len(existing) >= 32:
                    return existing
            secret = _secrets.token_hex(32)
            self.secret_path.write_text(secret + "\n", encoding="utf-8")
            try:
                self.secret_path.chmod(0o600)
            except OSError:
                pass
            return secret

    def create_token(self) -> str:
        import hmac as _hmac
        import secrets as _secrets
        import time as _time
        exp = int(_time.time()) + SESSION_TTL_SECONDS
        nonce = _secrets.token_hex(12)
        body = f"{exp}.{nonce}"
        sig = _hmac.new(self._secret.encode("utf-8"), body.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{body}.{sig}"

    def verify_token(self, token: str | None) -> bool:
        import hmac as _hmac
        import time as _time
        if not token:
            return False
        parts = token.split(".")
        if len(parts) != 3:
            return False
        exp_str, nonce, sig = parts
        if not exp_str.isdigit() or not nonce:
            return False
        if int(exp_str) < int(_time.time()):
            return False
        body = f"{exp_str}.{nonce}"
        expected = _hmac.new(self._secret.encode("utf-8"), body.encode("utf-8"), hashlib.sha256).hexdigest()
        return _hmac.compare_digest(sig, expected)

    @staticmethod
    def _is_https(handler: Any) -> bool:
        proto = (handler.headers.get("X-Forwarded-Proto") or "").strip().lower()
        return proto == "https"

    def issue_cookie_header(self, handler: Any) -> str:
        token = self.create_token()
        secure = "; Secure" if self._is_https(handler) else ""
        return f"{SESSION_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL_SECONDS}{secure}"

    def clear_cookie_header(self, handler: Any) -> str:
        secure = "; Secure" if self._is_https(handler) else ""
        return f"{SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure}"

    def verify_request(self, handler: Any) -> bool:
        from http import cookies as _cookies
        raw = handler.headers.get("Cookie")
        if not raw:
            return False
        jar = _cookies.SimpleCookie()
        try:
            jar.load(raw)
        except Exception:
            return False
        morsel = jar.get(SESSION_COOKIE_NAME)
        return self.verify_token(morsel.value if morsel else None)
