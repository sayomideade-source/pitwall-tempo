import { fetchCatalog, fetchSessionDrivers, fetchSessionAnalysis, fetchTopDrivers } from './api.js';
import { store, normalizeHexColor, formatSignedDelta } from './state.js';
import { StrategyChartsManager } from './charts.js';
import { TelemetryChartsManager } from './telemetryCharts.js';
import { TrackDominanceMap } from './trackMap.js';
import { SimViewController } from './simView.js';
import { queryAppElements, renderStrategyWorkspace, escapeHtml } from './strategyView.js';
import { renderStickyLapMatrix, bindMatrixEvents, exportCleanedCsv, copyShareLink, renderDriverGrid } from './matrixView.js';
import { TelemetryStudioController, resolveTelemetryLapColors } from './telemetryView.js';
import {
  glideTabPill,
  setSkeletonLoading,
  setButtonProgress,
  bindOriginMenu,
  enhanceSelectWithOriginMenu,
  bindHoldToConfirm,
  renderStatusWithCheck,
} from './microInteractions.js';

const els = queryAppElements();
let analysisAbort = null;
let topDriversAbort = null;
let sessionLoadSeq = 0;
let catalogLoadSeq = 0;
let lastFailedRequest = null;
let catalogInFlight = null;
let sessionInFlight = null;
let bootstrapStarted = false;
let yearSelectCtrl = null;
let fuelTimer = null;
let pitTimer = null;
let wasLoadingStatus = false;
const knownDriverLabels = new Map();

function setYearSelectValue(year) {
  if (!els.yearSelect) return;
  const yrStr = String(year);
  if (!Array.from(els.yearSelect.options).some((opt) => opt.value === yrStr)) {
    const opt = document.createElement('option');
    opt.value = yrStr;
    opt.textContent = `${yrStr} Season`;
    els.yearSelect.insertBefore(opt, els.yearSelect.firstChild);
  }
  els.yearSelect.value = yrStr;
  yearSelectCtrl?.syncFromSelect();
}

function renderEmptyDriversState(message = 'No drivers available for this session yet.') {
  if (els.easyLapPills) {
    els.easyLapPills.innerHTML = `<div class="telemetry-empty-prompt"><span>${escapeHtml(message)}</span></div>`;
  }
  if (els.telemetryLapCards) {
    els.telemetryLapCards.innerHTML = `<div class="telemetry-empty-prompt"><span>${escapeHtml(message)}</span></div>`;
  }
  if (els.easyHeadline) els.easyHeadline.textContent = message;
  if (els.readoutHeadline) els.readoutHeadline.textContent = message;
  if (els.easySamplePill) { els.easySamplePill.textContent = 'No Data'; els.easySamplePill.className = 'confidence-pill conf-low'; }
  if (els.readoutConfidencePill) { els.readoutConfidencePill.textContent = 'No Data'; els.readoutConfidencePill.className = 'confidence-pill conf-low'; }
}

const setStatus = (t, on = false) => {
  if (!els.statusPill) return;
  const showCheck = !on && t === 'Ready' && wasLoadingStatus;
  wasLoadingStatus = Boolean(on);
  renderStatusWithCheck(els.statusPill, t, { showCheck, isLoading: Boolean(on) });
};
const showError = (m) => { if (els.errorBanner) { if (els.errorBannerText) els.errorBannerText.textContent = m || ''; else els.errorBanner.textContent = m || ''; els.errorBanner.classList.toggle('hidden', !m); } };
const showNotice = (m) => { if (els.noticeBanner) { if (els.noticeBannerText) els.noticeBannerText.textContent = m || ''; else els.noticeBanner.textContent = m || ''; els.noticeBanner.classList.toggle('hidden', !m); } };
function syncShareLinkAvailability() {
  if (!els.shareLinkBtn) return;
  const reason = store.state.shareUnavailableReason;
  const unavailable = Boolean(reason);
  els.shareLinkBtn.disabled = unavailable;
  els.shareLinkBtn.setAttribute('aria-disabled', unavailable ? 'true' : 'false');
  els.shareLinkBtn.title = unavailable ? String(reason) : 'Copy deep-linked URL';
}
function syncPlaybackSpeedAria(speed = store.state.playback?.speed || 1) {
  const cur = Number(speed) || 1;
  for (const b of els.speedBtns || []) {
    const on = Number.parseFloat(b.dataset.speed) === cur;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
}
const appendNotice = (m) => {
  if (!m) return;
  const cur = els.noticeBannerText?.textContent?.trim() || '';
  if (!cur || els.noticeBanner?.classList.contains('hidden')) showNotice(m);
  else if (!cur.includes(m)) showNotice(`${cur} ${m}`);
};

const isTransientError = (err) => {
  if (!err || err.name === 'AbortError') return false;
  const msg = String(err.message || err).toLowerCase();
  return /\b(429|502|503|504)\b|rate\s*limit|too many requests|timed out|timeout|unavailable|failed to fetch|networkerror|bad gateway|service unavailable|gateway timeout/.test(msg);
};

const sleepWithAbort = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(new DOMException('Aborted', 'AbortError'));
    return;
  }
  const timer = window.setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  function onAbort() {
    window.clearTimeout(timer);
    reject(new DOMException('Aborted', 'AbortError'));
  }
  signal?.addEventListener('abort', onAbort, { once: true });
});

async function withTransientRetry(fn, { maxAttempts = 3, baseDelayMs = 750, signal, onRetry } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !isTransientError(err) || signal?.aborted) {
        throw err;
      }
      const retryAfterMs = Number.isFinite(Number(err?.retryAfterS))
        ? Math.min(10000, Math.max(250, Number(err.retryAfterS) * 1000))
        : null;
      const is429 = /\b429\b|rate\s*limit|too many requests/i.test(String(err?.message || ''));
      const delayMs = retryAfterMs ?? Math.min(8000, baseDelayMs * (is429 ? attempt * 2 : attempt));
      if (onRetry) onRetry(attempt + 1, maxAttempts, delayMs, err);
      await sleepWithAbort(delayMs, signal);
    }
  }
  throw lastErr;
}
const showToast = (m) => { if (els.toastContainer) { const el = Object.assign(document.createElement('div'), { className: 'toast-item', textContent: m }); els.toastContainer.appendChild(el); window.setTimeout(() => el.remove(), 2800); } };

function getDriversMap() {
  const map = new Map();
  for (const d of [...store.state.driversRoster, ...(store.state.analysis?.drivers || [])]) {
    const n = Number(d.driver_number);
    if (!map.has(n)) map.set(n, { ...d, team_colour: normalizeHexColor(d.team_colour) });
  }
  return map;
}

const trackMap = new TrackDominanceMap({ canvasEl: els.trackMapCanvas, legendEl: els.trackMapLegend, statusBadgeEl: els.trackMapStatusBadge });
const easyTrackMap = new TrackDominanceMap({ canvasEl: els.easyTrackMapCanvas, legendEl: els.easyTrackMapLegend, statusBadgeEl: null });
let telCtrl = null;
const telemetryCharts = new TelemetryChartsManager({
  onHoverDistancePct: (pct) => { if (!store.state.playback.playing) telCtrl?.updateCursor(pct, { syncTooltip: false }); },
});
const strategyCdnFallbackIds = ['race-pace-chart', 'race-trace-chart', 'degradation-chart'];
function ensureStrategyCdnFallback() {
  if (window.echarts) return;
  for (const id of strategyCdnFallbackIds) {
    const dom = document.getElementById(id);
    if (dom && !dom.dataset.cdnFallback) {
      dom.dataset.cdnFallback = '1';
      dom.innerHTML = '<div style="padding:18px;text-align:center;color:var(--text-secondary);font-size:12px;">Charts unavailable (chart library CDN blocked or failed to load).</div>';
    }
  }
}

const strategyCharts = new StrategyChartsManager({
  paceEl: els.racePaceChart, traceEl: els.raceTraceChart, degEl: els.degradationChart,
  onLapPointClick: (dNum, lNum) => telCtrl?.toggleLap(`${dNum}:${lNum}`),
});

const syncMatrix = () => {
  if (store.state.analysis) {
    renderStickyLapMatrix({ analysis: store.state.analysis, els, getDriversMap });
  } else if (els.matrixSelectedCount) {
    const n = store.state.telemetryLapIds.length;
    els.matrixSelectedCount.textContent = `${n} lap${n === 1 ? '' : 's'} in Telemetry`;
  }
};
const renderStrategy = () => renderStrategyWorkspace({
  els, strategyCharts, getDriversMap,
  renderStickyLapMatrix: (analysis) => renderStickyLapMatrix({ analysis, els, getDriversMap }),
});

