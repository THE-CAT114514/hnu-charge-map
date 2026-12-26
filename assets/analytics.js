(function () {
  "use strict";

  const TRACK_ENDPOINT = "api/track";
  const VISITOR_KEY = "hnu_charge_visitor_id";
  const SESSION_KEY = "hnu_charge_session_id";
  const HEARTBEAT_MS = 30000;
  const MAX_HEARTBEATS = 60;

  function canTrack() {
    return window.location.protocol === "http:" || window.location.protocol === "https:";
  }

  function randomId(prefix) {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return `${prefix}_${window.crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function getOrCreate(storage, key, prefix) {
    try {
      let value = storage.getItem(key);
      if (!value) {
        value = randomId(prefix);
        storage.setItem(key, value);
      }
      return value;
    } catch (_err) {
      return randomId(prefix);
    }
  }

  const visitorId = getOrCreate(window.localStorage, VISITOR_KEY, "v");
  const sessionId = getOrCreate(window.sessionStorage, SESSION_KEY, "s");
  let backendAvailable = canTrack();
  let heartbeatCount = 0;
  let heartbeatTimer = null;

  function send(type, target, meta, useBeacon) {
    if (!backendAvailable || !type) return;

    const payload = JSON.stringify({
      type,
      target: target == null ? "" : String(target).slice(0, 100),
      meta: meta && typeof meta === "object" ? meta : {},
      visitorId,
      sessionId,
      path: window.location.pathname || "/",
      referrer: document.referrer || ""
    });

    if (useBeacon && navigator.sendBeacon) {
      try {
        const blob = new Blob([payload], { type: "application/json" });
        navigator.sendBeacon(TRACK_ENDPOINT, blob);
        return;
      } catch (_err) {
        // fallback to fetch
      }
    }

    try {
      fetch(TRACK_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: Boolean(useBeacon)
      })
        .then((res) => {
          if (res.status === 404 || res.status === 405) {
            backendAvailable = false;
            stopHeartbeat();
          }
        })
        .catch(() => {});
    } catch (_err) {}
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    if (!backendAvailable) return;
    heartbeatTimer = window.setInterval(() => {
      if (document.hidden || !backendAvailable) return;
      heartbeatCount += 1;
      if (heartbeatCount > MAX_HEARTBEATS) {
        stopHeartbeat();
        return;
      }
      send("heartbeat", "", {}, false);
    }, HEARTBEAT_MS);
  }

  function init() {
    if (!backendAvailable) return;
    send("page_view", document.title || "海大充电地图", {
      screen: `${window.screen.width}x${window.screen.height}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`
    }, false);
    startHeartbeat();

    window.addEventListener("pagehide", () => {
      send("page_leave", "", {}, true);
    });
  }

  window.ChargeAnalytics = {
    track(type, target, meta) {
      send(type, target, meta, false);
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
}());
