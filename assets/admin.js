(function () {
  "use strict";

  const $ = (sel, scope) => (scope || document).querySelector(sel);
  const $$ = (sel, scope) => Array.from((scope || document).querySelectorAll(sel));

  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  const els = {
    headerOnline: $("#headerOnline"),
    lastUpdated: $("#lastUpdated"),
    rangeSelector: $("#rangeSelector"),
    refreshBtn: $("#refreshBtn"),
    exportBtn: $("#exportBtn"),
    kpiTodayUv: $("#kpiTodayUv"),
    kpiYesterdayUv: $("#kpiYesterdayUv"),
    kpiTotalUv: $("#kpiTotalUv"),
    kpiTodayPv: $("#kpiTodayPv"),
    kpiYesterdayPv: $("#kpiYesterdayPv"),
    kpiTotalPv: $("#kpiTotalPv"),
    kpiTodayInteractions: $("#kpiTodayInteractions"),
    kpiOnlineNow: $("#kpiOnlineNow"),
    kpiAvgDuration: $("#kpiAvgDuration"),
    kpiRangeLabel: $("#kpiRangeLabel"),
    deltaUv: $("#deltaUv"),
    deltaPv: $("#deltaPv"),
    deltaInteractions: $("#deltaInteractions"),
    trendSummary: $("#trendSummary"),
    seriesToggles: $("#seriesToggles"),
    prevDayBtn: $("#prevDayBtn"),
    nextDayBtn: $("#nextDayBtn"),
    daySelect: $("#daySelect"),
    jumpTodayBtn: $("#jumpTodayBtn"),
    selDayUv: $("#selDayUv"),
    selDayPv: $("#selDayPv"),
    selDayInter: $("#selDayInter"),
    selDayDelta: $("#selDayDelta"),
    dailyChartWrap: $("#dailyChartWrap"),
    dailyChart: $("#dailyChart"),
    dailyTooltip: $("#dailyTooltip"),
    calMetricMode: $("#calMetricMode"),
    calPrevMonth: $("#calPrevMonth"),
    calNextMonth: $("#calNextMonth"),
    calMonthTitle: $("#calMonthTitle"),
    calTodayBtn: $("#calTodayBtn"),
    calendarGrid: $("#calendarGrid"),
    calMonthSummary: $("#calMonthSummary"),
    calDetailDate: $("#calDetailDate"),
    calDetailWeekday: $("#calDetailWeekday"),
    calDetailBadge: $("#calDetailBadge"),
    calDetailUv: $("#calDetailUv"),
    calDetailDelta: $("#calDetailDelta"),
    calDetailMeterFill: $("#calDetailMeterFill"),
    calDetailRankNote: $("#calDetailRankNote"),
    calDetailPv: $("#calDetailPv"),
    calDetailInter: $("#calDetailInter"),
    calDetailPeakHour: $("#calDetailPeakHour"),
    calDetailPvPerUv: $("#calDetailPvPerUv"),
    hourlySub: $("#hourlySub"),
    hourlyMode: $("#hourlyMode"),
    hourlySelectedBtn: $("#hourlySelectedBtn"),
    hourlyChartWrap: $("#hourlyChartWrap"),
    hourlyChart: $("#hourlyChart"),
    hourlyTooltip: $("#hourlyTooltip"),
    eventBreakdown: $("#eventBreakdown"),
    topPiles: $("#topPiles"),
    topStations: $("#topStations"),
    deviceStats: $("#deviceStats"),
    entryStats: $("#entryStats"),
    browserStats: $("#browserStats"),
    recentEventsBody: $("#recentEventsBody"),
    toast: $("#toast")
  };

  const state = {
    days: 14,
    hourlyMode: "selected",
    calMetric: "uv",
    series: { uv: true, pv: true, interactions: true },
    stats: null,
    todayStr: "",
    selectedDate: "",
    calYear: 2026,
    calMonth: 11,
    calendarMap: {},
    maxUvRef: 1,
    maxPvRef: 1,
    peakDateUv: "",
    hoveredHourIdx: -1,
    toastTimer: null,
    autoRefreshTimer: null,
    resizeRaf: 0
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatNum(n) {
    return Number(n || 0).toLocaleString("zh-CN");
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s < 60) return `${s} 秒`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? `${m} 分 ${rem} 秒` : `${m} 分钟`;
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function parseDateStr(str) {
    const [y, m, d] = String(str || "").split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
  }

  function toDateStr(dt) {
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }

  function shiftDateStr(str, deltaDays) {
    const dt = parseDateStr(str);
    if (!dt) return "";
    dt.setDate(dt.getDate() + deltaDays);
    return toDateStr(dt);
  }

  function weekdayOf(str) {
    const dt = parseDateStr(str);
    return dt ? WEEKDAYS[dt.getDay()] : "";
  }

  function formatDateCn(str) {
    const dt = parseDateStr(str);
    if (!dt) return str || "—";
    return `${dt.getFullYear()} 年 ${dt.getMonth() + 1} 月 ${dt.getDate()} 日`;
  }

  function shortDateLabel(str) {
    return str && str.length >= 10 ? str.slice(5) : str || "";
  }

  function showToast(message) {
    window.clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    state.toastTimer = window.setTimeout(() => {
      els.toast.classList.remove("is-visible");
    }, 2600);
  }

  function setDelta(el, curr, prev, compareLabel) {
    const t = Number(curr || 0);
    const y = Number(prev || 0);
    const label = compareLabel || "前一日";
    el.className = "delta";
    if (y === 0 && t === 0) {
      el.classList.add("delta--flat");
      el.textContent = `与${label}持平`;
      return;
    }
    if (y === 0 && t > 0) {
      el.classList.add("delta--up");
      el.textContent = `+${formatNum(t)}`;
      return;
    }
    const diff = t - y;
    const pct = Math.round((Math.abs(diff) / y) * 100);
    if (diff > 0) {
      el.classList.add("delta--up");
      el.textContent = `↑ ${pct}%`;
    } else if (diff < 0) {
      el.classList.add("delta--down");
      el.textContent = `↓ ${pct}%`;
    } else {
      el.classList.add("delta--flat");
      el.textContent = "持平";
    }
  }

  // 计算清爽整数刻度，避免出现 43/86/129/172 这种生硬数字
  function niceScale(maxVal, ticks) {
    const count = ticks || 4;
    if (maxVal <= 0) return { yMax: count, step: 1 };
    const rawStep = maxVal / count;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const norm = rawStep / mag;
    let niceNorm = 1;
    if (norm <= 1) niceNorm = 1;
    else if (norm <= 2) niceNorm = 2;
    else if (norm <= 2.5) niceNorm = 2.5;
    else if (norm <= 5) niceNorm = 5;
    else niceNorm = 10;
    const step = Math.max(1, Math.ceil(niceNorm * mag));
    return { yMax: step * count, step };
  }

  // Fritsch-Carlson 单调三次样条：线条柔顺自然且绝不出现向下穿零或虚假尖峰
  function buildSmoothPath(pts) {
    const n = pts.length;
    if (n === 0) return "";
    if (n === 1) return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    if (n === 2) {
      return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)} L${pts[1][0].toFixed(1)},${pts[1][1].toFixed(1)}`;
    }
    const d = [];
    const m = new Array(n).fill(0);
    for (let i = 0; i < n - 1; i += 1) {
      const dx = pts[i + 1][0] - pts[i][0];
      d.push(dx !== 0 ? (pts[i + 1][1] - pts[i][1]) / dx : 0);
    }
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i += 1) {
      if (d[i - 1] * d[i] <= 0) {
        m[i] = 0;
      } else {
        m[i] = (d[i - 1] + d[i]) / 2;
      }
    }
    for (let i = 0; i < n - 1; i += 1) {
      if (Math.abs(d[i]) < 1e-6) {
        m[i] = 0;
        m[i + 1] = 0;
      } else {
        const a = m[i] / d[i];
        const b = m[i + 1] / d[i];
        const s = Math.hypot(a, b);
        if (s > 3) {
          const tau = 3 / s;
          m[i] = tau * a * d[i];
          m[i + 1] = tau * b * d[i];
        }
      }
    }
    let path = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i += 1) {
      const dx = (pts[i + 1][0] - pts[i][0]) / 3;
      const cp1x = pts[i][0] + dx;
      const cp1y = pts[i][1] + m[i] * dx;
      const cp2x = pts[i + 1][0] - dx;
      const cp2y = pts[i + 1][1] - m[i + 1] * dx;
      path += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
    }
    return path;
  }

  function getDayStats(dateStr) {
    const rec = state.calendarMap[dateStr];
    if (rec) return rec;
    return { date: dateStr, label: shortDateLabel(dateStr), uv: 0, pv: 0, interactions: 0, sessions: 0 };
  }

  function getHourlyForDate(dateStr) {
    const data = state.stats;
    if (!data) return [];
    if (dateStr === state.todayStr && Array.isArray(data.hourlyToday)) {
      return data.hourlyToday;
    }
    const compact = data.hourlyByDate && data.hourlyByDate[dateStr];
    const map = {};
    if (Array.isArray(compact)) {
      compact.forEach((row) => {
        map[row[0]] = { uv: row[1] || 0, pv: row[2] || 0, interactions: row[3] || 0 };
      });
    }
    const out = [];
    for (let h = 0; h < 24; h += 1) {
      const it = map[h];
      out.push({
        hour: h,
        label: `${pad2(h)}:00`,
        uv: it ? it.uv : 0,
        pv: it ? it.pv : 0,
        interactions: it ? it.interactions : 0
      });
    }
    return out;
  }

  function buildCalendarIndex(data) {
    const map = {};
    (data.calendarDays || []).forEach((d) => {
      map[d.date] = {
        date: d.date,
        label: shortDateLabel(d.date),
        uv: Number(d.uv || 0),
        pv: Number(d.pv || 0),
        interactions: Number(d.interactions || 0),
        sessions: Number(d.sessions || 0)
      };
    });
    (data.daily || []).forEach((d) => {
      map[d.date] = {
        date: d.date,
        label: d.label || shortDateLabel(d.date),
        uv: Number(d.uv || 0),
        pv: Number(d.pv || 0),
        interactions: Number(d.interactions || 0),
        sessions: Number(d.sessions || 0)
      };
    });
    state.calendarMap = map;

    let maxUv = 1;
    let maxPv = 1;
    let peakDate = "";
    Object.values(map).forEach((d) => {
      if (d.uv > maxUv) {
        maxUv = d.uv;
        peakDate = d.date;
      }
      if (d.pv > maxPv) maxPv = d.pv;
    });
    state.maxUvRef = maxUv;
    state.maxPvRef = maxPv;
    state.peakDateUv = peakDate;

    const latestDaily = data.daily && data.daily.length ? data.daily[data.daily.length - 1].date : "";
    const todayStr = data.today || latestDaily || toDateStr(new Date());
    const firstLoad = !state.todayStr;
    state.todayStr = todayStr;

    if (firstLoad || !state.selectedDate || state.selectedDate > todayStr) {
      state.selectedDate = todayStr;
      const dt = parseDateStr(todayStr) || new Date();
      state.calYear = dt.getFullYear();
      state.calMonth = dt.getMonth();
    }
  }

  // 计算热力色阶 0~5（使用感知幂次缩放，让低、中、高峰日都有明显层次）
  function heatLevel(val, maxRef) {
    const v = Number(val || 0);
    if (v <= 0) return 0;
    const denom = Math.max(5, Number(maxRef || 1));
    const ratio = Math.min(1, Math.pow(v / denom, 0.55));
    if (ratio < 0.19) return 1;
    if (ratio < 0.37) return 2;
    if (ratio < 0.57) return 3;
    if (ratio < 0.78) return 4;
    return 5;
  }

  function selectDate(dateStr, opts) {
    if (!dateStr || (state.todayStr && dateStr > state.todayStr)) return;
    const options = opts || {};
    state.selectedDate = dateStr;
    if (!options.keepMonth) {
      const dt = parseDateStr(dateStr);
      if (dt) {
        state.calYear = dt.getFullYear();
        state.calMonth = dt.getMonth();
      }
    }
    renderDayInspector();
    renderCalendar();
    renderCalendarDetail();
    if (state.stats) {
      renderDailyChart(state.stats.daily);
      renderHourlySection();
    }
  }

  async function loadStats(options) {
    const opts = options || {};
    if (!opts.silent) els.refreshBtn.classList.add("is-spinning");
    try {
      const res = await fetch(`/admin/api/stats?days=${state.days}`, {
        credentials: "same-origin",
        cache: "no-store"
      });
      if (!res.ok) throw new Error(`请求失败 (${res.status})`);
      state.stats = await res.json();
      buildCalendarIndex(state.stats);
      els.exportBtn.href = `/admin/api/export.csv?days=${state.days}`;
      renderAll();
    } catch (err) {
      if (!opts.silent) showToast(err.message || "加载统计数据失败");
    } finally {
      window.setTimeout(() => els.refreshBtn.classList.remove("is-spinning"), 260);
    }
  }

  function renderAll() {
    const data = state.stats;
    if (!data) return;

    const s = data.summary;
    els.headerOnline.textContent = formatNum(s.onlineNow);
    els.lastUpdated.textContent = `更新于 ${data.generatedAt}`;

    els.kpiTodayUv.textContent = formatNum(s.todayUv);
    els.kpiYesterdayUv.textContent = formatNum(s.yesterdayUv);
    els.kpiTotalUv.textContent = formatNum(s.totalUv);
    setDelta(els.deltaUv, s.todayUv, s.yesterdayUv, "昨日");

    els.kpiTodayPv.textContent = formatNum(s.todayPv);
    els.kpiYesterdayPv.textContent = formatNum(s.yesterdayPv);
    els.kpiTotalPv.textContent = formatNum(s.totalPv);
    setDelta(els.deltaPv, s.todayPv, s.yesterdayPv, "昨日");

    els.kpiTodayInteractions.textContent = formatNum(s.todayInteractions);
    setDelta(els.deltaInteractions, s.todayInteractions, s.yesterdayInteractions, "昨日");

    els.kpiOnlineNow.textContent = formatNum(s.onlineNow);
    els.kpiAvgDuration.textContent = formatDuration(s.avgDurationSec);
    els.kpiRangeLabel.textContent = `近 ${data.days} 天`;

    els.trendSummary.textContent =
      `近 ${data.days} 天独立访客 ${formatNum(s.rangeUv)} 人 · 页面浏览 ${formatNum(s.rangePv)} 次 · 功能交互 ${formatNum(s.rangeInteractions)} 次`;

    renderDayInspector();
    renderDailyChart(data.daily);
    renderCalendar();
    renderCalendarDetail();
    renderHourlySection();
    renderBarList(els.eventBreakdown, data.eventBreakdown, {
      nameKey: "label",
      valueKey: "count",
      unit: "次",
      fillClass: "bar-fill--blue",
      emptyText: "暂无交互记录，去前台点击充电桩后即可在此看到统计"
    });
    renderTopPiles(data.topPiles);
    renderBarList(els.topStations, data.topStations, {
      nameKey: "name",
      valueKey: "count",
      unit: "次",
      fillClass: "bar-fill--amber",
      emptyText: "暂无点位切换记录"
    });
    renderDevices(data.devices, data.entries, data.browsers);
    renderRecentEvents(data.recentEvents);
  }

  function renderDayInspector() {
    const data = state.stats;
    if (!data || !state.selectedDate) return;

    const todayStr = state.todayStr;
    const yesterdayStr = shiftDateStr(todayStr, -1);

    // 构造可选日期列表：包含当前统计区间的所有天，若已选日期在更早月份也一并加入
    const dateSet = new Set();
    const list = [];
    const span = Math.max(data.days || 14, 30);
    for (let i = 0; i < span; i += 1) {
      const ds = shiftDateStr(todayStr, -i);
      if (ds && !dateSet.has(ds)) {
        dateSet.add(ds);
        list.push(ds);
      }
    }
    if (!dateSet.has(state.selectedDate)) {
      list.push(state.selectedDate);
      list.sort().reverse();
    }

    els.daySelect.innerHTML = list.map((ds) => {
      const m = getDayStats(ds);
      const wk = weekdayOf(ds);
      const tag = ds === todayStr ? " · 今日" : (ds === yesterdayStr ? " · 昨日" : "");
      return `<option value="${escapeHtml(ds)}"${ds === state.selectedDate ? " selected" : ""}>${escapeHtml(ds)} (${wk}${tag}) · ${formatNum(m.uv)}人</option>`;
    }).join("");

    const curr = getDayStats(state.selectedDate);
    const prevDate = shiftDateStr(state.selectedDate, -1);
    const prev = getDayStats(prevDate);

    els.selDayUv.textContent = `${formatNum(curr.uv)} 人`;
    els.selDayPv.textContent = `${formatNum(curr.pv)} 次`;
    els.selDayInter.textContent = `${formatNum(curr.interactions)} 次`;
    setDelta(els.selDayDelta, curr.uv, prev.uv, "前一日");

    els.nextDayBtn.disabled = state.selectedDate >= todayStr;
    els.jumpTodayBtn.hidden = state.selectedDate === todayStr;
  }

  function renderDailyChart(daily) {
    const svg = els.dailyChart;
    const wrap = els.dailyChartWrap;
    if (!daily || !daily.length) {
      svg.innerHTML = "";
      return;
    }

    // 关键修复：按容器实际 CSS 像素动态设置 1:1 viewBox，彻底杜绝手机端字体和线条拉伸模糊
    const rect = wrap.getBoundingClientRect();
    const W = Math.max(260, Math.round(rect.width || wrap.clientWidth || 640));
    const H = Math.max(180, Math.round(rect.height || wrap.clientHeight || 260));
    const isNarrow = W < 480;

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.removeAttribute("preserveAspectRatio");

    const activeKeys = ["uv", "pv", "interactions"].filter((k) => state.series[k]);
    let rawMax = 0;
    daily.forEach((d) => {
      activeKeys.forEach((k) => {
        if (d[k] > rawMax) rawMax = d[k];
      });
    });
    const tickCount = 4;
    const { yMax } = niceScale(Math.max(4, rawMax), tickCount);

    const maxTickDigits = String(yMax).length;
    const pad = {
      top: 18,
      right: isNarrow ? 14 : 20,
      bottom: 30,
      left: Math.max(32, 16 + maxTickDigits * 7.5)
    };
    const plotW = Math.max(40, W - pad.left - pad.right);
    const plotH = Math.max(40, H - pad.top - pad.bottom);

    const xOf = (i) => pad.left + (daily.length === 1 ? plotW / 2 : (i / (daily.length - 1)) * plotW);
    const yOf = (v) => pad.top + plotH - (v / yMax) * plotH;

    const parts = [`
      <defs>
        <linearGradient id="gradUv" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0e9f6e" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#0e9f6e" stop-opacity="0.01"/>
        </linearGradient>
        <linearGradient id="gradPv" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2c7be5" stop-opacity="0.14"/>
          <stop offset="100%" stop-color="#2c7be5" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
    `];

    const fontSize = isNarrow ? 11 : 11.5;

    // 柔和水平参考线与 Y 轴清晰刻度
    for (let step = 0; step <= tickCount; step += 1) {
      const val = Math.round((yMax / tickCount) * step);
      const y = yOf(val);
      const isBase = step === 0;
      parts.push(
        `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${isBase ? "#d5e2db" : "#ebf1ee"}" stroke-width="1" ${isBase ? "" : 'stroke-dasharray="3 3"'}/>`
      );
      parts.push(
        `<text x="${(pad.left - 8).toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6d837a" font-size="${fontSize}" font-weight="500">${val}</text>`
      );
    }

    // X 轴日期标签（根据容器像素宽度自动控制密度，防止重叠）
    const minLabelPx = isNarrow ? 50 : 58;
    const maxLabels = Math.max(3, Math.floor(plotW / minLabelPx));
    const labelEvery = Math.max(1, Math.ceil(daily.length / maxLabels));
    const selectedIdx = daily.findIndex((d) => d.date === state.selectedDate);

    daily.forEach((d, i) => {
      const isLast = i === daily.length - 1;
      const showByStep = i % labelEvery === 0;
      const tooCloseToLast = !isLast && (xOf(daily.length - 1) - xOf(i)) < minLabelPx * 0.72;
      if ((showByStep && !tooCloseToLast) || isLast) {
        const isSel = i === selectedIdx;
        parts.push(
          `<text x="${xOf(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="${isSel ? "#0a3a30" : "#6d837a"}" font-size="${fontSize}" font-weight="${isSel ? "700" : "500"}">${escapeHtml(d.label)}</text>`
        );
      }
    });

    // 当前选中日期的背景高亮带
    const slotW = daily.length > 1 ? plotW / (daily.length - 1) : plotW;
    if (selectedIdx >= 0) {
      const sx = xOf(selectedIdx);
      const bandW = Math.min(34, Math.max(14, slotW * 0.52));
      const bx1 = Math.max(pad.left, sx - bandW / 2);
      const bx2 = Math.min(W - pad.right, sx + bandW / 2);
      parts.push(
        `<rect x="${bx1.toFixed(1)}" y="${pad.top}" width="${Math.max(4, bx2 - bx1).toFixed(1)}" height="${plotH.toFixed(1)}" rx="6" fill="rgba(14, 159, 110, 0.08)" stroke="none"/>`
      );
      parts.push(
        `<line x1="${sx.toFixed(1)}" y1="${pad.top}" x2="${sx.toFixed(1)}" y2="${(pad.top + plotH).toFixed(1)}" stroke="#0e9f6e" stroke-opacity="0.48" stroke-width="1.25" stroke-dasharray="3 3"/>`
      );
    }

    // 悬停辅助线
    parts.push(
      `<line id="dailyCrosshair" x1="0" y1="${pad.top}" x2="0" y2="${(pad.top + plotH).toFixed(1)}" stroke="#0b5c49" stroke-opacity="0.32" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>`
    );

    // 平滑曲线 + 面积渐变 + 数据点
    const seriesList = [
      { key: "pv", color: "#2c7be5", fill: "url(#gradPv)", dash: "", width: 2 },
      { key: "interactions", color: "#e69a20", fill: "", dash: "4.5 3.5", width: 1.9 },
      { key: "uv", color: "#0e9f6e", fill: "url(#gradUv)", dash: "", width: 2.5 }
    ];

    seriesList.forEach((meta) => {
      if (!state.series[meta.key]) return;
      const pts = daily.map((d, i) => [xOf(i), yOf(d[meta.key])]);
      const smooth = buildSmoothPath(pts);
      if (meta.fill && pts.length > 1) {
        const baseY = yOf(0).toFixed(1);
        parts.push(
          `<path d="${smooth} L${pts[pts.length - 1][0].toFixed(1)},${baseY} L${pts[0][0].toFixed(1)},${baseY} Z" fill="${meta.fill}" stroke="none"/>`
        );
      }
      parts.push(
        `<path d="${smooth}" fill="none" stroke="${meta.color}" stroke-width="${meta.width}" ${meta.dash ? `stroke-dasharray="${meta.dash}"` : ""} stroke-linejoin="round" stroke-linecap="round"/>`
      );

      const showDots = daily.length <= (isNarrow ? 16 : 31);
      pts.forEach(([px, py], i) => {
        if (i === selectedIdx) {
          parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="7" fill="${meta.color}" fill-opacity="0.18" stroke="none"/>`);
          parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="#ffffff" stroke="${meta.color}" stroke-width="2.2"/>`);
        } else if (showDots) {
          parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${isNarrow ? 2.8 : 3.1}" fill="#ffffff" stroke="${meta.color}" stroke-width="1.8"/>`);
        }
      });
    });

    // 透明交互热区（显式 stroke="none"，彻底杜绝黑色竖格）
    daily.forEach((d, i) => {
      const cx = xOf(i);
      const rx = Math.max(pad.left, cx - slotW / 2);
      const rw = Math.min(W - pad.right, cx + slotW / 2) - rx;
      parts.push(
        `<rect class="daily-hit" data-idx="${i}" x="${rx.toFixed(1)}" y="${pad.top}" width="${Math.max(6, rw).toFixed(1)}" height="${plotH.toFixed(1)}" fill="transparent" stroke="none" style="cursor:pointer"/>`
      );
    });

    svg.innerHTML = parts.join("");

    const crosshair = $("#dailyCrosshair", svg);
    function showDailyTip(idx) {
      const item = daily[idx];
      if (!item) return;
      const cx = xOf(idx);
      if (crosshair) {
        crosshair.setAttribute("x1", cx.toFixed(1));
        crosshair.setAttribute("x2", cx.toFixed(1));
        crosshair.setAttribute("visibility", "visible");
      }
      const wk = weekdayOf(item.date);
      els.dailyTooltip.innerHTML = `
        <div class="chart-tooltip__title">${escapeHtml(item.date)} ${wk}</div>
        <div class="chart-tooltip__row"><span class="chart-tooltip__key"><i class="swatch swatch--green"></i>访问人数 (UV)</span><b>${formatNum(item.uv)} 人</b></div>
        <div class="chart-tooltip__row"><span class="chart-tooltip__key"><i class="swatch swatch--blue"></i>页面浏览 (PV)</span><b>${formatNum(item.pv)} 次</b></div>
        <div class="chart-tooltip__row"><span class="chart-tooltip__key"><i class="swatch swatch--amber"></i>功能交互</span><b>${formatNum(item.interactions)} 次</b></div>
      `;
      els.dailyTooltip.hidden = false;
      const tipW = els.dailyTooltip.offsetWidth || 168;
      const leftPx = cx > W * 0.58
        ? Math.max(8, cx - tipW - 12)
        : Math.min(W - tipW - 8, cx + 12);
      els.dailyTooltip.style.left = `${Math.round(leftPx)}px`;
    }

    $$(".daily-hit", svg).forEach((hit) => {
      hit.addEventListener("mouseenter", () => {
        showDailyTip(Number(hit.dataset.idx));
      });
      hit.addEventListener("click", () => {
        const idx = Number(hit.dataset.idx);
        const item = daily[idx];
        if (!item) return;
        selectDate(item.date);
        showDailyTip(idx);
      });
    });

    svg.onmouseleave = () => {
      if (crosshair) crosshair.setAttribute("visibility", "hidden");
      els.dailyTooltip.hidden = true;
    };
  }

  function renderCalendar() {
    const year = state.calYear;
    const month = state.calMonth; // 0-11
    const todayStr = state.todayStr;
    const todayDt = parseDateStr(todayStr) || new Date();
    const isCurrentMonth = year === todayDt.getFullYear() && month === todayDt.getMonth();

    els.calMonthTitle.textContent = `${year} 年 ${month + 1} 月`;
    els.calNextMonth.disabled = isCurrentMonth;
    els.calTodayBtn.hidden = isCurrentMonth;

    const metric = state.calMetric; // "uv" or "pv"
    const maxRef = metric === "pv" ? state.maxPvRef : state.maxUvRef;
    const unit = metric === "pv" ? "次" : "人";

    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    // 周一为第一列：0=周一 ... 6=周日
    const startOffset = (firstDay.getDay() + 6) % 7;

    const cells = [];
    for (let i = 0; i < startOffset; i += 1) {
      cells.push('<div class="cal-cell is-pad" aria-hidden="true"></div>');
    }

    let activeDays = 0;
    let monthSum = 0;
    let monthPeakVal = 0;
    let monthPeakDate = "";

    for (let day = 1; day <= daysInMonth; day += 1) {
      const ds = `${year}-${pad2(month + 1)}-${pad2(day)}`;
      const isFuture = todayStr && ds > todayStr;
      const isToday = ds === todayStr;
      const isSelected = ds === state.selectedDate;
      const rec = getDayStats(ds);
      const val = metric === "pv" ? rec.pv : rec.uv;

      if (!isFuture) {
        monthSum += val;
        if (val > 0) activeDays += 1;
        if (val > monthPeakVal) {
          monthPeakVal = val;
          monthPeakDate = ds;
        }
      }

      if (isFuture) {
        cells.push(`
          <button type="button" class="cal-cell is-future" disabled aria-label="${ds} 未来日期">
            <span class="cal-cell__top">${day}</span>
            <span class="cal-cell__val cal-cell__val--zero">·</span>
          </button>
        `);
        continue;
      }

      const lv = heatLevel(val, maxRef);
      const todayBadge = isToday ? '<span class="cal-cell__today">今</span>' : "";
      const valHtml = val > 0
        ? `<span class="cal-cell__val">${formatNum(val)}</span>`
        : '<span class="cal-cell__val cal-cell__val--zero">0</span>';
      const title = `${ds} (${weekdayOf(ds)}) · 访问 ${rec.uv} 人 / 浏览 ${rec.pv} 次 / 交互 ${rec.interactions} 次`;

      cells.push(`
        <button type="button"
          class="cal-cell cal-lv-${lv}${isSelected ? " is-selected" : ""}"
          data-date="${ds}"
          title="${escapeHtml(title)}"
          aria-pressed="${isSelected ? "true" : "false"}">
          <span class="cal-cell__top">${day}${todayBadge}</span>
          ${valHtml}
        </button>
      `);
    }

    els.calendarGrid.innerHTML = cells.join("");

    if (activeDays === 0) {
      els.calMonthSummary.textContent = `${month + 1} 月暂无访问记录`;
    } else {
      const avg = Math.round(monthSum / activeDays);
      els.calMonthSummary.textContent =
        `${month + 1} 月有记录 ${activeDays} 天 · 峰值 ${shortDateLabel(monthPeakDate)} (${formatNum(monthPeakVal)}${unit}) · 活跃日均 ${formatNum(avg)}${unit}`;
    }
  }

  function renderCalendarDetail() {
    const ds = state.selectedDate;
    if (!ds) return;
    const rec = getDayStats(ds);
    const prevRec = getDayStats(shiftDateStr(ds, -1));
    const todayStr = state.todayStr;
    const yesterdayStr = shiftDateStr(todayStr, -1);

    els.calDetailDate.textContent = formatDateCn(ds);
    els.calDetailWeekday.textContent = `${ds} · ${weekdayOf(ds)}`;

    els.calDetailBadge.className = "cal-detail__badge";
    if (ds === state.peakDateUv && rec.uv > 0) {
      els.calDetailBadge.classList.add("cal-detail__badge--peak");
      els.calDetailBadge.textContent = "近期峰值日";
    } else if (ds === todayStr) {
      els.calDetailBadge.textContent = "今日";
    } else if (ds === yesterdayStr) {
      els.calDetailBadge.textContent = "昨日";
    } else {
      els.calDetailBadge.textContent = "已选日期";
    }

    els.calDetailUv.textContent = formatNum(rec.uv);
    setDelta(els.calDetailDelta, rec.uv, prevRec.uv, "前一日");

    const pctPeak = state.maxUvRef > 0 ? Math.min(100, Math.round((rec.uv / state.maxUvRef) * 100)) : 0;
    els.calDetailMeterFill.style.width = `${rec.uv > 0 ? Math.max(4, pctPeak) : 0}%`;
    els.calDetailRankNote.textContent = rec.uv > 0
      ? `达到近期单日峰值 (${formatNum(state.maxUvRef)} 人) 的 ${pctPeak}%`
      : "当日暂无访问记录";

    els.calDetailPv.textContent = `${formatNum(rec.pv)} 次`;
    els.calDetailInter.textContent = `${formatNum(rec.interactions)} 次`;
    els.calDetailPvPerUv.textContent = rec.uv > 0 ? `${(rec.pv / rec.uv).toFixed(1)} 次/人` : "—";

    const hours = getHourlyForDate(ds);
    let peakH = null;
    hours.forEach((h) => {
      if (!peakH || h.uv > peakH.uv || (h.uv === peakH.uv && h.pv > peakH.pv)) {
        peakH = h;
      }
    });
    els.calDetailPeakHour.textContent = peakH && (peakH.uv > 0 || peakH.pv > 0)
      ? `${pad2(peakH.hour)}:00 (${formatNum(peakH.uv)}人)`
      : "暂无数据";
  }

  function renderHourlySection() {
    const data = state.stats;
    if (!data) return;
    const isToday = state.selectedDate === state.todayStr;
    els.hourlySelectedBtn.textContent = isToday ? "今日" : shortDateLabel(state.selectedDate);

    if (state.hourlyMode === "range") {
      els.hourlySub.textContent = `近 ${data.days} 天累计各时段分布（北京时间）`;
      renderHourlyChart(data.hourlyRange);
    } else {
      const label = isToday
        ? `今日（${state.selectedDate}）各时段分布（北京时间）`
        : `${state.selectedDate}（${weekdayOf(state.selectedDate)}）各时段分布（北京时间）`;
      els.hourlySub.textContent = label;
      renderHourlyChart(getHourlyForDate(state.selectedDate));
    }
  }

  function renderHourlyChart(hours) {
    const svg = els.hourlyChart;
    const wrap = els.hourlyChartWrap;
    if (!hours || !hours.length) {
      svg.innerHTML = "";
      return;
    }

    const rect = wrap.getBoundingClientRect();
    const W = Math.max(260, Math.round(rect.width || wrap.clientWidth || 520));
    const H = Math.max(170, Math.round(rect.height || wrap.clientHeight || 220));
    const isNarrow = W < 440;

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.removeAttribute("preserveAspectRatio");

    let rawMax = 0;
    let peakIdx = -1;
    let peakScore = 0;
    hours.forEach((h, i) => {
      const m = Math.max(h.pv, h.uv);
      if (m > rawMax) rawMax = m;
      if (h.uv > peakScore || (h.uv === peakScore && h.pv > 0 && peakIdx < 0)) {
        peakScore = h.uv;
        peakIdx = i;
      }
    });
    const tickCount = 4;
    const { yMax } = niceScale(Math.max(4, rawMax), tickCount);

    const maxTickDigits = String(yMax).length;
    const pad = {
      top: 16,
      right: 10,
      bottom: 28,
      left: Math.max(28, 14 + maxTickDigits * 7.5)
    };
    const plotW = Math.max(40, W - pad.left - pad.right);
    const plotH = Math.max(40, H - pad.top - pad.bottom);
    const yOf = (v) => pad.top + plotH - (v / yMax) * plotH;
    const fontSize = isNarrow ? 10.5 : 11;

    const parts = [`
      <defs>
        <linearGradient id="barUvGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#14b882"/>
          <stop offset="100%" stop-color="#0b7a59"/>
        </linearGradient>
        <linearGradient id="barUvPeak" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0d8a60"/>
          <stop offset="100%" stop-color="#064e39"/>
        </linearGradient>
      </defs>
    `];

    for (let step = 0; step <= tickCount; step += 1) {
      const val = Math.round((yMax / tickCount) * step);
      const y = yOf(val);
      const isBase = step === 0;
      parts.push(
        `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${isBase ? "#d5e2db" : "#ebf1ee"}" stroke-width="1" ${isBase ? "" : 'stroke-dasharray="3 3"'}/>`
      );
      parts.push(
        `<text x="${(pad.left - 7).toFixed(1)}" y="${(y + 3.8).toFixed(1)}" text-anchor="end" fill="#6d837a" font-size="${fontSize}" font-weight="500">${val}</text>`
      );
    }

    const colW = plotW / 24;
    const barW = Math.max(4, Math.min(18, colW * 0.62));
    const r = Math.min(3.5, barW / 2);
    const tickHours = isNarrow ? new Set([0, 4, 8, 12, 16, 20, 23]) : new Set([0, 3, 6, 9, 12, 15, 18, 21, 23]);

    hours.forEach((h, i) => {
      const x = pad.left + i * colW + (colW - barW) / 2;
      const pvH = (h.pv / yMax) * plotH;
      const uvH = (h.uv / yMax) * plotH;

      // 淡蓝 PV 底柱
      if (pvH > 0) {
        const hDraw = Math.max(2, pvH);
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${(pad.top + plotH - hDraw).toFixed(1)}" width="${barW.toFixed(1)}" height="${hDraw.toFixed(1)}" rx="${r.toFixed(1)}" fill="#cbe1fc" stroke="none"/>`
        );
      }
      // 翡翠绿 UV 前景柱（高峰时段略加深）
      if (uvH > 0) {
        const hDraw = Math.max(2, uvH);
        const fill = (i === peakIdx && peakScore > 0) ? "url(#barUvPeak)" : "url(#barUvGrad)";
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${(pad.top + plotH - hDraw).toFixed(1)}" width="${barW.toFixed(1)}" height="${hDraw.toFixed(1)}" rx="${r.toFixed(1)}" fill="${fill}" stroke="none"/>`
        );
      }

      if (tickHours.has(i)) {
        parts.push(
          `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#6d837a" font-size="${fontSize}" font-weight="500">${pad2(h.hour)}</text>`
        );
      }

      // 显式 stroke="none"，杜绝黑框格子
      parts.push(
        `<rect class="hour-hit" data-idx="${i}" x="${(pad.left + i * colW).toFixed(1)}" y="${pad.top}" width="${colW.toFixed(1)}" height="${plotH.toFixed(1)}" fill="transparent" stroke="none" style="cursor:pointer"/>`
      );
    });

    svg.innerHTML = parts.join("");

    function showHourTip(idx) {
      const h = hours[idx];
      if (!h) return;
      els.hourlyTooltip.innerHTML = `
        <div class="chart-tooltip__title">${escapeHtml(h.label)} – ${pad2(h.hour)}:59</div>
        <div class="chart-tooltip__row"><span class="chart-tooltip__key"><i class="swatch swatch--green"></i>访问人数 (UV)</span><b>${formatNum(h.uv)} 人</b></div>
        <div class="chart-tooltip__row"><span class="chart-tooltip__key"><i class="swatch swatch--blue"></i>页面浏览 (PV)</span><b>${formatNum(h.pv)} 次</b></div>
        <div class="chart-tooltip__row"><span class="chart-tooltip__key"><i class="swatch swatch--amber"></i>功能交互</span><b>${formatNum(h.interactions)} 次</b></div>
      `;
      els.hourlyTooltip.hidden = false;
      const cx = pad.left + (idx + 0.5) * colW;
      const tipW = els.hourlyTooltip.offsetWidth || 164;
      const leftPx = cx > W * 0.55
        ? Math.max(8, cx - tipW - 10)
        : Math.min(W - tipW - 8, cx + 10);
      els.hourlyTooltip.style.left = `${Math.round(leftPx)}px`;
    }

    $$(".hour-hit", svg).forEach((hit) => {
      hit.addEventListener("mouseenter", () => showHourTip(Number(hit.dataset.idx)));
      hit.addEventListener("click", () => showHourTip(Number(hit.dataset.idx)));
    });

    svg.onmouseleave = () => {
      els.hourlyTooltip.hidden = true;
    };
  }

  function renderBarList(container, items, opts) {
    if (!items || !items.length) {
      container.innerHTML = `<div class="empty-note">${escapeHtml(opts.emptyText || "暂无数据")}</div>`;
      return;
    }
    const maxVal = Math.max(1, ...items.map((it) => Number(it[opts.valueKey] || 0)));
    container.innerHTML = items.map((it) => {
      const val = Number(it[opts.valueKey] || 0);
      const pct = Math.max(4, Math.round((val / maxVal) * 100));
      return `
        <div class="bar-item">
          <div class="bar-item__top">
            <span class="bar-item__name" title="${escapeHtml(it[opts.nameKey])}">${escapeHtml(it[opts.nameKey])}</span>
            <span class="bar-item__val">${formatNum(val)} ${opts.unit || ""}</span>
          </div>
          <div class="bar-track"><div class="bar-fill ${opts.fillClass || ""}" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join("");
  }

  function renderTopPiles(piles) {
    if (!piles || !piles.length) {
      els.topPiles.innerHTML = '<div class="empty-note">暂无充电桩查看记录</div>';
      return;
    }
    const maxVal = Math.max(1, ...piles.map((p) => p.total || 0));
    els.topPiles.innerHTML = piles.map((p) => {
      const pct = Math.max(5, Math.round((p.total / maxVal) * 100));
      const tag = p.station ? `<span class="bar-item__tag">${escapeHtml(p.station)}</span>` : "";
      const extras = [];
      if (p.qrCount > 0) extras.push(`扫码 ${p.qrCount}`);
      if (p.photoCount > 0) extras.push(`实拍 ${p.photoCount}`);
      const sub = extras.length ? `<small>${extras.join(" · ")}</small>` : "";
      return `
        <div class="bar-item">
          <div class="bar-item__top">
            <span class="bar-item__name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}${tag}</span>
            <span class="bar-item__val">${formatNum(p.total)} 次${sub}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join("");
  }

  function renderDevices(devices, entries, browsers) {
    const colors = { mobile: "#0e9f6e", desktop: "#2c7be5", tablet: "#e69a20" };
    const totalUv = (devices || []).reduce((acc, d) => acc + d.uv, 0);

    if (!devices || !devices.length || totalUv === 0) {
      els.deviceStats.innerHTML = '<div class="empty-note">暂无设备数据</div>';
    } else {
      const segs = devices.map((d) => {
        const pct = (d.uv / totalUv) * 100;
        return `<div class="stacked-seg" style="width:${pct.toFixed(1)}%;background:${colors[d.key] || "#70857c"}" title="${escapeHtml(d.label)} ${pct.toFixed(0)}%"></div>`;
      }).join("");
      const legend = devices.map((d) => {
        const pct = Math.round((d.uv / totalUv) * 100);
        return `
          <div class="legend-item">
            <div class="legend-item__label"><i class="swatch" style="background:${colors[d.key] || "#70857c"}"></i>${escapeHtml(d.label)}</div>
            <div class="legend-item__val">${formatNum(d.uv)}<small>${pct}%</small></div>
          </div>
        `;
      }).join("");
      els.deviceStats.innerHTML = `<div class="stacked-bar">${segs}</div><div class="legend-grid">${legend}</div>`;
    }

    if (!entries || !entries.length) {
      els.entryStats.innerHTML = '<div class="compact-row"><span>暂无数据</span><b>—</b></div>';
    } else {
      els.entryStats.innerHTML = entries.map((e) => (
        `<div class="compact-row"><span>${escapeHtml(e.name)}</span><b>${formatNum(e.uv)} 人 / ${formatNum(e.pv)} 次</b></div>`
      )).join("");
    }

    if (!browsers || !browsers.length) {
      els.browserStats.innerHTML = '<div class="compact-row"><span>暂无数据</span><b>—</b></div>';
    } else {
      els.browserStats.innerHTML = browsers.map((b) => (
        `<div class="compact-row"><span>${escapeHtml(b.name)}</span><b>${formatNum(b.uv)} 人 / ${formatNum(b.pv)} 次</b></div>`
      )).join("");
    }
  }

  function eventPillClass(type) {
    if (type === "qr_open" || type === "weapp_click") return "event-pill event-pill--nav";
    if (type === "photo_open") return "event-pill event-pill--search";
    if (type === "pile_view" || type === "station_view") return "event-pill event-pill--view";
    return "event-pill";
  }

  function renderRecentEvents(events) {
    if (!events || !events.length) {
      els.recentEventsBody.innerHTML = '<tr><td colspan="6" class="empty-note">暂无访问记录，打开前台地图页面即可自动采集</td></tr>';
      return;
    }
    els.recentEventsBody.innerHTML = events.map((ev) => `
      <tr>
        <td>${escapeHtml(ev.time)}</td>
        <td><span class="${eventPillClass(ev.type)}">${escapeHtml(ev.label)}</span></td>
        <td>${escapeHtml(ev.target)}</td>
        <td>${escapeHtml(ev.entry)}</td>
        <td>${escapeHtml(ev.device)}</td>
        <td>${escapeHtml(ev.os)} · ${escapeHtml(ev.browser)}</td>
      </tr>
    `).join("");
  }

  function scheduleChartRedraw() {
    if (state.resizeRaf) window.cancelAnimationFrame(state.resizeRaf);
    state.resizeRaf = window.requestAnimationFrame(() => {
      state.resizeRaf = 0;
      if (!state.stats) return;
      renderDailyChart(state.stats.daily);
      renderHourlySection();
    });
  }

  function bindEvents() {
    els.rangeSelector.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-days]");
      if (!btn) return;
      const days = Number(btn.dataset.days);
      if (days === state.days) return;
      state.days = days;
      $$("button", els.rangeSelector).forEach((b) => b.classList.toggle("is-active", b === btn));
      loadStats();
    });

    els.seriesToggles.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-series]");
      if (!btn) return;
      const key = btn.dataset.series;
      const onCount = Object.values(state.series).filter(Boolean).length;
      if (state.series[key] && onCount <= 1) return;
      state.series[key] = !state.series[key];
      btn.classList.toggle("is-on", state.series[key]);
      if (state.stats) renderDailyChart(state.stats.daily);
    });

    // 任意日期切换器
    els.daySelect.addEventListener("change", () => {
      if (els.daySelect.value) selectDate(els.daySelect.value);
    });
    els.prevDayBtn.addEventListener("click", () => {
      const prev = shiftDateStr(state.selectedDate, -1);
      if (prev) selectDate(prev);
    });
    els.nextDayBtn.addEventListener("click", () => {
      const next = shiftDateStr(state.selectedDate, 1);
      if (next && next <= state.todayStr) selectDate(next);
    });
    els.jumpTodayBtn.addEventListener("click", () => {
      if (state.todayStr) selectDate(state.todayStr);
    });

    // 日历热力表交互
    els.calMetricMode.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-metric]");
      if (!btn) return;
      const metric = btn.dataset.metric;
      if (metric === state.calMetric) return;
      state.calMetric = metric;
      $$("button", els.calMetricMode).forEach((b) => b.classList.toggle("is-active", b === btn));
      renderCalendar();
    });

    els.calPrevMonth.addEventListener("click", () => {
      state.calMonth -= 1;
      if (state.calMonth < 0) {
        state.calMonth = 11;
        state.calYear -= 1;
      }
      renderCalendar();
    });

    els.calNextMonth.addEventListener("click", () => {
      const todayDt = parseDateStr(state.todayStr) || new Date();
      if (state.calYear > todayDt.getFullYear() || (state.calYear === todayDt.getFullYear() && state.calMonth >= todayDt.getMonth())) {
        return;
      }
      state.calMonth += 1;
      if (state.calMonth > 11) {
        state.calMonth = 0;
        state.calYear += 1;
      }
      renderCalendar();
    });

    els.calTodayBtn.addEventListener("click", () => {
      const todayDt = parseDateStr(state.todayStr) || new Date();
      state.calYear = todayDt.getFullYear();
      state.calMonth = todayDt.getMonth();
      renderCalendar();
    });

    els.calendarGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("button.cal-cell[data-date]");
      if (!btn || btn.disabled) return;
      selectDate(btn.dataset.date, { keepMonth: true });
    });

    // 24 小时模式切换
    els.hourlyMode.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-mode]");
      if (!btn) return;
      state.hourlyMode = btn.dataset.mode;
      $$("button", els.hourlyMode).forEach((b) => b.classList.toggle("is-active", b === btn));
      renderHourlySection();
    });

    els.refreshBtn.addEventListener("click", () => loadStats());

    // 容器尺寸变化时重绘 1:1 高清图表
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => scheduleChartRedraw());
      ro.observe(els.dailyChartWrap);
      ro.observe(els.hourlyChartWrap);
    } else {
      window.addEventListener("resize", scheduleChartRedraw);
    }

    // 移动端点击图表外部收起浮层提示
    document.addEventListener("click", (e) => {
      if (!els.dailyChartWrap.contains(e.target)) els.dailyTooltip.hidden = true;
      if (!els.hourlyChartWrap.contains(e.target)) els.hourlyTooltip.hidden = true;
    });
  }

  bindEvents();
  loadStats();
  state.autoRefreshTimer = window.setInterval(() => {
    if (!document.hidden) loadStats({ silent: true });
  }, 30000);
}());