function applyViewMode(mode, { animatePill = true, scrollTop = false } = {}) {
  const isEasy = mode === 'easy';
  const isSim = mode === 'sim';
  const isCombined = !isEasy && !isSim;
  let activeTab = null;
  for (const b of els.viewTabs) {
    const on = b.dataset.view === mode || (isCombined && b.dataset.view === 'combined');
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.setAttribute('tabindex', on ? '0' : '-1');
    if (on) activeTab = b;
  }
  const tablist = activeTab?.closest('.view-switcher');
  glideTabPill(tablist, activeTab, { animate: animatePill });
  els.easyWorkspace?.classList.toggle('hidden', !isEasy);
  els.strategyWorkspace?.classList.toggle('hidden', !isCombined || mode === 'telemetry');
  els.telemetryWorkspace?.classList.toggle('hidden', !isCombined || mode === 'strategy');
  document.getElementById('sim-workspace')?.classList.toggle('hidden', !isSim);
  els.strategyCleaningCard?.classList.toggle('hidden', !isCombined);
  els.exportCsvBtn?.classList.toggle('hidden', !isCombined);
  if (mode === 'strategy' && !window.matchMedia('(max-width: 720px)').matches) {
    document.getElementById('deg-studio-details')?.setAttribute('open', '');
    document.getElementById('lap-matrix-details')?.setAttribute('open', '');
  }
  if (!isSim) simCtrl?.pause();
  else {
    simCtrl?.onViewActivated();
    const simTheatreBtn = document.getElementById('sim-theatre-btn');
    if (simTheatreBtn) {
      const canTheatre = (store.state.selectedDrivers || []).length >= 2;
      simTheatreBtn.disabled = !canTheatre;
      simTheatreBtn.title = canTheatre ? 'Expand simulation to Theatre Mode' : 'Select 2 drivers to use Theatre Mode';
    }
  }
  if (scrollTop) window.scrollTo({ top: 0, behavior: 'smooth' });
  window.requestAnimationFrame(() => { strategyCharts.resize(); telemetryCharts.resize(); trackMap.resize(); easyTrackMap.resize(); if (isSim) simCtrl?.draw(); });
}

const simCtrl = new SimViewController();

const CORNER_INSIGHTS_STYLE_ID = 'easy-corner-insights-styles';
const CORNER_INSIGHTS_SECTION_ID = 'easy-corner-insights';

