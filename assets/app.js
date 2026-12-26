(function () {
  "use strict";

  const DATA = window.HNU_CHARGE_DATA;
  const CONFIG = window.HNU_MAP_CONFIG;
  const IS_GUEST = window.location.pathname === "/guest" || window.location.pathname.startsWith("/guest/");
  const IS_WECHAT = /MicroMessenger/i.test(window.navigator.userAgent || "");
  const readPreference = (key, fallback) => {
    try {
      const value = window.localStorage.getItem(key);
      return value == null ? fallback : value;
    } catch (error) {
      return fallback;
    }
  };
  const state = {
    selectedStationId: null,
    selectedPileId: null,
    live: null,
    liveError: null,
    showDurations: !IS_GUEST && readPreference("hnu-show-durations", "1") !== "0",
    map: null,
    pileLayer: null,
    pileLayerStationId: null,
    pileMarkers: null,
    pin: null,
    refreshTimer: null
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const PLUG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v4M15 3v4M7 7h10v3a5 5 0 0 1-10 0V7Zm5 8v6"/></svg>';
  const QR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2M20 14h1"/></svg>';

  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);

  const snapshotFormatter = new Intl.DateTimeFormat(CONFIG.dateLocale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: CONFIG.timeZone
  });

  function formatSnapshot(iso) {
    if (!iso) return "时间未知";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "时间未知";
    return snapshotFormatter.format(date);
  }

  function getStation(id) {
    return DATA.stations.find((station) => station.id === id);
  }

  function getSelectedStation() {
    return getStation(state.selectedStationId) || DATA.stations[0];
  }

  function getSelectedPile(station) {
    return station.piles.find((pile) => pile.id === state.selectedPileId) || station.piles[0];
  }

  function getPileSlots(pile) {
    if (Array.isArray(pile.slots) && pile.slots.length) return pile.slots;
    if (Array.isArray(pile.snapshotPorts) && pile.snapshotPorts.length) return pile.snapshotPorts;
    return [];
  }

  function pileHasStatus(pile) {
    return getPileSlots(pile).length > 0;
  }

  function stationHasStatus(station) {
    return station.piles.some(pileHasStatus);
  }

  function slotBusySeconds(slot) {
    if (!slot || !slot.busySince) return null;
    const since = new Date(slot.busySince).getTime();
    if (!Number.isFinite(since)) return null;
    return Math.max(0, Math.floor((Date.now() - since) / 1000));
  }

  function slotBusyExact(slot) {
    return slot.busyExact !== false;
  }

  function formatDurationCompact(seconds) {
    if (seconds == null) return "";
    const totalMinutes = Math.floor(seconds / 60);
    if (totalMinutes < 60) return `${totalMinutes}分`;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours < 24) return minutes ? `${hours}h${String(minutes).padStart(2, "0")}` : `${hours}h`;
    return `${Math.floor(hours / 24)}天${hours % 24}h`;
  }

  function formatDurationLong(seconds) {
    if (seconds == null) return "";
    const totalMinutes = Math.floor(seconds / 60);
    if (totalMinutes < 60) return `${totalMinutes} 分钟`;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours < 24) return minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
    return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
  }

  function portDurationList(pile) {
    const slots = getPileSlots(pile);
    if (!slots.length) {
      return `<section class="duration-summary"><h3>${escapeHtml(pile.label)} · 各接口占用时长</h3><p class="duration-summary__empty">暂无接口数据</p></section>`;
    }
    const items = slots.map((slot) => {
      const free = slotIsFree(slot);
      const seconds = free ? null : slotBusySeconds(slot);
      const exact = slotBusyExact(slot);
      const value = free ? "空闲" : (seconds != null ? `${exact ? "" : "≥ "}${formatDurationLong(seconds)}` : "占用中");
      const tone = free ? "is-free" : (seconds != null ? "is-busy" : "is-unknown");
      const abnormal = Boolean(slot.abnormal);
      const abnormalTitle = slot.abnormalReason === "stuck"
        ? "该接口自本站开始监测起一直处于占用/不可用状态，可能未在使用或设备异常"
        : "该接口近期多次短时占用后恢复空闲，可能接触不良";
      const title = abnormal
        ? ` title="${abnormalTitle}"`
        : (!free && seconds != null && !exact ? ' title="本站开始监测时该接口已在占用（或中间缺过数据），实际开始时间未知"' : "");
      return `<li class="${tone}${abnormal ? " is-abnormal" : ""}"${title}><span>${slot.slotId} 号口${abnormal ? ' <em class="abnormal-tag">异常</em>' : ""}</span><strong>${value}</strong></li>`;
    }).join("");
    return `<section class="duration-summary"><h3>${escapeHtml(pile.label)} · 各接口占用时长</h3><ul>${items}</ul><p class="duration-summary__note">从本站首次监测到占用开始计时；带 ≥ 的接口在监测开始前就已占用（或中间缺过数据），实际开始时间未知。连续占用超过 24 小时的未验证接口会标记为异常。</p></section>`;
  }

  function getPileTotal(pile) {
    return pile.liveTotalPorts || pile.totalPorts || getPileSlots(pile).length;
  }

  function slotIsFree(slot) {
    return Number(slot.status) === CONFIG.freeSlotStatus;
  }

  function getPileAvailable(pile) {
    return getPileSlots(pile).filter(slotIsFree).length;
  }

  function getStationAvailable(station) {
    return station.piles.reduce((sum, pile) => sum + getPileAvailable(pile), 0);
  }

  function getStationTotal(station) {
    return station.piles.reduce((sum, pile) => sum + getPileTotal(pile), 0);
  }

  function getStationState(station) {
    if (!stationHasStatus(station)) return { tone: "unknown", label: "状态未知", color: "var(--muted)" };
    const available = getStationAvailable(station);
    if (available === 0) return { tone: "full", label: "0 空闲", color: "var(--red)" };
    if (available <= 2) return { tone: "low", label: `仅剩 ${available}`, color: "var(--amber)" };
    return { tone: "available", label: `${available} 空闲`, color: "var(--green-500)" };
  }

  function statusDotClass(tone) {
    if (tone === "unknown") return "unknown";
    if (tone === "full") return "full";
    if (tone === "low") return "pending";
    return "available";
  }

  function tagClass(tone) {
    if (tone === "unknown") return "tag--unknown";
    if (tone === "full") return "tag--danger";
    if (tone === "low") return "tag--pending";
    return "tag--available";
  }

  function liveIsFresh() {
    if (!state.live || state.live.stale || state.live.ok === false) return false;
    const updated = new Date(state.live.updatedAt).getTime();
    return Number.isFinite(updated) && Date.now() - updated < CONFIG.staleAfterMs;
  }

  function getMode() {
    if (liveIsFresh()) return "live";
    if (state.live) return "stale";
    return "snapshot";
  }

  function getStatusTime() {
    return state.live && state.live.updatedAt ? state.live.updatedAt : DATA.snapshotAt;
  }

  function modeTag() {
    const mode = getMode();
    if (mode === "live") return '<span class="tag tag--live">实时</span>';
    if (mode === "stale") return '<span class="tag tag--stale">已过期</span>';
    return '<span class="tag tag--snapshot">截图快照</span>';
  }

  function qrUrl(code) {
    return `https://union.zhumanggroup.com/pile?id=${encodeURIComponent(code)}`;
  }

  function qrImageUrl(code) {
    return `api/qr?code=${encodeURIComponent(code)}`;
  }

  const PILE_PHOTO_STATION_ID = "first-field";

  function supportsPilePhoto(station) {
    return Boolean(station && station.id === PILE_PHOTO_STATION_ID);
  }

  function pilePhotoUrl(code) {
    return `api/pile-photo?code=${encodeURIComponent(code)}`;
  }

  function renderSnapshotCard() {
    const card = $("#snapshotCard");
    const station = getSelectedStation();
    if (!card || !station) return;

    const hasData = stationHasStatus(station);
    const available = getStationAvailable(station);
    const total = getStationTotal(station);
    const status = getStationState(station);
    const pileCount = station.piles.length;
    const freePercent = total ? (available / total) * 100 : 0;

    card.style.setProperty("--status-color", status.color);
    card.innerHTML = `
      <div class="snapshot-card__head">
        <span class="status-dot status-dot--${statusDotClass(status.tone)}"></span>
        <span class="snapshot-card__name">${escapeHtml(station.name)}</span>
        ${modeTag()}
      </div>
      <div class="snapshot-card__metric">
        <strong>${hasData ? available : "—"}</strong><span>/ ${total} 空闲</span>
      </div>
      <div class="snapshot-card__meta">
        <span>${pileCount} 台桩</span>
        <span>${hasData ? formatSnapshot(getStatusTime()) : "暂无数据"}</span>
        <span>${total} 个充电口</span>
      </div>
      <div class="availability-bar" aria-hidden="true"><span style="width:${hasData ? freePercent : 0}%"></span></div>
      <p class="snapshot-card__note">${hasData
        ? (available === 0
          ? `${total} 个充电口全部显示“不可用”`
          : `${available} 个空闲，${total - available} 个不可用`)
        : "该点位还没有采集到端口状态，接口连通后自动更新"}</p>
    `;
  }

  function renderStationList() {
    const list = $("#stationList");
    if (!list) return;

    list.innerHTML = DATA.stations.map((station) => {
      const status = getStationState(station);
      const available = getStationAvailable(station);
      const total = getStationTotal(station);
      const active = station.id === state.selectedStationId;
      const levels = station.piles.reduce((acc, pile) => {
        const level = pileLevel(pile);
        acc[level] = (acc[level] || 0) + 1;
        return acc;
      }, {});
      const stripLabel = `桩位状态：${levels.empty || 0} 台无空闲，${levels.low || 0} 台仅少量空闲，${levels.ok || 0} 台有空闲${levels.unknown ? `，${levels.unknown} 台暂无数据` : ""}`;
      const pileStrip = station.piles.length
        ? `<span class="station-card__piles" role="img" aria-label="${stripLabel}">${station.piles.map((pile) => `<i class="station-card__pile station-card__pile--${pileLevel(pile)}"></i>`).join("")}</span>`
        : "";
      const knownCount = station.piles.filter(pileHasStatus).length;
      const emptyCount = levels.empty || 0;
      const lowCount = levels.low || 0;
      const tension = !knownCount
        ? null
        : emptyCount > knownCount / 2
          ? { tone: "high", label: "多数无空闲" }
          : emptyCount + lowCount > knownCount / 2
            ? { tone: "low", label: "多数紧张" }
            : null;
      const tensionTag = tension
        ? `<span class="station-card__tension station-card__tension--${tension.tone}">${tension.label}</span>`
        : "";
      return `
        <button class="station-card ${active ? "is-active" : ""}" type="button"
          data-station-id="${escapeHtml(station.id)}" aria-pressed="${active}">
          <span class="status-dot status-dot--${statusDotClass(status.tone)} station-card__status"></span>
          <span class="station-card__main">
            <span class="station-card__title">
              <span class="station-card__name">${escapeHtml(station.name)}</span>
              ${tensionTag}
            </span>
            <span class="station-card__meta">${station.piles.length} 台桩 · ${total} 个充电口</span>
            ${pileStrip}
          </span>
          <span class="station-card__metric" style="--metric-color:${status.color}">
            <strong>${stationHasStatus(station) ? available : "—"}</strong><span>/${total}</span>
          </span>
        </button>
      `;
    }).join("");
  }

  function buildPortsPanelInner(station, pile) {
    const pileAvailable = getPileAvailable(pile);
    const pileTotal = getPileTotal(pile);
    const mode = getMode();
    const showDurations = !IS_GUEST && state.showDurations;
    const portSlots = getPileSlots(pile);
    const ports = portSlots.map((slot) => {
      const free = slotIsFree(slot);
      const abnormal = Boolean(slot.abnormal);
      const seconds = !free ? slotBusySeconds(slot) : null;
      const exact = slotBusyExact(slot);
      const compact = seconds != null ? `${exact ? "" : "≥"}${formatDurationCompact(seconds)}` : "";
      const label = free ? "空闲" : (showDurations && seconds != null ? compact : "不可用");
      const durationText = seconds == null ? "" : (exact
        ? `已占用 ${formatDurationLong(seconds)}`
        : `已占用至少 ${formatDurationLong(seconds)}（早于本站监测，实际开始时间未知）`);
      const abnormalText = slot.abnormalReason === "stuck"
        ? "该接口长时间处于占用/不可用状态，可能未在使用或设备异常"
        : "该接口近期多次短时占用后恢复空闲，可能接触不良";
      const title = abnormal
        ? ` title="${abnormalText}${durationText ? `；当前${durationText}` : ""}"`
        : (durationText ? ` title="${durationText}"` : "");
      return `
        <div class="port${free ? " port--free" : ""}${abnormal ? " port--abnormal" : ""}" aria-label="充电口 ${slot.slotId}，${free ? "空闲" : label}${abnormal ? "，异常" : ""}"${title}>
          ${abnormal ? '<span class="port__flag">异常</span>' : ""}
          <span class="port__icon">${PLUG_ICON}</span>
          <span class="port__num">${slot.slotId}</span>
          <span class="port__label">${label}</span>
        </div>
      `;
    }).join("");

    const note = !pileHasStatus(pile)
      ? "该点位还没有采集到端口状态；接口连通后会自动填充。"
      : mode === "snapshot"
        ? `截图里 ${pileTotal} 个口均为灰色“不可用”，未区分占用或故障；页面不替小程序推断。`
        : `接口返回 ${pileTotal} 个口：${pileAvailable} 个空闲，${pileTotal - pileAvailable} 个不可用。`;

    return `
${IS_GUEST ? "" : `
        <div class="duration-toggle">
          <div class="duration-toggle__copy">
            <span class="duration-toggle__label">显示已占用时长</span>
            <span class="duration-toggle__hint">从首次监测到占用开始计时，带 ≥ 为下限</span>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${state.showDurations}" aria-label="显示已占用时长" data-action="toggle-durations">
            <span class="switch__thumb"></span>
          </button>
        </div>`}

        <div class="ports-head">
          <h3>${escapeHtml(pile.code)} 端口状态</h3>
          <div class="legend" aria-hidden="true">
            <span class="legend__item"><i class="legend__swatch legend__swatch--free"></i>空闲</span>
            <span class="legend__item"><i class="legend__swatch"></i>不可用</span>
            <span class="legend__item"><i class="legend__swatch legend__swatch--abnormal"></i>异常</span>
          </div>
        </div>

        <div class="port-grid">${ports || '<p class="port-empty">暂无端口数据，接口连通后自动更新</p>'}</div>

        ${showDurations ? portDurationList(pile) : ""}

        <p class="detail-note">${note}</p>

        <div class="pile-ports__actions">
          <button class="button button--primary pile-qr-btn" type="button" data-action="open-qr">
            ${QR_ICON}
            <span>${supportsPilePhoto(station) ? "小程序跳转及位置参考图" : "小程序跳转"} · ${escapeHtml(pile.label)}（${escapeHtml(pile.code)}）</span>
          </button>
        </div>
    `;
  }

  function renderDetail() {
    const detail = $("#detail");
    const station = getSelectedStation();
    if (!detail || !station) return;

    const pile = getSelectedPile(station);
    const stationAvailable = getStationAvailable(station);
    const stationTotal = getStationTotal(station);
    const status = getStationState(station);
    const pileTotal = getPileTotal(pile);
    const time = formatSnapshot(getStatusTime());

    const pileButton = (item) => {
      const active = item.id === pile.id;
      const available = getPileAvailable(item);
      const total = getPileTotal(item);
      const hasStatus = pileHasStatus(item);
      const level = pileLevel(item);
      const count = hasStatus ? `${available} / ${total}` : `— / ${total}`;
      const title = `${escapeHtml(item.label)} · ${hasStatus ? `${available} / ${total} 空闲` : "状态未知"}`;
      return `
        <button class="pile-tab pile-tab--${level} ${active ? "is-active" : ""}" type="button"
          data-pile-id="${escapeHtml(item.id)}" aria-pressed="${active}" title="${title}">
          <span class="pile-tab__name">${escapeHtml(item.label)}</span>
          <span class="pile-tab__meta">${escapeHtml(item.code)} · <strong class="pile-tab__count">${count}</strong></span>
        </button>
      `;
    };

    const portsPanel = `<div class="pile-ports">${buildPortsPanelInner(station, pile)}</div>`;

    const pileRows = [];
    for (let index = 0; index < station.piles.length; index += 2) {
      pileRows.push(station.piles.slice(index, index + 2));
    }
    const tabs = pileRows.map((row) => {
      const activeRow = row.some((item) => item.id === pile.id);
      return `
        <div class="pile-row">
          ${row.map(pileButton).join("")}
        </div>
        ${activeRow ? portsPanel : ""}
      `;
    }).join("");
    detail.innerHTML = `
      <article class="detail-card" data-station-id="${escapeHtml(station.id)}">
        <div class="detail-head">
          <div>
            <p class="eyebrow">当前点位</p>
            <h2>${escapeHtml(station.name)}</h2>
            <p class="detail-code">${station.piles.length} 台桩 · ${stationTotal} 个充电口</p>
          </div>
          <span class="tag ${tagClass(status.tone)}">${stationHasStatus(station) ? `${stationAvailable} / ${stationTotal} 空闲` : "状态未知"}</span>
        </div>

        <div class="pile-tabs" role="group" aria-label="选择充电桩">${tabs}</div>

        <div class="detail-facts">
          <div><span>当前桩</span><strong data-fact="label">${escapeHtml(pile.label)}</strong></div>
          <div><span>充电口</span><strong data-fact="ports">${pileTotal} 个</strong></div>
          <div><span>最大功率</span><strong data-fact="power">${pile.power}W</strong></div>
          <div><span>状态时间</span><strong>${time}</strong></div>
        </div>

        <div class="detail-actions">
          <button class="button button--primary" type="button" data-action="open-qr">扫码打开小程序</button>
          <button class="button button--secondary" type="button" data-action="refresh">刷新状态</button>
        </div>

        <p class="detail-footnote">${escapeHtml(station.locationNote)}</p>
      </article>
    `;
  }

  function updateSelectedPileInPlace(station, pile, previousPileId) {
    const detail = $("#detail");
    const card = detail && detail.querySelector(".detail-card");
    const portsPanel = detail && detail.querySelector(".pile-ports");
    if (!card || !portsPanel || card.dataset.stationId !== station.id) {
      renderDetail();
      return;
    }

    if (previousPileId) {
      const prevBtn = card.querySelector(`.pile-tab[data-pile-id="${previousPileId}"]`);
      if (prevBtn) {
        prevBtn.classList.remove("is-active");
        prevBtn.setAttribute("aria-pressed", "false");
      }
    }
    const nextBtn = card.querySelector(`.pile-tab[data-pile-id="${pile.id}"]`);
    if (nextBtn) {
      nextBtn.classList.add("is-active");
      nextBtn.setAttribute("aria-pressed", "true");
      const targetRow = nextBtn.closest(".pile-row");
      if (targetRow && portsPanel.previousElementSibling !== targetRow) {
        targetRow.after(portsPanel);
      }
    }

    portsPanel.innerHTML = buildPortsPanelInner(station, pile);

    const factLabel = card.querySelector('[data-fact="label"]');
    const factPorts = card.querySelector('[data-fact="ports"]');
    const factPower = card.querySelector('[data-fact="power"]');
    if (factLabel) factLabel.textContent = pile.label;
    if (factPorts) factPorts.textContent = `${getPileTotal(pile)} 个`;
    if (factPower) factPower.textContent = `${pile.power}W`;
  }

  function pileLevel(pile) {
    if (!pileHasStatus(pile)) return "unknown";
    const available = getPileAvailable(pile);
    if (available === 0) return "empty";
    if (available <= 2) return "low";
    return "ok";
  }

  function pileColor(pile) {
    const level = pileLevel(pile);
    if (level === "empty") return "#c84b3a";
    if (level === "low") return "#c58a2b";
    if (level === "ok") return "#16a36f";
    return "#9aa5a0";
  }

  function buildPileLayer(station) {
    const piles = station.piles.filter((pile) => Number.isFinite(pile.lat) && Number.isFinite(pile.lng));
    state.pileMarkers = new Map();
    if (!piles.length) return null;
    const layer = L.featureGroup();
    if (piles.length > 1) {
      layer.addLayer(L.polyline(piles.map((pile) => [pile.lat, pile.lng]), {
        color: "#0f6b4f",
        weight: 2,
        opacity: 0.45,
        dashArray: "5 6",
        interactive: false
      }));
    }
    piles.forEach((pile) => {
      const available = getPileAvailable(pile);
      const selected = pile.id === state.selectedPileId;
      const dot = L.circleMarker([pile.lat, pile.lng], {
        radius: selected ? 7.5 : 5.5,
        color: selected ? "#0b3d2e" : "#fffdf7",
        weight: selected ? 2.5 : 2,
        fillColor: pileColor(pile),
        fillOpacity: 1
      });
      dot.bindTooltip(
        `<strong>${escapeHtml(pile.label)} · ${escapeHtml(pile.code)}</strong><br>${pileHasStatus(pile) ? `${available} / ${getPileTotal(pile)} 空闲` : "状态未知"} · GPS 近似`,
        { direction: "top", offset: [0, -6], opacity: 1 }
      );
      dot.on("click", () => selectPile(pile));
      state.pileMarkers.set(pile.id, dot);
      layer.addLayer(dot);
    });
    return layer;
  }

  function updatePileLayer(station) {
    if (!state.map) return;
    if (state.pileLayer) state.map.removeLayer(state.pileLayer);
    state.pileLayerStationId = station ? station.id : null;
    state.pileLayer = station ? buildPileLayer(station) : null;
    if (state.pileLayer) state.pileLayer.addTo(state.map);
  }

  function updateSelectedPileMarker(station, previousPileId, nextPileId) {
    if (!state.map || !station) return;
    if (state.pileLayerStationId !== station.id || !state.pileMarkers) {
      updatePileLayer(station);
      return;
    }
    if (previousPileId && previousPileId !== nextPileId) {
      const prevDot = state.pileMarkers.get(previousPileId);
      if (prevDot) {
        prevDot.setStyle({ radius: 5.5, color: "#fffdf7", weight: 2 });
      }
    }
    const nextDot = state.pileMarkers.get(nextPileId);
    if (nextDot) {
      nextDot.setStyle({ radius: 7.5, color: "#0b3d2e", weight: 2.5 });
      if (typeof nextDot.bringToFront === "function") nextDot.bringToFront();
    }
  }

  function pilePinIcon(pile) {
    const available = getPileAvailable(pile);
    const status = pileHasStatus(pile) ? `${available} 空闲` : "状态未知";
    return L.divIcon({
      className: "pile-pin-host",
      html: `<span class="pile-pin">
        <span class="pile-pin__body">${escapeHtml(pile.label)} · ${status}</span>
        <span class="pile-pin__tail"></span>
      </span>`,
      iconSize: [180, 58],
      iconAnchor: [90, 58]
    });
  }

  function updatePin(pile) {
    if (!state.map) return;
    if (!pile || !Number.isFinite(pile.lat) || !Number.isFinite(pile.lng)) {
      if (state.pin) {
        state.map.removeLayer(state.pin);
        state.pin = null;
      }
      return;
    }
    if (state.pin) {
      state.pin.setLatLng([pile.lat, pile.lng]);
      state.pin.setIcon(pilePinIcon(pile));
      return;
    }
    state.pin = L.marker([pile.lat, pile.lng], {
      icon: pilePinIcon(pile),
      interactive: false,
      keyboard: false,
      zIndexOffset: 1200
    }).addTo(state.map);
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  let activeLayoutAnimations = [];

  function clearLayoutAnimation() {
    if (!activeLayoutAnimations.length) return;
    activeLayoutAnimations.forEach((anim) => {
      try {
        anim.cancel();
      } catch (error) {
        /* 忽略已结束动画 */
      }
    });
    activeLayoutAnimations = [];
  }

  function captureDetailLayout() {
    if (prefersReducedMotion()) return null;
    const detail = $("#detail");
    if (!detail) return null;
    const panel = detail.querySelector(".pile-ports");
    const rows = [...detail.querySelectorAll(".pile-row")];
    if (!panel || !rows.length) return null;
    return {
      rows: rows.map((row) => ({ element: row, rect: row.getBoundingClientRect() })),
      panel: { element: panel, rect: panel.getBoundingClientRect() }
    };
  }

  function animateDetailLayout(previous) {
    if (!previous || prefersReducedMotion()) return;
    clearLayoutAnimation();
    const viewTop = -120;
    const viewBottom = (window.innerHeight || 900) + 120;
    const targets = [];

    const collect = (element, prevRect) => {
      if (!element.isConnected) return;
      const nextRect = element.getBoundingClientRect();
      const delta = prevRect.top - nextRect.top;
      if (Math.abs(delta) < 1) return;
      const visibleBefore = prevRect.bottom >= viewTop && prevRect.top <= viewBottom;
      const visibleAfter = nextRect.bottom >= viewTop && nextRect.top <= viewBottom;
      if (!visibleBefore && !visibleAfter) return;
      targets.push({ element, delta });
    };

    previous.rows.forEach(({ element, rect }) => collect(element, rect));
    collect(previous.panel.element, previous.panel.rect);
    if (!targets.length) return;

    if (typeof targets[0].element.animate === "function") {
      activeLayoutAnimations = targets.map(({ element, delta }) => {
        const anim = element.animate(
          [
            { transform: `translate3d(0, ${delta}px, 0)` },
            { transform: "translate3d(0, 0, 0)" }
          ],
          {
            duration: 240,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)"
          }
        );
        anim.onfinish = () => {
          activeLayoutAnimations = activeLayoutAnimations.filter((item) => item !== anim);
        };
        return anim;
      });
    }
  }

  function isMapVisible() {
    if (!state.map) return false;
    const container = state.map.getContainer();
    if (!container) return false;
    const rect = container.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < (window.innerHeight || 900);
  }

  let pendingMapFocus = 0;

  function focusPileOnMap(pile) {
    if (!state.map || !pile || !Number.isFinite(pile.lat) || !Number.isFinite(pile.lng)) return;
    if (pendingMapFocus) window.cancelAnimationFrame(pendingMapFocus);
    pendingMapFocus = window.requestAnimationFrame(() => {
      pendingMapFocus = 0;
      if (!state.map || state.selectedPileId !== pile.id) return;
      const targetZoom = Math.min(CONFIG.maxZoom, 19);
      const animate = !prefersReducedMotion() && isMapVisible();
      if (Math.abs(state.map.getZoom() - targetZoom) < 0.01) {
        state.map.panTo([pile.lat, pile.lng], { animate, duration: 0.22, easeLinearity: 0.35 });
      } else {
        state.map.setView([pile.lat, pile.lng], targetZoom, { animate, duration: 0.24 });
      }
    });
  }


  function trackEvent(type, target, meta) {
    if (window.ChargeAnalytics && typeof window.ChargeAnalytics.track === "function") {
      window.ChargeAnalytics.track(type, target, meta);
    }
  }

  function selectPile(pile, zoom = true) {
    if (!pile) return;
    const station = getSelectedStation();
    const previousPileId = state.selectedPileId;
    if (previousPileId === pile.id) {
      if (zoom) focusPileOnMap(pile);
      return;
    }
    const previousLayout = captureDetailLayout();
    state.selectedPileId = pile.id;
    updateSelectedPileInPlace(station, pile, previousPileId);
    animateDetailLayout(previousLayout);
    updateSelectedPileMarker(station, previousPileId, pile.id);
    updatePin(pile);
    if (zoom) focusPileOnMap(pile);
    if (previousPileId && station) {
      trackEvent("pile_view", `${pile.label} (${pile.code})`, { station: station.name, code: pile.code });
    }
  }

  function updateMap() {
    const station = getSelectedStation();
    if (!state.map || !station) return;
    updatePileLayer(station);
    if (state.pin) {
      const pile = station.piles.find((item) => item.id === state.selectedPileId);
      if (pile) {
        state.pin.setLatLng([pile.lat, pile.lng]);
        state.pin.setIcon(pilePinIcon(pile));
      }
    }
  }

  function updateChrome() {
    const station = getSelectedStation();
    const mode = getMode();
    const livePill = $("#livePill");
    const livePillText = $("#livePillText");
    const headerPill = $("#headerModePill");
    const headerText = $("#headerModeText");
    const footnote = $("#dataFootnote");

    if (station) {
      const title = $("#panelTitle");
      const count = $("#panelPileCount");
      if (title) title.textContent = station.name;
      if (count) count.textContent = `${station.piles.length} 台桩`;
    }

    if (livePill && livePillText) {
      livePill.classList.remove("live-pill--live", "live-pill--stale", "live-pill--snapshot");
      livePill.classList.add(`live-pill--${mode}`);
      livePillText.textContent = mode === "live" ? "实时" : mode === "stale" ? "已过期" : "截图快照";
    }

    if (headerPill && headerText) {
      headerPill.classList.remove("snapshot-pill--live", "snapshot-pill--stale", "snapshot-pill--snapshot");
      headerPill.classList.add(`snapshot-pill--${mode}`);
      headerText.textContent = mode === "live" ? "实时数据" : mode === "stale" ? "数据已过期" : "截图快照";
    }

    if (footnote) {
      if (mode === "live") {
        footnote.textContent = `每 60 秒自动刷新 · 最近 ${formatSnapshot(getStatusTime())}`;
      } else if (mode === "stale") {
        footnote.textContent = `接口暂时不可用，显示最后更新 ${formatSnapshot(getStatusTime())}`;
      } else if (state.liveError) {
        footnote.textContent = `接口不可用：${state.liveError}；当前显示截图快照`;
      } else {
        footnote.textContent = "当前为截图快照；实时接口连通后每 60 秒自动刷新。";
      }
    }

    const dialogTime = $("#dialogSnapshotTime");
    if (dialogTime) dialogTime.textContent = formatSnapshot(getStatusTime());
    const dialogSource = $("#dialogSource");
    if (dialogSource) {
      dialogSource.textContent = state.live ? "街电小程序 scan-code 接口" : "街电充电桩小程序截图";
    }
    const dialogToken = $("#dialogToken");
    if (dialogToken) {
      if (state.live && state.live.tokenExpiresAt) {
        dialogToken.textContent = `有效期至 ${formatSnapshot(state.live.tokenExpiresAt)}`;
      } else if (state.liveError && /token/i.test(state.liveError)) {
        dialogToken.textContent = "已过期，需要重新抓取";
      } else {
        dialogToken.textContent = "未配置";
      }
    }
    const dataModeNotice = $("#dataModeNotice");
    if (dataModeNotice) {
      dataModeNotice.textContent = mode === "live"
        ? "当前显示接口实时数据。"
        : mode === "stale"
          ? "接口暂时不可用，显示最后一次成功数据。"
          : "当前显示截图快照。";
    }
    const dialogStatus = $("#dialogStatusText");
    if (dialogStatus) {
      dialogStatus.textContent = state.live
        ? `接口返回 ${station.piles.length} 台桩，每台 12 个充电口；状态码 0=空闲，1/2=不可用（按小程序端口页颜色反推）。`
        : stationHasStatus(station)
          ? `截图快照里 ${station.piles.length} 台桩的端口均显示为不可用；当前没有模拟数据。`
          : "该点位暂无截图快照，接口连通后自动显示实时状态。";
    }
  }

  function renderAll() {
    renderSnapshotCard();
    renderStationList();
    renderDetail();
    updateChrome();
    updateMap();
  }

  function selectStation(id) {
    const station = getStation(id);
    if (!station) return;
    state.selectedStationId = id;
    if (!station.piles.some((pile) => pile.id === state.selectedPileId)) {
      state.selectedPileId = station.piles[0] ? station.piles[0].id : null;
    }
    updatePin(null);
    renderAll();
    if (state.map && state.pileLayer) {
      const bounds = state.pileLayer.getBounds();
      if (bounds.isValid()) {
        state.map.fitBounds(bounds, { padding: [56, 56], maxZoom: CONFIG.zoom, animate: !prefersReducedMotion(), duration: 0.28 });
      }
    }
  }

  function applyLive(payload) {
    for (const liveStation of payload.stations || []) {
      const station = getStation(liveStation.id);
      if (!station) continue;
      if (liveStation.name) station.fullName = liveStation.name;
      if (Number.isFinite(liveStation.lat)) station.lat = liveStation.lat;
      if (Number.isFinite(liveStation.lng)) station.lng = liveStation.lng;

      for (const livePile of liveStation.piles || []) {
        const pile = station.piles.find((item) => item.code === livePile.code);
        if (!pile) continue;
        if (Array.isArray(livePile.slots) && livePile.slots.length) {
          pile.slots = livePile.slots;
          pile.liveTotalPorts = livePile.totalPorts || livePile.slots.length;
        }
        if (livePile.power) pile.power = livePile.power;
      }
    }
  }

  async function refreshStatus(force = false) {
    const params = new URLSearchParams();
    if (force) params.set("force", "1");
    if (!IS_GUEST) params.set("durations", "1");
    const query = params.toString();
    const url = `${CONFIG.liveEndpoint}${query ? `?${query}` : ""}`;
    try {
      const response = await fetch(url, { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || !payload.ok) {
        throw new Error((payload && payload.message) || `HTTP ${response.status}`);
      }
      state.live = payload;
      state.liveError = payload.error || null;
      applyLive(payload);
      renderAll();
      return true;
    } catch (error) {
      state.liveError = error.message;
      if (force) renderAll();
      return false;
    }
  }

  function initMap() {
    const mapElement = document.getElementById("map");
    const station = getSelectedStation();
    if (!mapElement || !station || typeof L === "undefined") return;

    const map = L.map(mapElement, {
      zoomControl: false,
      minZoom: CONFIG.minZoom,
      maxZoom: CONFIG.maxZoom,
      zoomSnap: 0.5
    }).setView([station.lat, station.lng], CONFIG.zoom);

    L.tileLayer(CONFIG.tileUrl, {
      maxNativeZoom: CONFIG.maxNativeZoom,
      maxZoom: CONFIG.maxZoom,
      attribution: CONFIG.attribution
    }).addTo(map);

    L.control.zoom({ position: "bottomright" }).addTo(map);

    state.map = map;
    updatePileLayer(station);

    const recenterButton = document.getElementById("recenterButton");
    if (recenterButton) {
      recenterButton.addEventListener("click", () => {
        const current = getSelectedStation();
        if (!current) return;
        if (state.pileLayer) {
          const bounds = state.pileLayer.getBounds();
          if (bounds.isValid()) {
            map.flyToBounds(bounds, { padding: [56, 56], maxZoom: CONFIG.zoom, duration: 0.6 });
            return;
          }
        }
        map.flyTo([current.lat, current.lng], CONFIG.zoom, { duration: 0.6 });
      });
    }

    if ("ResizeObserver" in window) {
      const observer = new ResizeObserver(() => map.invalidateSize({ pan: false }));
      observer.observe(mapElement);
    }

    window.setTimeout(() => map.invalidateSize(), 120);
    map.on("click", (event) => {
      if (typeof marker !== "undefined" && marker && marker.closePopup) marker.closePopup();
      showToast(`坐标 ${event.latlng.lat.toFixed(6)}, ${event.latlng.lng.toFixed(6)}`);
    });
  }

  let toastTimer;

  function showToast(message) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 3200);
  }

  function bindStationList() {
    const list = $("#stationList");
    if (!list) return;
    list.addEventListener("click", (event) => {
      const card = event.target.closest("[data-station-id]");
      if (!card) return;
      const st = getStation(card.dataset.stationId);
      selectStation(card.dataset.stationId);
      if (st) trackEvent("station_view", st.name, { stationId: st.id });
    });
  }

  function bindDetailActions() {
    const detail = $("#detail");
    if (!detail) return;
    detail.addEventListener("click", async (event) => {
      const pileButton = event.target.closest("[data-pile-id]");
      if (pileButton) {
        const station = getSelectedStation();
        const pile = station && station.piles.find((item) => item.id === pileButton.dataset.pileId);
        if (pile) selectPile(pile);
        return;
      }
      const action = event.target.closest("[data-action]");
      if (!action) return;
      if (action.dataset.action === "toggle-durations") {
        state.showDurations = !state.showDurations;
        trackEvent("toggle_durations", state.showDurations ? "显示占用时长" : "隐藏占用时长");
        try {
          window.localStorage.setItem("hnu-show-durations", state.showDurations ? "1" : "0");
        } catch (error) {
          /* 忽略隐私模式下的存储异常 */
        }
        const station = getSelectedStation();
        const pile = station ? getSelectedPile(station) : null;
        const portsPanel = detail.querySelector(".pile-ports");
        if (station && pile && portsPanel) {
          portsPanel.innerHTML = buildPortsPanelInner(station, pile);
        } else {
          renderDetail();
        }
        return;
      }
      if (action.dataset.action === "open-qr") {
        const station = getSelectedStation();
        const pile = station ? getSelectedPile(station) : null;
        if (station && pile) openQrDialog(station, pile);
        return;
      }
      if (action.dataset.action === "refresh") {
        trackEvent("refresh", "手动刷新");
        showToast("正在请求接口…");
        const ok = await refreshStatus(true);
        showToast(ok ? "已更新" : `接口不可用：${state.liveError || "未知错误"}`);
      }
    });
  }

  function bindDialog() {
    const dialog = $("#infoDialog");
    if (!dialog) return;

    const open = () => {
      updateChrome();
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    };

    const close = () => {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    };

    ["infoButton", "footerInfoButton"].forEach((id) => {
      const button = document.getElementById(id);
      if (button) button.addEventListener("click", open);
    });

    ["closeDialogButton", "dialogDoneButton"].forEach((id) => {
      const button = document.getElementById(id);
      if (button) button.addEventListener("click", close);
    });

    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) close();
    });
  }

  function bindTipDialog() {
    const dialog = $("#tipDialog");
    if (!dialog) return;
    const open = () => {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    };
    const close = () => {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    };
    const trigger = document.getElementById("topTipButton");
    if (trigger) trigger.addEventListener("click", () => { trackEvent("tip_open", "打开赞赏"); open(); });
    ["closeTipButton", "tipDoneButton"].forEach((id) => {
      const button = document.getElementById(id);
      if (button) button.addEventListener("click", close);
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) close();
    });
  }

  let currentQrContext = { station: null, pile: null };

  function openQrDialog(station, pile) {
    const dialog = $("#qrDialog");
    if (!dialog) return;
    currentQrContext = { station, pile };
    trackEvent("qr_open", `${pile.label} (${pile.code})`, { station: station.name, code: pile.code });

    const title = $("#qrTitle");
    if (title) title.textContent = `${pile.label} · ${pile.code}`;

    const meta = $("#qrDialogMeta");
    if (meta) meta.textContent = `${station.name} · 与实体桩身二维码一致`;

    const img = $("#qrDialogImg");
    if (img) {
      img.src = qrImageUrl(pile.code);
      img.alt = `${pile.label} ${pile.code} 街电充电二维码`;
    }

    const hint = $("#qrDialogHint");
    if (hint) {
      hint.textContent = IS_WECHAT
        ? "长按上方二维码识别，直接进入街电小程序当前充电桩页面"
        : "用微信扫一扫（或在微信内打开本页长按识别）直达该桩";
    }

    const hasPhotoFeature = supportsPilePhoto(station);
    const photoBtn = $("#openPilePhotoButton");
    if (photoBtn) {
      photoBtn.hidden = !hasPhotoFeature;
    }

    const officialLink = $("#qrOfficialLink");
    if (officialLink) {
      if (IS_WECHAT) {
        officialLink.href = qrUrl(pile.code);
        officialLink.hidden = false;
      } else {
        officialLink.hidden = true;
      }
    }

    const tools = $("#qrDialogTools");
    if (tools) {
      tools.hidden = !hasPhotoFeature && !IS_WECHAT;
    }

    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function openPhotoDialog(station, pile) {
    const dialog = $("#photoDialog");
    if (!dialog || !station || !pile || !supportsPilePhoto(station)) return;
    trackEvent("photo_open", `${pile.label} (${pile.code})`, { station: station.name, code: pile.code });

    const title = $("#photoTitle");
    if (title) title.textContent = `${pile.label} · ${pile.code}`;

    const meta = $("#photoDialogMeta");
    if (meta) meta.textContent = `${station.name} · 桩位位置参考图`;

    const note = $("#photoDialogNote");
    if (note) note.textContent = station.locationNote || "";

    const emptyHint = $("#photoDialogEmptyHint");
    if (emptyHint) emptyHint.textContent = `${station.name} ${pile.label}（${pile.code}）实拍图正在陆续补充中`;

    const loading = $("#photoDialogLoading");
    const empty = $("#photoDialogEmpty");
    const img = $("#photoDialogImg");

    if (loading) loading.hidden = false;
    if (empty) empty.hidden = true;
    if (img) {
      img.hidden = true;
      img.alt = `${station.name} ${pile.label} ${pile.code} 位置参考图`;
      img.onload = () => {
        if (loading) loading.hidden = true;
        if (empty) empty.hidden = true;
        img.hidden = false;
      };
      img.onerror = () => {
        if (loading) loading.hidden = true;
        img.hidden = true;
        if (empty) empty.hidden = false;
      };
      img.src = `${pilePhotoUrl(pile.code)}&t=${Math.floor(Date.now() / 60000)}`;
    }

    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function bindQrDialog() {
    const dialog = $("#qrDialog");
    if (!dialog) return;
    const close = () => {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    };
    ["closeQrButton", "qrDoneButton"].forEach((id) => {
      const button = document.getElementById(id);
      if (button) button.addEventListener("click", close);
    });
    const officialLink = document.getElementById("qrOfficialLink");
    if (officialLink) {
      officialLink.addEventListener("click", () => {
        if (currentQrContext.station && currentQrContext.pile) {
          trackEvent("weapp_click", `${currentQrContext.pile.label} (${currentQrContext.pile.code})`, { station: currentQrContext.station.name });
        }
      });
    }
    const photoBtn = document.getElementById("openPilePhotoButton");
    if (photoBtn) {
      photoBtn.addEventListener("click", () => {
        if (currentQrContext.station && currentQrContext.pile) {
          openPhotoDialog(currentQrContext.station, currentQrContext.pile);
        }
      });
    }
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) close();
    });
  }

  function bindPhotoDialog() {
    const dialog = $("#photoDialog");
    if (!dialog) return;
    const close = () => {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    };
    ["closePhotoButton", "photoDoneButton"].forEach((id) => {
      const button = document.getElementById(id);
      if (button) button.addEventListener("click", close);
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) close();
    });
  }

  function bindUpdateNotice() {
    const notice = $("#updateNotice");
    if (!notice) return;
    const closeButton = $("#closeUpdateNotice");
    const topUpdateButton = $("#topUpdateButton");
    const footerButton = $("#footerUpdateButton");
    const updateVersion = notice.dataset.version || "20261214b";
    const storageKey = "hnu-update-notice-version";
    let storage = null;
    try {
      storage = window.localStorage;
      storage.getItem(storageKey);
    } catch (error) {
      storage = null;
    }
    const markSeen = () => {
      if (!storage) return;
      try {
        storage.setItem(storageKey, updateVersion);
      } catch (error) {
        /* 忽略隐私模式下的存储异常 */
      }
    };
    let removeTimer = 0;
    const close = () => {
      markSeen();
      window.clearTimeout(removeTimer);
      notice.classList.remove("is-visible");
      removeTimer = window.setTimeout(() => {
        notice.hidden = true;
      }, 260);
    };
    const show = () => {
      window.clearTimeout(removeTimer);
      notice.hidden = false;
      notice.classList.remove("is-visible");
      requestAnimationFrame(() => notice.classList.add("is-visible"));
      markSeen();
    };
    const toggle = () => {
      if (!notice.hidden && notice.classList.contains("is-visible")) close();
      else show();
    };
    if (closeButton) closeButton.addEventListener("click", close);
    if (topUpdateButton) topUpdateButton.addEventListener("click", toggle);
    if (footerButton) footerButton.addEventListener("click", toggle);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !notice.hidden) close();
    });
    if (storage && storage.getItem(storageKey) === updateVersion) return;
    window.setTimeout(show, 600);
  }

  function init() {
    const station = DATA.stations[0];
    state.selectedStationId = station ? station.id : null;
    state.selectedPileId = station && station.piles[0] ? station.piles[0].id : null;

    bindStationList();
    bindDetailActions();
    bindDialog();
    bindTipDialog();
    bindQrDialog();
    bindPhotoDialog();
    bindUpdateNotice();
    renderAll();
    initMap();
    refreshStatus();
    state.refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshStatus();
    }, CONFIG.pollIntervalMs);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