function ensureCornerInsightsStyles() {
  if (document.getElementById(CORNER_INSIGHTS_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = CORNER_INSIGHTS_STYLE_ID;
  style.textContent = `
    #easy-corner-insights {
      position: relative;
      background: var(--bg-surface, #222222);
      border: 1px solid var(--border-subtle, #303030);
      border-top: 2px solid #da291c;
      border-radius: 6px;
      padding: 16px 18px 18px;
      box-shadow: var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.45));
      transition: opacity 220ms ease, transform 220ms ease;
    }
    [data-theme="light"] #easy-corner-insights {
      background: #ffffff;
      border-color: #e2e8f0;
      border-top: 2px solid #da291c;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.07);
    }
    #easy-corner-insights .eci-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    #easy-corner-insights .eci-eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: #da291c;
      margin-bottom: 3px;
    }
    #easy-corner-insights .eci-eyebrow-dot {
      width: 6px;
      height: 6px;
      border-radius: 1px;
      background: #da291c;
      display: inline-block;
    }
    #easy-corner-insights .eci-title {
      margin: 0;
      font-size: 15px;
      font-weight: 800;
      letter-spacing: -0.015em;
      color: var(--text-primary, #ffffff);
    }
    #easy-corner-insights .eci-subtitle {
      margin: 2px 0 0;
      font-size: 11.5px;
      color: var(--text-secondary, #b0b0b0);
    }
    #easy-corner-insights .eci-driver-legend {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 5px 10px;
      border-radius: 4px;
      background: var(--bg-canvas, #181818);
      border: 1px solid var(--border-subtle, #303030);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 700;
    }
    [data-theme="light"] #easy-corner-insights .eci-driver-legend {
      background: #f8fafc;
      border-color: #e2e8f0;
    }
    #easy-corner-insights .eci-legend-item {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: var(--text-primary, #ffffff);
    }
    #easy-corner-insights .eci-legend-swatch {
      width: 10px;
      height: 3px;
      border-radius: 1px;
      display: inline-block;
    }
    #easy-corner-insights .eci-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    @media (max-width: 820px) {
      #easy-corner-insights .eci-grid {
        grid-template-columns: 1fr;
      }
    }
    #easy-corner-insights .eci-card {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 13px 14px;
      border-radius: 4px;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.025) 0%, rgba(24, 24, 24, 0.85) 100%), var(--bg-canvas, #181818);
      border: 1px solid var(--border-subtle, #303030);
      border-left: 3px solid var(--eci-win-color, #da291c);
      transition: transform 200ms ease, border-color 200ms ease, box-shadow 200ms ease;
    }
    [data-theme="light"] #easy-corner-insights .eci-card {
      background: #f8fafc;
      border-color: #e2e8f0;
      border-left: 3px solid var(--eci-win-color, #da291c);
    }
    #easy-corner-insights .eci-card:hover {
      transform: translateY(-2px);
      border-color: var(--border-strong, #444444);
      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.35);
    }
    [data-theme="light"] #easy-corner-insights .eci-card:hover {
      box-shadow: 0 8px 18px rgba(15, 23, 42, 0.08);
    }
    #easy-corner-insights .eci-card.is-hero {
      grid-column: 1 / -1;
      padding: 16px 18px;
      background: radial-gradient(circle at 95% 10%, rgba(218, 41, 28, 0.11), transparent 52%), var(--bg-canvas, #181818);
      border-color: rgba(218, 41, 28, 0.42);
      border-left: 4px solid var(--eci-win-color, #da291c);
    }
    [data-theme="light"] #easy-corner-insights .eci-card.is-hero {
      background: radial-gradient(circle at 95% 10%, rgba(218, 41, 28, 0.07), transparent 55%), #ffffff;
      border-color: rgba(218, 41, 28, 0.35);
    }
    #easy-corner-insights .eci-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    #easy-corner-insights .eci-rank-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex-wrap: wrap;
    }
    #easy-corner-insights .eci-rank-badge {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.06em;
      padding: 2px 7px;
      border-radius: 2px;
      background: rgba(255, 255, 255, 0.08);
      color: var(--text-primary, #ffffff);
      border: 1px solid var(--border-strong, #444444);
      flex-shrink: 0;
    }
    [data-theme="light"] #easy-corner-insights .eci-rank-badge {
      background: #e2e8f0;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    #easy-corner-insights .eci-card.is-hero .eci-rank-badge {
      background: #da291c;
      color: #ffffff;
      border-color: #da291c;
    }
    #easy-corner-insights .eci-seg-label {
      font-size: 13px;
      font-weight: 700;
      color: var(--text-primary, #ffffff);
      white-space: normal;
      overflow-wrap: anywhere;
    }
    #easy-corner-insights .eci-card.is-hero .eci-seg-label {
      font-size: 14.5px;
    }
    #easy-corner-insights .eci-delta-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 3px;
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      background: rgba(24, 24, 24, 0.9);
      border: 1px solid var(--eci-win-color, #da291c);
      color: var(--text-primary, #ffffff);
      flex-shrink: 0;
    }
    [data-theme="light"] #easy-corner-insights .eci-delta-badge {
      background: #ffffff;
      color: #0f172a;
    }
    #easy-corner-insights .eci-delta-driver {
      color: var(--eci-win-color, #da291c);
      font-weight: 800;
    }
    #easy-corner-insights .eci-visual-row {
      display: grid;
      grid-template-columns: 96px minmax(0, 1fr);
      gap: 12px;
      align-items: center;
    }
    #easy-corner-insights .eci-card.is-hero .eci-visual-row {
      grid-template-columns: 128px minmax(0, 1fr);
      gap: 16px;
    }
    @media (max-width: 520px) {
      #easy-corner-insights .eci-visual-row,
      #easy-corner-insights .eci-card.is-hero .eci-visual-row {
        grid-template-columns: 1fr;
      }
    }
    #easy-corner-insights .eci-track-box {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 6px;
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.02);
      border: 1px solid var(--border-subtle, #303030);
    }
    [data-theme="light"] #easy-corner-insights .eci-track-box {
      background: #ffffff;
      border-color: #e2e8f0;
    }
    #easy-corner-insights .eci-track-svg {
      width: 100%;
      height: 76px;
      display: block;
    }
    #easy-corner-insights .eci-card.is-hero .eci-track-svg {
      height: 96px;
    }
    #easy-corner-insights .eci-metrics-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    #easy-corner-insights .eci-bar-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    #easy-corner-insights .eci-bar-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-secondary, #b0b0b0);
      font-variant-numeric: tabular-nums;
    }
    #easy-corner-insights .eci-bar-track {
      height: 7px;
      width: 100%;
      border-radius: 2px;
      background: rgba(255, 255, 255, 0.07);
      overflow: hidden;
    }
    [data-theme="light"] #easy-corner-insights .eci-bar-track {
      background: #e2e8f0;
    }
    #easy-corner-insights .eci-bar-fill {
      height: 100%;
      border-radius: 2px;
      background: var(--eci-win-color, #da291c);
      transition: width 260ms ease;
    }
    #easy-corner-insights .eci-spark-wrap {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    #easy-corner-insights .eci-spark-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-secondary, #b0b0b0);
      font-variant-numeric: tabular-nums;
      gap: 8px;
      flex-wrap: wrap;
    }
    #easy-corner-insights .eci-spark-svg {
      width: 100%;
      height: 36px;
      display: block;
    }
    #easy-corner-insights .eci-card.is-hero .eci-spark-svg {
      height: 46px;
    }
    @media (prefers-reduced-motion: reduce) {
      #easy-corner-insights,
      #easy-corner-insights .eci-card,
      #easy-corner-insights .eci-bar-fill {
        transition: none !important;
        transform: none !important;
      }
    }
  `;
  document.head.appendChild(style);
}

function computeCornerInsightsFromTelemetry(telemetry, numMinisectors = 25, topN = 6) {
  const laps = telemetry?.laps || [];
  if (laps.length < 2) return null;

  const refLap = laps.find((l) => String(l.lap_id) === String(telemetry.reference_lap_id)) || laps[0];
  const cmpLap = laps.find((l) => l !== refLap);
  if (!cmpLap) return null;

  const refElapsed = refLap.elapsed_s || [];
  const cmpElapsed = cmpLap.elapsed_s || [];
  const nPts = Math.min(refElapsed.length, cmpElapsed.length);
  if (nPts < 4) return null;

  const lapColors = resolveTelemetryLapColors(laps);
  const refColor = lapColors[refLap.lap_id] || normalizeHexColor(refLap.team_colour, '#da291c');
  const cmpColor = lapColors[cmpLap.lap_id] || normalizeHexColor(cmpLap.team_colour, '#06b6d4');
  const refCode = String(refLap.driver_code || refLap.driver_number || 'REF');
  const cmpCode = String(cmpLap.driver_code || cmpLap.driver_number || 'CMP');

  const distPct = refLap.distance_pct || Array.from({ length: nPts }, (_, i) => (i * 100) / Math.max(1, nPts - 1));
  const refSpeed = refLap.speed || [];
  const cmpSpeed = cmpLap.speed || [];

  const coordSource = (Array.isArray(refLap.x) && Array.isArray(refLap.y) && refLap.x.length >= nPts)
    ? refLap
    : ((Array.isArray(cmpLap.x) && Array.isArray(cmpLap.y) && cmpLap.x.length >= nPts) ? cmpLap : null);

  let normX = [];
  let normY = [];
  let outlinePts = [];
  if (coordSource) {
    const rawX = coordSource.x.slice(0, nPts).map(Number);
    const rawY = coordSource.y.slice(0, nPts).map(Number);
    const minX = Math.min(...rawX);
    const maxX = Math.max(...rawX);
    const minY = Math.min(...rawY);
    const maxY = Math.max(...rawY);
    const span = Math.max(maxX - minX, maxY - minY, 1e-6);
    const padX = (span - (maxX - minX)) * 0.5;
    const padY = (span - (maxY - minY)) * 0.5;
    normX = rawX.map((x) => (x - minX + padX) / span);
    normY = rawY.map((y) => 1 - ((y - minY + padY) / span));
    const maxOut = 90;
    const step = nPts <= maxOut ? 1 : (nPts - 1) / (maxOut - 1);
    for (let k = 0; k < Math.min(nPts, maxOut); k += 1) {
      const idx = Math.min(nPts - 1, Math.round(k * step));
      outlinePts.push([normX[idx], normY[idx]]);
    }
  }

  const nSeg = Math.max(1, Math.min(numMinisectors, nPts - 1));
  const rawBounds = Array.isArray(refLap.sector_boundaries_pct) && refLap.sector_boundaries_pct.length === 2
    ? refLap.sector_boundaries_pct
    : (Array.isArray(telemetry?.sector_boundaries_pct) && telemetry.sector_boundaries_pct.length === 2
      ? telemetry.sector_boundaries_pct
      : null);
  const hasRealBounds = Boolean(
    rawBounds
    && Number.isFinite(Number(rawBounds[0]))
    && Number.isFinite(Number(rawBounds[1]))
    && Number(rawBounds[0]) > 0
    && Number(rawBounds[0]) < Number(rawBounds[1])
    && Number(rawBounds[1]) < 100
  );
  const b1 = hasRealBounds ? Number(rawBounds[0]) : null;
  const b2 = hasRealBounds ? Number(rawBounds[1]) : null;
  const segments = [];
  for (let segIdx = 0; segIdx < nSeg; segIdx += 1) {
    const startI = Math.floor((segIdx * (nPts - 1)) / nSeg);
    const endI = Math.floor(((segIdx + 1) * (nPts - 1)) / nSeg);
    if (endI <= startI) continue;

    const refSegS = Number(refElapsed[endI]) - Number(refElapsed[startI]);
    const cmpSegS = Number(cmpElapsed[endI]) - Number(cmpElapsed[startI]);
    const deltaS = cmpSegS - refSegS;
    const absDeltaS = Math.abs(deltaS);
    if (!Number.isFinite(absDeltaS)) continue;

    const refAhead = deltaS >= 0;
    const winnerCode = refAhead ? refCode : cmpCode;
    const loserCode = refAhead ? cmpCode : refCode;
    const winnerColor = refAhead ? refColor : cmpColor;

    const pctStart = Number(distPct[startI] ?? (segIdx * 100) / nSeg);
    const pctEnd = Number(distPct[endI] ?? ((segIdx + 1) * 100) / nSeg);
    const pctMid = 0.5 * (pctStart + pctEnd);
    const sector = hasRealBounds ? (pctMid < b1 ? 1 : (pctMid < b2 ? 2 : 3)) : null;
    const minisector = segIdx + 1;
    const label = sector !== null
      ? `Sector ${sector} · Minisector ${minisector} (${Math.round(pctStart)}%–${Math.round(pctEnd)}%)`
      : `Minisector ${minisector} (${Math.round(pctStart)}%–${Math.round(pctEnd)}%) · Sector N/A`;

    const rSpd = refSpeed.slice(startI, endI + 1).map(Number).filter(Number.isFinite);
    const cSpd = cmpSpeed.slice(startI, endI + 1).map(Number).filter(Number.isFinite);
    const refAvgSpd = rSpd.length ? rSpd.reduce((a, b) => a + b, 0) / rSpd.length : null;
    const cmpAvgSpd = cSpd.length ? cSpd.reduce((a, b) => a + b, 0) / cSpd.length : null;

    segments.push({
      index: segIdx,
      sector,
      minisector,
      label,
      pctStart,
      pctEnd,
      deltaS,
      absDeltaS,
      refSegS,
      cmpSegS,
      winnerCode,
      loserCode,
      winnerColor,
      refAvgSpd,
      cmpAvgSpd,
      rSpd,
      cSpd,
      segX: normX.length ? normX.slice(startI, endI + 1) : [],
      segY: normY.length ? normY.slice(startI, endI + 1) : [],
    });
  }

  segments.sort((a, b) => (b.absDeltaS - a.absDeltaS) || (a.minisector - b.minisector));
  const maxAbsDeltaS = segments.reduce((m, s) => Math.max(m, s.absDeltaS), 0);
  return {
    refCode,
    cmpCode,
    refColor,
    cmpColor,
    maxAbsDeltaS,
    outlinePts,
    segments: segments.slice(0, topN),
  };
}

function buildMiniTrackSvg(outlinePts, segX, segY, pctStart, pctEnd, winColor, isLight) {
  if (!outlinePts.length || !segX.length) {
    const w = Math.max(4, pctEnd - pctStart);
    const baseTrack = isLight ? '#cbd5e1' : 'rgba(255,255,255,0.16)';
    return `<svg class="eci-track-svg" viewBox="0 0 100 40" aria-hidden="true">`
      + `<rect x="6" y="17" width="88" height="6" rx="3" fill="${baseTrack}"/>`
      + `<rect x="${(6 + (pctStart / 100) * 88).toFixed(1)}" y="15" width="${((w / 100) * 88).toFixed(1)}" height="10" rx="3" fill="${winColor}"/>`
      + `</svg>`;
  }
  const pad = 8;
  const size = 100 - pad * 2;
  const toSvg = (nx, ny) => `${(pad + nx * size).toFixed(1)},${(pad + ny * size).toFixed(1)}`;
  const outlineD = outlinePts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${toSvg(x, y)}`).join(' ') + ' Z';
  const segD = segX.map((x, i) => `${i === 0 ? 'M' : 'L'}${toSvg(x, segY[i])}`).join(' ');
  const midIdx = Math.floor(segX.length / 2);
  const [mx, my] = [pad + segX[midIdx] * size, pad + segY[midIdx] * size];
  const baseStroke = isLight ? 'rgba(15,23,42,0.18)' : 'rgba(255,255,255,0.20)';

  return `<svg class="eci-track-svg" viewBox="0 0 100 100" aria-hidden="true">`
    + `<path d="${outlineD}" fill="none" stroke="${baseStroke}" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<path d="${segD}" fill="none" stroke="${winColor}" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.28"/>`
    + `<path d="${segD}" fill="none" stroke="${winColor}" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.2" fill="${winColor}" stroke="#181818" stroke-width="1.5"/>`
    + `</svg>`;
}

function buildSpeedSparklineSvg(rSpd, cSpd, refColor, cmpColor, isLight) {
  if (rSpd.length < 2 || cSpd.length < 2) return '';
  const all = [...rSpd, ...cSpd];
  const minS = Math.min(...all);
  const maxS = Math.max(...all);
  const span = Math.max(8, maxS - minS);
  const w = 180;
  const h = 40;
  const padY = 4;
  const toPath = (arr) => arr.map((v, i) => {
    const x = (i / Math.max(1, arr.length - 1)) * w;
    const y = h - padY - ((v - minS) / span) * (h - padY * 2);
    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const gridCol = isLight ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.08)';
  return `<svg class="eci-spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">`
    + `<line x1="0" y1="${(h / 2).toFixed(1)}" x2="${w}" y2="${(h / 2).toFixed(1)}" stroke="${gridCol}" stroke-dasharray="3 3" stroke-width="1"/>`
    + `<path d="${toPath(cSpd)}" fill="none" stroke="${cmpColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity="0.88"/>`
    + `<path d="${toPath(rSpd)}" fill="none" stroke="${refColor}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`
    + `</svg>`;
}

function renderEasyCornerInsights() {
  ensureCornerInsightsStyles();
  const easyWs = els.easyWorkspace || document.getElementById('easy-workspace');
  if (!easyWs) return;

  let section = document.getElementById(CORNER_INSIGHTS_SECTION_ID);
  if (!section) {
    section = document.createElement('section');
    section.id = CORNER_INSIGHTS_SECTION_ID;
    section.className = 'panel-card hidden';
    section.setAttribute('aria-label', 'Key Corner and Minisector Insights');
    easyWs.appendChild(section);
  }

  const selectedCount = (store.state.selectedDrivers || []).length;
  const telemetry = store.state.telemetry;
  if (selectedCount < 2 || !telemetry?.laps || telemetry.laps.length < 2) {
    section.classList.add('hidden');
    section.innerHTML = '';
    return;
  }

  const insights = computeCornerInsightsFromTelemetry(telemetry, 25, 5);
  if (!insights || !insights.segments.length) {
    section.classList.add('hidden');
    section.innerHTML = '';
    return;
  }

  const isLight = store.state.theme === 'light';
  const arrowSvg = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg>';

  const cardsHtml = insights.segments.map((seg, idx) => {
    const isHero = idx === 0;
    const barPct = insights.maxAbsDeltaS > 0 ? Math.max(8, Math.round((seg.absDeltaS / insights.maxAbsDeltaS) * 100)) : 50;
    const deltaLabel = formatSignedDelta(seg.absDeltaS, 3);
    const trackSvg = buildMiniTrackSvg(insights.outlinePts, seg.segX, seg.segY, seg.pctStart, seg.pctEnd, seg.winnerColor, isLight);
    const sparkSvg = buildSpeedSparklineSvg(seg.rSpd, seg.cSpd, insights.refColor, insights.cmpColor, isLight);
    const spdSummary = (seg.refAvgSpd !== null && seg.cmpAvgSpd !== null)
      ? `${escapeHtml(insights.refCode)} ${seg.refAvgSpd.toFixed(0)} vs ${escapeHtml(insights.cmpCode)} ${seg.cmpAvgSpd.toFixed(0)} km/h avg`
      : 'Speed telemetry unavailable';

    return `<article class="eci-card${isHero ? ' is-hero' : ''}" style="--eci-win-color:${seg.winnerColor};">`
      + `<div class="eci-card-top">`
      + `<div class="eci-rank-group">`
      + `<span class="eci-rank-badge">${isHero ? '#1 KEY SWING' : `#${idx + 1}`}</span>`
      + `<span class="eci-seg-label" title="${escapeHtml(seg.label)}">${escapeHtml(seg.label)}</span>`
      + `</div>`
      + `<span class="eci-delta-badge">${arrowSvg}<span class="eci-delta-driver">${escapeHtml(seg.winnerCode)}</span><span>${escapeHtml(deltaLabel)}</span></span>`
      + `</div>`
      + `<div class="eci-visual-row">`
      + `<div class="eci-track-box">${trackSvg}</div>`
      + `<div class="eci-metrics-col">`
      + `<div class="eci-bar-wrap">`
      + `<div class="eci-bar-meta"><span>${escapeHtml(seg.winnerCode)} ahead of ${escapeHtml(seg.loserCode)}</span><span>${barPct}% of max swing</span></div>`
      + `<div class="eci-bar-track"><div class="eci-bar-fill" style="width:${barPct}%;"></div></div>`
      + `</div>`
      + (sparkSvg
        ? `<div class="eci-spark-wrap"><div class="eci-spark-meta"><span>Speed Trace (km/h)</span><span>${spdSummary}</span></div>${sparkSvg}</div>`
        : `<div class="eci-spark-meta"><span>${spdSummary}</span></div>`)
      + `</div>`
      + `</div>`
      + `</article>`;
  }).join('');

  section.innerHTML = `<header class="eci-header">`
    + `<div>`
    + `<div class="eci-eyebrow"><span class="eci-eyebrow-dot"></span>TELEMETRY BREAKDOWN</div>`
    + `<h2 class="eci-title">Key Corner &amp; Minisector Insights</h2>`
    + `<p class="eci-subtitle">Top 5 of 25 track minisectors ranked by absolute time swing (|Δt|) between fastest clean laps</p>`
    + `</div>`
    + `<div class="eci-driver-legend">`
    + `<span class="eci-legend-item"><span class="eci-legend-swatch" style="background:${insights.refColor};"></span>${escapeHtml(insights.refCode)}</span>`
    + `<span class="eci-legend-item"><span class="eci-legend-swatch" style="background:${insights.cmpColor};"></span>${escapeHtml(insights.cmpCode)}</span>`
    + `</div>`
    + `</header>`
    + `<div class="eci-grid">${cardsHtml}</div>`;

  section.classList.remove('hidden');
}

store.subscribe((s, prev) => {
  if (s.telemetry !== prev?.telemetry || s.selectedDrivers !== prev?.selectedDrivers || s.theme !== prev?.theme) {
    renderEasyCornerInsights();
  }
  if (s.telemetry !== prev?.telemetry) {
    if (store.state.viewMode === 'sim') {
      simCtrl.syncFromStore();
    }
    const activeTab = els.viewTabs.find((b) => b.classList.contains('active'));
    glideTabPill(activeTab?.closest('.view-switcher'), activeTab, { animate: false });
  }
});

telCtrl = new TelemetryStudioController({ els, trackMap, easyTrackMap, telemetryCharts, setStatus, showError, showToast, onMatrixSync: syncMatrix, applyViewMode });

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  try { window.localStorage?.setItem('pitwall_theme', theme); } catch (_) { /* ignore */ }
  if (els.themeIcon) {
    els.themeIcon.innerHTML = theme === 'dark'
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  }
  if (els.themeLabel) els.themeLabel.textContent = theme === 'dark' ? 'Light' : 'Dark';
  if (store.state.analysis) {
    strategyCharts.renderAll({
      analysis: store.state.analysis, driversMap: getDriversMap(),
      fuelCorrectionEnabled: store.state.fuelCorrectionEnabled, showOutliers: store.state.showOutliers, theme,
    });
  }
  const lapColors = resolveTelemetryLapColors(store.state.telemetry?.laps || []);
  telemetryCharts.render({ telemetry: store.state.telemetry, lapColors, theme });
  trackMap.setData({ telemetry: store.state.telemetry, lapColors, theme });
  easyTrackMap.setData({ telemetry: store.state.telemetry, lapColors, theme });
}

const isRace = (s) => {
  const name = String(s?.session_name || '').toLowerCase();
  const type = String(s?.session_type || '').toLowerCase();
  return name === 'race' || (type === 'race' && !name.includes('sprint'));
};
const isTestingSession = (s) => /^day\s*\d+/i.test(String(s?.session_name || '').trim()) || String(s?.session_name || '').toLowerCase().includes('test');
const isTestingEvent = (ev) => {
  const sessions = ev?.sessions || [];
  return sessions.length > 0 && !sessions.some(isRace) && sessions.every(isTestingSession);
};

function pickDefaultSession(events = []) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const r = (events[i].sessions || []).find(isRace);
    if (r) return { meetingKey: events[i].meeting_key, sessionKey: r.session_key };
  }
  const ev = events[events.length - 1];
  const s = (ev?.sessions || [])[(ev?.sessions || []).length - 1];
  return s ? { meetingKey: ev.meeting_key, sessionKey: s.session_key } : null;
}

function findEventBySession(events = [], key) {
  for (const ev of events) {
    const s = (ev.sessions || []).find((x) => Number(x.session_key) === Number(key));
    if (s) return { event: ev, session: s };
  }
  return null;
}

function findMatchingEvent(events = [], prevEvent, prevSession = null) {
  if (!prevEvent) return null;
  const norm = (v) => String(v || '').trim().toLowerCase();
  const prevCountry = norm(prevEvent.country_name);
  const prevCircuit = norm(prevEvent.circuit_short_name);
  const prevLoc = norm(prevEvent.location);
  const candidates = events.filter((ev) => (
    (prevCountry && norm(ev.country_name) === prevCountry) ||
    (prevCircuit && norm(ev.circuit_short_name) === prevCircuit) ||
    (prevLoc && norm(ev.location) === prevLoc)
  ));
  if (!candidates.length) return null;
  const prevWasTesting = isTestingSession(prevSession) || isTestingEvent(prevEvent);
  const scoreEvent = (ev) => {
    const sessions = ev.sessions || [];
    const hasRace = sessions.some(isRace);
    const testingOnly = isTestingEvent(ev);
    const hasSessionMatch = Boolean(findMatchingSession(sessions, prevSession));
    if (prevWasTesting) {
      return (testingOnly ? 4 : 0) + (hasSessionMatch ? 2 : 0) + (hasRace ? 1 : 0);
    }
    return (hasRace ? 8 : 0) + (!testingOnly ? 4 : 0) + (hasSessionMatch ? 2 : 0);
  };
  return candidates.slice().sort((a, b) => scoreEvent(b) - scoreEvent(a))[0];
}

function findMatchingSession(sessions = [], prevSession) {
  if (!prevSession) return null;
  const norm = (v) => String(v || '').trim().toLowerCase();
  const prevName = norm(prevSession.session_name);
  const prevType = norm(prevSession.session_type);
  return sessions.find((s) => prevName && norm(s.session_name) === prevName)
    || sessions.find((s) => prevType && norm(s.session_type) === prevType)
    || null;
}

function updateBanner() {
  const found = findEventBySession(store.state.catalog?.events, store.state.sessionKey);
  if (!els.banner) return;
  if (!found) { els.banner.textContent = `${store.state.year} Season • Session #${store.state.sessionKey || '—'}`; return; }
  const { event, session } = found;
  const a = store.state.analysis;
  let lapsTxt = '';
  if (a?.total_laps_source === 'session' && Number(a.session_total_laps) > 0) {
    const sessLaps = Number(a.session_total_laps);
    const cmpLaps = Number(a.comparison_total_laps);
    lapsTxt = (cmpLaps > 0 && cmpLaps < sessLaps)
      ? ` • ${sessLaps} Laps (comparison ends L${cmpLaps})`
      : ` • ${sessLaps} Laps`;
  } else if (a?.total_laps_source === 'comparison_fallback' && Number(a.comparison_total_laps) > 0) {
    lapsTxt = ` • ${a.comparison_total_laps} Comparison Laps (session distance unavailable)`;
  } else if (a?.total_laps_source === 'comparison' && Number(a.comparison_total_laps) > 0) {
    lapsTxt = ` • ${a.comparison_total_laps} Comparison Laps`;
  } else if (a?.total_laps) {
    lapsTxt = ` • ${a.total_laps} Laps`;
  }
  els.banner.textContent = `${store.state.year} ${event.country_name} (${event.circuit_short_name || event.location}) • ${session.session_name}${lapsTxt}`;
}

function formatTestingDateShort(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function renderCatalogSelects() {
  const rawEvents = store.state.catalog?.events || [];
  const byKey = new Map();
  for (const ev of rawEvents) {
    const isTest = Boolean(ev.is_testing) || isTestingEvent(ev);
    let lbl;
    if (isTest) {
      const shortDt = formatTestingDateShort(ev.date_start || ev.sessions?.[0]?.date_start);
      const baseName = ev.country_name ? `${ev.country_name} Testing` : (ev.meeting_name || 'Testing');
      lbl = shortDt ? `${baseName} (${shortDt})` : baseName;
      byKey.set(`testing:${ev.meeting_key}`, { ev, lbl, isTest: true });
    } else {
      lbl = ev.country_name === ev.location ? `${ev.country_name} GP` : `${ev.country_name} — ${ev.location}`;
      const existing = byKey.get(lbl);
      if (!existing) {
        byKey.set(lbl, { ev, lbl, isTest: false });
      } else {
        const hasRaceNew = (ev.sessions || []).some(isRace);
        const hasRaceOld = (existing.ev.sessions || []).some(isRace);
        if (hasRaceNew && !hasRaceOld) byKey.set(lbl, { ev, lbl, isTest: false });
      }
    }
  }
  const entries = Array.from(byKey.values());
  const events = entries.map((x) => x.ev);
  const gpCount = entries.filter((x) => !x.isTest).length;
  if (els.catalogCountBadge) els.catalogCountBadge.textContent = `${gpCount} GPs`;
  if (!events.length) {
    els.eventSelect.innerHTML = '<option value="">No events found</option>';
    els.sessionSelect.innerHTML = '<option value="">No sessions</option>';
    return;
  }
  els.eventSelect.innerHTML = entries.map(({ ev, lbl }) => {
    return `<option value="${ev.meeting_key}" ${Number(ev.meeting_key) === Number(store.state.meetingKey) ? 'selected' : ''}>${escapeHtml(lbl)}</option>`;
  }).join('');
  const activeEv = events.find((e) => Number(e.meeting_key) === Number(store.state.meetingKey)) || events[0];
  els.sessionSelect.innerHTML = (activeEv?.sessions || []).map((s) => (
    `<option value="${s.session_key}" ${Number(s.session_key) === Number(store.state.sessionKey) ? 'selected' : ''}>${escapeHtml(s.session_name || s.session_type || `Session ${s.session_key}`)}</option>`
  )).join('');
  updateBanner();
}

function drawDrivers({ loading = false } = {}) { renderDriverGrid({ els, loading }); }

async function refreshAnalysis({ keepLoading = false } = {}) {
  const { sessionKey, selectedDrivers, fuelEffect, iqrK, pitLoss } = store.state;
  if (!sessionKey) return false;
  if (!selectedDrivers.length) {
    store.update({ analysis: null }, { syncUrl: true });
    renderStrategy();
    setStatus('Select drivers', false);
    return false;
  }
  analysisAbort?.abort();
  analysisAbort = new AbortController();
  const skeletonTargets = [els.easyReadoutCard, els.easyMetricsGrid, els.easyTelemetryCard, els.strategyWorkspace, els.telemetryWorkspace];
  setSkeletonLoading(skeletonTargets, true);
  if (els.easySamplePill) { els.easySamplePill.textContent = 'Analyzing…'; els.easySamplePill.className = 'confidence-pill conf-med'; }
  if (els.readoutConfidencePill) { els.readoutConfidencePill.textContent = 'Analyzing…'; els.readoutConfidencePill.className = 'confidence-pill conf-med'; }
  setStatus('Analyzing pace & wear…', true);
  showError('');
  try {
    const analysis = await withTransientRetry(
      () => fetchSessionAnalysis(sessionKey, { drivers: selectedDrivers, fuelEffect, iqrK, pitLoss }, analysisAbort.signal),
      {
        signal: analysisAbort.signal,
        onRetry: (nextAttempt, maxAttempts) => {
          setStatus(`Upstream busy — retrying analysis (${nextAttempt}/${maxAttempts})…`, true);
          showError('');
        },
      },
    );
    showError('');
    if (lastFailedRequest?.kind === 'analysis') lastFailedRequest = null;
    store.update({ analysis }, { syncUrl: true, notify: false });
    updateBanner();
    store.update({}, { syncUrl: false, notify: true });
    renderStrategy();
    setSkeletonLoading(skeletonTargets, false);
    if (!keepLoading || !(analysis.laps || []).length) setStatus('Ready', false);
    return true;
  } catch (err) {
    setSkeletonLoading(skeletonTargets, false);
    if (err.name !== 'AbortError') {
      lastFailedRequest = { kind: 'analysis', sessionKey, year: store.state.year };
      if (els.easySamplePill) { els.easySamplePill.textContent = 'Error'; els.easySamplePill.className = 'confidence-pill conf-low'; }
      if (els.readoutConfidencePill) { els.readoutConfidencePill.textContent = 'Error'; els.readoutConfidencePill.className = 'confidence-pill conf-low'; }
      setStatus('Error', false);
      showError(`Analysis error: ${err.message}`);
    }
    return false;
  }
}

async function compareFastestLapsWithRetry(opts = {}) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await telCtrl.compareFastestLaps(opts);
    const hasTel = Boolean(store.state.telemetry?.laps?.length);
    if (hasTel) {
      showError('');
      return true;
    }
    const errTxt = els.errorBannerText ? els.errorBannerText.textContent : (els.errorBanner?.textContent || '');
    const hasErr = Boolean(errTxt && !els.errorBanner?.classList.contains('hidden'));
    if (!hasErr || attempt >= maxAttempts || !isTransientError(errTxt)) {
      return false;
    }
    setStatus(`Upstream busy — retrying telemetry (${attempt + 1}/${maxAttempts})…`, true);
    showError('');
    await sleepWithAbort(750 * attempt);
  }
  return Boolean(store.state.telemetry?.laps?.length);
}

async function syncAnalysisAndTelemetry({ autoCompare = true } = {}) {
  if (!store.state.selectedDrivers.length) {
    analysisAbort?.abort();
    store.update({ analysis: null, telemetryLapIds: [], telemetry: null }, { syncUrl: true });
    renderStrategy();
    telCtrl.clearComparison({ syncUrl: true });
    setStatus('Select drivers', false);
    return;
  }
  if (autoCompare) {
    telCtrl.clearComparison({ syncUrl: false });
  }
  const ok = await refreshAnalysis({ keepLoading: autoCompare });
  if (!ok) return;
  if (autoCompare) {
    await compareFastestLapsWithRetry({ scroll: false, switchView: false });
  }
}

async function loadSession(sessionKey, { autoTel = false } = {}) {
  const targetKey = Number(sessionKey);
  if (sessionInFlight && sessionInFlight.sessionKey === targetKey && sessionInFlight.autoTel === Boolean(autoTel)) {
    return sessionInFlight.promise;
  }
  const run = (async () => {
    const mySeq = ++sessionLoadSeq;
  if (Number(sessionKey) !== Number(store.state.sessionKey)) {
    analysisAbort?.abort();
    store.update({ sessionKey: Number(sessionKey), driversRoster: [], analysis: null, telemetryLapIds: [], telemetry: null }, { syncUrl: false, notify: false });
    updateBanner();
    renderStrategy();
    telCtrl?.clearComparison({ syncUrl: false });
  }
  setStatus('Loading drivers…', true);
  showError('');
  store.update({ loadError: null, shareUnavailableReason: null }, { syncUrl: false, notify: false });
  syncShareLinkAvailability();
  simCtrl?.clearLoadError();
  drawDrivers({ loading: true });
  try {
    const resp = await withTransientRetry(
      () => fetchSessionDrivers(sessionKey),
      {
        onRetry: (nextAttempt, maxAttempts) => {
          if (mySeq === sessionLoadSeq) {
            setStatus(`Upstream busy — retrying drivers (${nextAttempt}/${maxAttempts})…`, true);
            showError('');
          }
        },
      },
    );
    if (mySeq !== sessionLoadSeq) return;
    const roster = (resp.drivers || []).map((d) => ({
      ...d, driver_number: Number(d.driver_number),
      driver_code: d.driver_code || d.name_acronym || String(d.driver_number),
      team_colour: normalizeHexColor(d.team_colour),
    }));
    for (const d of roster) {
      knownDriverLabels.set(Number(d.driver_number), `${d.driver_code} (#${d.driver_number})`);
    }
    const valid = new Set(roster.map((d) => d.driver_number));
    const prevSelected = store.state.selectedDrivers.slice(0, 2);
    let active = prevSelected.filter((n) => valid.has(Number(n)));
    const dropped = prevSelected.filter((n) => !valid.has(Number(n)));
    if (dropped.length > 0 && roster.length > 0) {
      const droppedTxt = dropped.map((n) => knownDriverLabels.get(Number(n)) || `#${n}`).join(', ');
      const fromUrl = store.state.explicitDriversFromUrl;
      if (!active.length) {
        appendNotice(
          fromUrl
            ? `Requested driver(s) ${droppedTxt} in URL were not found in this session — switched to default comparison.`
            : `${droppedTxt} did not participate in this session — switched to default comparison.`
        );
      } else {
        const keptTxt = active.map((n) => knownDriverLabels.get(Number(n)) || `#${n}`).join(', ');
        appendNotice(
          fromUrl
            ? `Requested driver ${droppedTxt} in URL was not found in this session — showing ${keptTxt}.`
            : `${droppedTxt} did not participate in this session — showing ${keptTxt}.`
        );
      }
    }
    if (!active.length && roster.length) active = valid.has(14) && valid.has(55) ? [14, 55] : roster.slice(0, Math.min(2, roster.length)).map((d) => d.driver_number);
    const activeSet = new Set(active.map(Number));
    const consistentLapIds = (store.state.telemetryLapIds || []).filter((id) => activeSet.has(Number(String(id).split(':')[0])));
    store.update({
      sessionKey: Number(sessionKey),
      driversRoster: roster,
      selectedDrivers: active,
      telemetryLapIds: consistentLapIds,
      explicitDriversFromUrl: false,
    });
    drawDrivers();
    if (!roster.length) {
      store.update({ analysis: null, telemetry: null, telemetryLapIds: [] }, { syncUrl: false, notify: false });
      renderStrategy();
      renderEmptyDriversState('No drivers available for this session yet.');
      setStatus('No drivers', false);
      return;
    }
    const shouldAutoCompare = (!autoTel || !consistentLapIds.length) && active.length > 0;
    const ok = await refreshAnalysis({ keepLoading: Boolean((autoTel && consistentLapIds.length) || shouldAutoCompare) });
    if (mySeq !== sessionLoadSeq) return;
    if (!ok) return;
    let telFailed = false;
    if (autoTel && consistentLapIds.length) {
      await telCtrl.refresh();
      telFailed = Boolean(els.errorBanner && !els.errorBanner.classList.contains('hidden') && els.errorBannerText?.textContent?.trim());
    } else if (shouldAutoCompare) {
      const telOk = await compareFastestLapsWithRetry({ scroll: false, switchView: false });
      telFailed = !telOk && Boolean(els.errorBanner && !els.errorBanner.classList.contains('hidden') && els.errorBannerText?.textContent?.trim());
    } else {
      telCtrl.render();
    }
    if (mySeq !== sessionLoadSeq) return;
    if (lastFailedRequest?.kind === 'session' && Number(lastFailedRequest.sessionKey) === targetKey) {
      lastFailedRequest = null;
    }
    if (telFailed) {
      lastFailedRequest = { kind: 'analysis', sessionKey: targetKey, year: store.state.year };
      setStatus('Error', false);
    } else {
      showError('');
      if (!window.echarts) setStatus('Charts unavailable (CDN blocked)', false);
    }
  } catch (err) {
    if (mySeq !== sessionLoadSeq) return;
    const msg = `Failed to load session ${sessionKey}: ${err.message}`;
    lastFailedRequest = { kind: 'session', sessionKey: targetKey, autoTel: Boolean(autoTel), year: store.state.year };
    store.update({ loadError: msg, shareUnavailableReason: `Share link unavailable: ${msg}` }, { syncUrl: false, notify: false });
    syncShareLinkAvailability();
    simCtrl?.showLoadError(msg);
    drawDrivers({ loading: false });
    setStatus('Error', false);
    showError(msg);
  }
  })();
  sessionInFlight = { sessionKey: targetKey, autoTel: Boolean(autoTel), promise: run };
  try {
    return await run;
  } finally {
    if (sessionInFlight?.promise === run) sessionInFlight = null;
  }
}

async function loadYearCatalog(year, { preserve = true, isSeasonSwitch = false, historyMode = 'replace' } = {}) {
  const targetYear = Number(year);
  if (!isSeasonSwitch && catalogInFlight && catalogInFlight.year === targetYear) {
    return catalogInFlight.promise;
  }
  const myCatalogSeq = ++catalogLoadSeq;
  if (isSeasonSwitch) {
    sessionLoadSeq += 1;
    analysisAbort?.abort();
    topDriversAbort?.abort();
    setYearSelectValue(targetYear);
  }
  const run = (async () => {
    const prevFound = findEventBySession(store.state.catalog?.events, store.state.sessionKey);
  const requestedSessionKey = store.state.sessionKey;
  const explicitSessionFromUrl = store.state.explicitSessionFromUrl;
  setStatus(`Loading ${targetYear} catalog…`, true);
  showError('');
  if (isSeasonSwitch) {
    showNotice('');
    store.update({ driversRoster: [], analysis: null, telemetry: null, telemetryLapIds: [] }, { syncUrl: false, notify: false });
    renderStrategy();
    telCtrl?.clearComparison({ syncUrl: false });
    renderEasyCornerInsights();
    simCtrl?.resetForSeasonSwitch(targetYear, 'Loading…');
    if (els.eventSelect) els.eventSelect.innerHTML = '<option value="">Loading events…</option>';
    if (els.sessionSelect) els.sessionSelect.innerHTML = '<option value="">—</option>';
    drawDrivers({ loading: true });
    if (els.banner) els.banner.textContent = `${targetYear} Season • Loading…`;
  }
  try {
    const catalog = await withTransientRetry(
      () => fetchCatalog(targetYear),
      {
        onRetry: (nextAttempt, maxAttempts) => {
          if (myCatalogSeq !== catalogLoadSeq) return;
          setStatus(`Upstream busy — retrying ${targetYear} catalog (${nextAttempt}/${maxAttempts})…`, true);
          showError('');
        },
      },
    );
    if (myCatalogSeq !== catalogLoadSeq) return;
    if (lastFailedRequest?.kind === 'catalog' && Number(lastFailedRequest.year) === targetYear) {
      lastFailedRequest = null;
    }
    showError('');
    const events = catalog.events || [];
    let picked = preserve && requestedSessionKey ? findEventBySession(events, requestedSessionKey) : null;
    if (picked) {
      picked = { meetingKey: picked.event.meeting_key, sessionKey: picked.session.session_key };
    } else if (isSeasonSwitch && prevFound) {
      const matchedEv = findMatchingEvent(events, prevFound.event, prevFound.session);
      if (matchedEv) {
        const matchedSess = findMatchingSession(matchedEv.sessions || [], prevFound.session);
        if (matchedSess) {
          picked = { meetingKey: matchedEv.meeting_key, sessionKey: matchedSess.session_key };
        } else {
          const sList = matchedEv.sessions || [];
          const fallbackSess = sList.find(isRace) || sList[sList.length - 1];
          if (fallbackSess) {
            picked = { meetingKey: matchedEv.meeting_key, sessionKey: fallbackSess.session_key };
            const testingSuffix = isTestingSession(fallbackSess) ? ' (Pre-Season Testing)' : '';
            showNotice(`${prevFound.session.session_name} was not held in ${targetYear} ${matchedEv.country_name} — switched to ${fallbackSess.session_name}${testingSuffix}.`);
          }
        }
      }
      if (!picked) {
        picked = pickDefaultSession(events);
        const fb = findEventBySession(events, picked?.sessionKey);
        showNotice(`${prevFound.event.country_name} GP is not available in ${targetYear} — switched to ${fb?.event?.country_name || 'default'} (${fb?.session?.session_name || 'Race'}).`);
      }
    } else {
      picked = pickDefaultSession(events);
      if (explicitSessionFromUrl && requestedSessionKey && !isSeasonSwitch) {
        const fb = findEventBySession(events, picked?.sessionKey);
        appendNotice(`Session #${requestedSessionKey} was not found in ${targetYear} — fell back to ${fb?.event?.country_name || 'default'} (${fb?.session?.session_name || 'Race'}).`);
      }
    }

    const changed = Number(picked?.sessionKey) !== Number(requestedSessionKey);
    setYearSelectValue(targetYear);
    store.update({
      year: targetYear, catalog,
      meetingKey: picked?.meetingKey ?? null, sessionKey: picked?.sessionKey ?? null,
      explicitSessionFromUrl: false,
      loadError: null,
      shareUnavailableReason: null,
      ...(changed ? { driversRoster: [], analysis: null, telemetryLapIds: [], telemetry: null } : {}),
    }, { historyMode });
    syncShareLinkAvailability();
    renderCatalogSelects();
    if (picked?.sessionKey) await loadSession(picked.sessionKey, { autoTel: !changed && store.state.telemetryLapIds.length > 0 });
    else {
      drawDrivers({ loading: false });
      renderStrategy();
      if (els.banner) els.banner.textContent = `${targetYear} Season • No events available yet`;
      showNotice(`No events are currently available for the ${targetYear} season.`);
      setStatus('No sessions', false);
    }
  } catch (err) {
    if (myCatalogSeq !== catalogLoadSeq) return;
    const msg = `Failed to load ${targetYear} season catalog: ${err.message}`;
    lastFailedRequest = {
      kind: 'catalog',
      year: targetYear,
      preserve: Boolean(preserve),
      isSeasonSwitch: Boolean(isSeasonSwitch),
      historyMode,
    };
    store.update({
      loadError: msg,
      shareUnavailableReason: `Share link unavailable: failed to load ${targetYear} season catalog`,
    }, { syncUrl: false, notify: false });
    syncShareLinkAvailability();
    if (els.eventSelect) els.eventSelect.innerHTML = '<option value="">Failed to load events</option>';
    if (els.sessionSelect) els.sessionSelect.innerHTML = '<option value="">Unavailable</option>';
    if (isSeasonSwitch) {
      if (els.banner) els.banner.textContent = `${targetYear} Season • Failed to load`;
      simCtrl?.resetForSeasonSwitch(targetYear, 'Failed to load — retry');
    }
    drawDrivers({ loading: false });
    setStatus('Error', false);
    showError(msg);
  }
  })();
  catalogInFlight = { year: targetYear, promise: run };
  try {
    return await run;
  } finally {
    if (catalogInFlight?.promise === run) catalogInFlight = null;
  }
}

function bindEvents() {
  els.viewTabs.forEach((b, idx) => {
    b.addEventListener('click', () => { store.update({ viewMode: b.dataset.view }, { historyMode: 'push' }); applyViewMode(b.dataset.view, { scrollTop: true }); });
    b.addEventListener('keydown', (e) => {
      const n = els.viewTabs.length;
      if (!n) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % n;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + n) % n;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = n - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const targetTab = els.viewTabs[nextIdx];
        if (targetTab) {
          store.update({ viewMode: targetTab.dataset.view }, { historyMode: 'push' });
          applyViewMode(targetTab.dataset.view, { scrollTop: true });
          targetTab.focus();
        }
      }
    });
    if (b.dataset.view === 'sim') {
      b.addEventListener('mouseenter', () => simCtrl?.prefetchActive());
      b.addEventListener('focus', () => simCtrl?.prefetchActive());
    }
  });
  els.themeToggle?.addEventListener('click', () => { const n = store.state.theme === 'dark' ? 'light' : 'dark'; store.update({ theme: n }, { syncUrl: false }); applyTheme(n); });
  els.shareLinkBtn?.addEventListener('click', () => {
    if (store.state.shareUnavailableReason) {
      showToast(store.state.shareUnavailableReason);
      return;
    }
    copyShareLink(showToast);
  });
  els.exportCsvBtn?.addEventListener('click', () => exportCleanedCsv(showToast));
  els.noticeDismissBtn?.addEventListener('click', () => {
    store.update({ urlWarnings: [] }, { syncUrl: false, notify: false });
    showNotice('');
  });
  els.yearSelect?.addEventListener('change', (e) => loadYearCatalog(Number.parseInt(e.target.value, 10), { preserve: true, isSeasonSwitch: true, historyMode: 'push' }));
  els.eventSelect?.addEventListener('change', async (e) => {
    const meetingKey = Number.parseInt(e.target.value, 10);
    const ev = (store.state.catalog?.events || []).find((x) => Number(x.meeting_key) === meetingKey);
    const sList = ev?.sessions || [];
    const race = sList.find(isRace) || sList[sList.length - 1];
    if (!race) return;
    showNotice('');
    showError('');
    analysisAbort?.abort();
    topDriversAbort?.abort();
    store.update({ meetingKey, sessionKey: race.session_key, driversRoster: [], analysis: null, telemetryLapIds: [], telemetry: null }, { historyMode: 'push' });
    renderCatalogSelects();
    renderStrategy();
    telCtrl?.clearComparison({ syncUrl: false });
    await loadSession(race.session_key);
  });
  els.sessionSelect?.addEventListener('change', async (e) => {
    const k = Number.parseInt(e.target.value, 10);
    if (!Number.isFinite(k)) return;
    showNotice('');
    showError('');
    analysisAbort?.abort();
    topDriversAbort?.abort();
    store.update({ sessionKey: k, driversRoster: [], analysis: null, telemetryLapIds: [], telemetry: null }, { historyMode: 'push' });
    updateBanner();
    renderStrategy();
    telCtrl?.clearComparison({ syncUrl: false });
    await loadSession(k);
  });

  els.driverGrid?.addEventListener('click', async (e) => {
    const dNum = Number.parseInt(e.target.closest('.driver-tile')?.dataset?.driver, 10);
    if (!Number.isFinite(dNum)) return;
    const cur = store.state.selectedDrivers.slice();
    const idx = cur.indexOf(dNum);
    if (idx >= 0) {
      cur.splice(idx, 1);
    } else if (cur.length >= 2) {
      showToast('Compare 2 drivers — deselect one first');
      return;
    } else {
      cur.push(dNum);
    }
    topDriversAbort?.abort();
    if (cur.length > 0) showNotice('');
    const curSet = new Set(cur.map(Number));
    const keptLaps = (store.state.telemetryLapIds || []).filter((id) => curSet.has(Number(String(id).split(':')[0])));
    store.update({ selectedDrivers: cur, telemetryLapIds: keptLaps }, { historyMode: 'push' });
    drawDrivers();
    await syncAnalysisAndTelemetry();
  });
  els.resetDriversBtn?.addEventListener('click', async () => {
    if (!store.state.sessionKey) return;
    topDriversAbort?.abort();
    topDriversAbort = new AbortController();
    setStatus('Finding top 2 drivers…', true);
    setButtonProgress(els.resetDriversBtn, true, 'Finding…');
    showNotice('');
    showError('');
    try {
      const resp = await withTransientRetry(
        () => fetchTopDrivers(store.state.sessionKey, 2, topDriversAbort.signal),
        {
          signal: topDriversAbort.signal,
          onRetry: (nextAttempt, maxAttempts) => {
            setStatus(`Upstream busy — retrying Top 2 (${nextAttempt}/${maxAttempts})…`, true);
            showError('');
          },
        },
      );
      const topIds = (resp.driver_numbers || []).map(Number).filter((n) => Number.isFinite(n));
      const fallback = store.state.driversRoster.slice(0, 2).map((d) => d.driver_number);
      const nextDrivers = topIds.length ? topIds : fallback;
      const nextSet = new Set(nextDrivers.map(Number));
      const keptLaps = (store.state.telemetryLapIds || []).filter((id) => nextSet.has(Number(String(id).split(':')[0])));
      store.update({ selectedDrivers: nextDrivers, telemetryLapIds: keptLaps }, { historyMode: 'push' });
      drawDrivers();
      await syncAnalysisAndTelemetry();
    } catch (err) {
      if (err.name !== 'AbortError') {
        setStatus('Error', false);
        showError(`Top 2 lookup failed: ${err.message}`);
      }
    } finally {
      setButtonProgress(els.resetDriversBtn, false);
    }
  });
  bindHoldToConfirm(els.clearDriversBtn, {
    durationMs: 650,
    onShortPress: () => showToast('Hold Clear briefly to clear drivers'),
    onConfirm: async () => {
      topDriversAbort?.abort();
      store.update({ selectedDrivers: [], telemetryLapIds: [] }, { historyMode: 'push' });
      drawDrivers();
      await syncAnalysisAndTelemetry();
    },
  });

  els.fuelToggle?.addEventListener('change', (e) => {
    const on = Boolean(e.target.checked);
    els.fuelValueLabel.textContent = on ? `${Number(store.state.fuelEffect).toFixed(3)} s/lap` : 'OFF (Raw)';
    store.update({ fuelCorrectionEnabled: on });
    renderStrategy();
  });
  els.fuelSlider?.addEventListener('input', (e) => {
    const val = Number.parseFloat(e.target.value);
    if (!Number.isFinite(val)) return;
    const on = val > 0;
    els.fuelToggle.checked = on;
    els.fuelValueLabel.textContent = on ? `${val.toFixed(3)} s/lap` : 'OFF (Raw)';
    store.update({ fuelEffect: Number(val.toFixed(3)), fuelCorrectionEnabled: on });
    window.clearTimeout(fuelTimer);
    fuelTimer = window.setTimeout(refreshAnalysis, 180);
  });
  els.outliersToggle?.addEventListener('change', (e) => { store.update({ showOutliers: Boolean(e.target.checked) }); renderStrategy(); });
  els.pitLossInput?.addEventListener('input', (e) => {
    const val = Number.parseFloat(e.target.value);
    if (!Number.isFinite(val) || val < 1 || val > 120) return;
    store.update({ pitLoss: Number(val.toFixed(1)) });
    if (els.pitLossBadge) els.pitLossBadge.textContent = `Pit Loss: ${val.toFixed(1)}s`;
    window.clearTimeout(pitTimer);
    pitTimer = window.setTimeout(refreshAnalysis, 220);
  });

  bindOriginMenu({
    trigger: els.readoutGuideToggle,
    menu: els.readoutGuide,
    origin: 'top right',
    onToggle: (open) => {
      if (els.readoutGuideToggle) els.readoutGuideToggle.textContent = open ? 'Hide details' : 'Model details & guide';
    },
  });
  bindOriginMenu({
    trigger: els.cleaningBadge,
    menu: els.cleaningBreakdown,
    container: els.cleaningPillContainer,
    origin: 'top left',
  });
  yearSelectCtrl = enhanceSelectWithOriginMenu(els.yearSelect);
  enhanceSelectWithOriginMenu(els.eventSelect);
  enhanceSelectWithOriginMenu(els.sessionSelect);
  els.mobileControlsToggle?.addEventListener('click', () => {
    const collapsed = els.controlRail?.classList.toggle('is-mobile-collapsed');
    els.mobileControlsToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    const svgGear = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:6px"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>';
    els.mobileControlsToggle.innerHTML = collapsed
      ? `${svgGear}Session, Drivers &amp; Cleaning Controls`
      : `${svgGear}Hide Session, Drivers &amp; Cleaning Controls`;
  });
  els.retryLoadBtn?.addEventListener('click', () => {
    const req = lastFailedRequest;
    if (req?.kind === 'catalog') {
      loadYearCatalog(req.year, {
        preserve: req.preserve,
        isSeasonSwitch: req.isSeasonSwitch,
        historyMode: req.historyMode,
      });
    } else if (req?.kind === 'session') {
      loadSession(req.sessionKey, { autoTel: req.autoTel });
    } else if (req?.kind === 'analysis') {
      syncAnalysisAndTelemetry({ autoCompare: !store.state.telemetryLapIds.length });
    } else {
      loadYearCatalog(store.state.year, { preserve: true });
    }
  });

  document.getElementById('deg-studio-details')?.addEventListener('toggle', () => {
    window.requestAnimationFrame(() => strategyCharts.resize());
  });
  els.easyTelemetryDetails?.addEventListener('toggle', () => {
    window.requestAnimationFrame(() => { telemetryCharts.resize(); easyTrackMap.resize(); });
  });
  const switchToAdvanced = () => { store.update({ viewMode: 'combined' }); applyViewMode('combined', { scrollTop: true }); };
  els.easyToAdvancedBtn?.addEventListener('click', switchToAdvanced);
  els.easyTelemetryToAdvancedBtn?.addEventListener('click', switchToAdvanced);

  bindMatrixEvents({ els, onToggleLap: (t) => telCtrl.toggleLap(t) });
  telCtrl.bindEvents();
  for (const sBtn of els.speedBtns || []) {
    sBtn.addEventListener('click', () => {
      const spd = Number.parseFloat(sBtn.dataset.speed);
      if (Number.isFinite(spd)) syncPlaybackSpeedAria(spd);
    });
  }
  syncPlaybackSpeedAria(store.state.playback?.speed || 1);
  window.addEventListener('resize', () => {
    strategyCharts.resize(); telemetryCharts.resize(); trackMap.resize(); easyTrackMap.resize();
    const activeTab = els.viewTabs.find((b) => b.classList.contains('active'));
    glideTabPill(activeTab?.closest('.view-switcher'), activeTab, { animate: false });
  });
  window.addEventListener('popstate', async () => {
    const prevYear = store.state.year;
    const prevSession = store.state.sessionKey;
    const prevDrivers = store.state.selectedDrivers.join(',');
    const prevLaps = store.state.telemetryLapIds.join(',');
    store.initFromUrl();
    setYearSelectValue(store.state.year);
    if (els.fuelToggle) els.fuelToggle.checked = Boolean(store.state.fuelCorrectionEnabled);
    if (els.fuelSlider) els.fuelSlider.value = Number(store.state.fuelEffect).toFixed(3);
    if (els.fuelValueLabel) els.fuelValueLabel.textContent = store.state.fuelCorrectionEnabled ? `${Number(store.state.fuelEffect).toFixed(3)} s/lap` : 'OFF (Raw)';
    if (els.outliersToggle) els.outliersToggle.checked = Boolean(store.state.showOutliers);
    if (els.pitLossInput) els.pitLossInput.value = Number(store.state.pitLoss).toFixed(1);
    applyViewMode(store.state.viewMode, { animatePill: false });
    if (Number(store.state.year) !== Number(prevYear)) {
      await loadYearCatalog(store.state.year, { preserve: true, isSeasonSwitch: false, historyMode: 'replace' });
    } else if (Number(store.state.sessionKey) !== Number(prevSession)) {
      const ev = findEventBySession(store.state.catalog?.events, store.state.sessionKey)?.event;
      if (ev) store.update({ meetingKey: ev.meeting_key }, { syncUrl: false, notify: false });
      renderCatalogSelects();
      await loadSession(store.state.sessionKey, { autoTel: store.state.telemetryLapIds.length > 0 });
    } else if (store.state.selectedDrivers.join(',') !== prevDrivers || store.state.telemetryLapIds.join(',') !== prevLaps) {
      drawDrivers();
      await syncAnalysisAndTelemetry({ autoCompare: !store.state.telemetryLapIds.length });
      if (store.state.telemetryLapIds.length) await telCtrl.refresh();
    }
    if (store.state.urlWarnings?.length) {
      appendNotice(store.state.urlWarnings.join(' '));
    }
  });
}

async function bootstrap() {
  if (bootstrapStarted) return;
  bootstrapStarted = true;
  store.initFromUrl();
  simCtrl?.syncFromStore();
  if (store.state.urlWarnings?.length) {
    showNotice(store.state.urlWarnings.join(' '));
  }
  setYearSelectValue(store.state.year);
  if (els.fuelToggle) els.fuelToggle.checked = Boolean(store.state.fuelCorrectionEnabled);
  if (els.fuelSlider) els.fuelSlider.value = Number(store.state.fuelEffect).toFixed(3);
  if (els.fuelValueLabel) els.fuelValueLabel.textContent = store.state.fuelCorrectionEnabled ? `${Number(store.state.fuelEffect).toFixed(3)} s/lap` : 'OFF (Raw)';
  if (els.outliersToggle) els.outliersToggle.checked = Boolean(store.state.showOutliers);
  if (els.pitLossInput) els.pitLossInput.value = Number(store.state.pitLoss).toFixed(1);
  applyTheme(store.state.theme);
  applyViewMode(store.state.viewMode);
  if (window.matchMedia('(max-width: 720px)').matches) {
    for (const id of ['readout-context-details', 'kpi-strip-details', 'deg-studio-details', 'lap-matrix-details']) {
      document.getElementById(id)?.removeAttribute('open');
    }
  } else if (store.state.viewMode === 'combined') {
    document.getElementById('lap-matrix-details')?.removeAttribute('open');
  }
  strategyCharts.init();
  ensureStrategyCdnFallback();
  telemetryCharts.init(store.state.theme);
  trackMap.draw();
  easyTrackMap.draw();
  bindEvents();
  renderEasyCornerInsights();
  await loadYearCatalog(store.state.year, { preserve: true });
  if (store.state.urlWarnings?.length) {
    appendNotice(store.state.urlWarnings.join(' '));
  }
  const idlePrefetch = () => {
    // Only prefetch Sim replay data automatically when Sim view is active.
    if (store.state.viewMode === 'sim') simCtrl?.prefetchActive();
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(idlePrefetch, { timeout: 2500 });
  } else {
    window.setTimeout(idlePrefetch, 1200);
  }
}

bootstrap();
