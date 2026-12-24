import { fetchCatalog, fetchSessionDrivers, fetchSessionAnalysis, fetchTopDrivers } from './api.js';
import { store, normalizeHexColor } from './state.js';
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
let fuelTimer = null;
let pitTimer = null;
let wasLoadingStatus = false;
const knownDriverLabels = new Map();

const setStatus = (t, on = false) => {
  if (!els.statusPill) return;
  const showCheck = !on && t === 'Ready' && wasLoadingStatus;
  wasLoadingStatus = Boolean(on);
  renderStatusWithCheck(els.statusPill, t, { showCheck, isLoading: Boolean(on) });
};
const showError = (m) => { if (els.errorBanner) { if (els.errorBannerText) els.errorBannerText.textContent = m || ''; else els.errorBanner.textContent = m || ''; els.errorBanner.classList.toggle('hidden', !m); } };
const showNotice = (m) => { if (els.noticeBanner) { if (els.noticeBannerText) els.noticeBannerText.textContent = m || ''; else els.noticeBanner.textContent = m || ''; els.noticeBanner.classList.toggle('hidden', !m); } };
const appendNotice = (m) => {
  if (!m) return;
  const cur = els.noticeBannerText?.textContent?.trim() || '';
  if (!cur || els.noticeBanner?.classList.contains('hidden')) showNotice(m);
  else if (!cur.includes(m)) showNotice(`${cur} ${m}`);
};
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
store.subscribe((s, prev) => {
  if (s.telemetry !== prev?.telemetry) {
    simCtrl.syncFromStore();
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
  const lapsTxt = store.state.analysis?.total_laps ? ` • ${store.state.analysis.total_laps} Laps` : '';
  els.banner.textContent = `${store.state.year} ${event.country_name} (${event.circuit_short_name || event.location}) • ${session.session_name}${lapsTxt}`;
}

function renderCatalogSelects() {
  const rawEvents = store.state.catalog?.events || [];
  const byLabel = new Map();
  for (const ev of rawEvents) {
    const lbl = ev.country_name === ev.location ? `${ev.country_name} GP` : `${ev.country_name} — ${ev.location}`;
    const existing = byLabel.get(lbl);
    if (!existing) {
      byLabel.set(lbl, { ev, lbl });
    } else {
      const hasRaceNew = (ev.sessions || []).some(isRace);
      const hasRaceOld = (existing.ev.sessions || []).some(isRace);
      if (hasRaceNew && !hasRaceOld) byLabel.set(lbl, { ev, lbl });
    }
  }
  const events = Array.from(byLabel.values()).map((x) => x.ev);
  if (els.catalogCountBadge) els.catalogCountBadge.textContent = `${events.length} GPs`;
  if (!events.length) {
    els.eventSelect.innerHTML = '<option value="">No events found</option>';
    els.sessionSelect.innerHTML = '<option value="">No sessions</option>';
    return;
  }
  els.eventSelect.innerHTML = Array.from(byLabel.values()).map(({ ev, lbl }) => {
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
    const analysis = await fetchSessionAnalysis(sessionKey, { drivers: selectedDrivers, fuelEffect, iqrK, pitLoss }, analysisAbort.signal);
    store.update({ analysis }, { syncUrl: true });
    updateBanner();
    renderStrategy();
    setSkeletonLoading(skeletonTargets, false);
    if (!keepLoading) setStatus('Ready', false);
    return true;
  } catch (err) {
    setSkeletonLoading(skeletonTargets, false);
    if (err.name !== 'AbortError') {
      if (els.easySamplePill) { els.easySamplePill.textContent = 'Error'; els.easySamplePill.className = 'confidence-pill conf-low'; }
      if (els.readoutConfidencePill) { els.readoutConfidencePill.textContent = 'Error'; els.readoutConfidencePill.className = 'confidence-pill conf-low'; }
      setStatus('Error', false);
      showError(`Analysis error: ${err.message}`);
    }
    return false;
  }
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
    await telCtrl.compareFastestLaps({ scroll: false, switchView: false });
  }
}

async function loadSession(sessionKey, { autoTel = false } = {}) {
  setStatus('Loading drivers…', true);
  showError('');
  drawDrivers({ loading: true });
  try {
    const resp = await fetchSessionDrivers(sessionKey);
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
    if (dropped.length > 0) {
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
    store.update({ sessionKey: Number(sessionKey), driversRoster: roster, selectedDrivers: active, explicitDriversFromUrl: false });
    drawDrivers();
    const shouldAutoCompare = !autoTel && active.length > 0;
    const ok = await refreshAnalysis({ keepLoading: Boolean((autoTel && store.state.telemetryLapIds.length) || shouldAutoCompare) });
    if (!ok) return;
    if (autoTel && store.state.telemetryLapIds.length) await telCtrl.refresh();
    else if (shouldAutoCompare) await telCtrl.compareFastestLaps({ scroll: false, switchView: false });
    else telCtrl.render();
  } catch (err) {
    drawDrivers({ loading: false });
    setStatus('Error', false);
    showError(`Failed to load session ${sessionKey}: ${err.message}`);
  }
}

async function loadYearCatalog(year, { preserve = true, isSeasonSwitch = false } = {}) {
  const prevFound = findEventBySession(store.state.catalog?.events, store.state.sessionKey);
  const requestedSessionKey = store.state.sessionKey;
  const explicitSessionFromUrl = store.state.explicitSessionFromUrl;
  setStatus(`Loading ${year} catalog…`, true);
  showError('');
  if (isSeasonSwitch) {
    showNotice('');
    analysisAbort?.abort();
    store.update({ driversRoster: [], analysis: null, telemetry: null, telemetryLapIds: [] }, { syncUrl: false, notify: false });
    drawDrivers({ loading: true });
    if (els.banner) els.banner.textContent = `${year} Season • Loading…`;
  }
  try {
    const catalog = await fetchCatalog(year);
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
            showNotice(`${prevFound.session.session_name} was not held in ${year} ${matchedEv.country_name} — switched to ${fallbackSess.session_name}${testingSuffix}.`);
          }
        }
      }
      if (!picked) {
        picked = pickDefaultSession(events);
        const fb = findEventBySession(events, picked?.sessionKey);
        showNotice(`${prevFound.event.country_name} GP is not available in ${year} — switched to ${fb?.event?.country_name || 'default'} (${fb?.session?.session_name || 'Race'}).`);
      }
    } else {
      picked = pickDefaultSession(events);
      if (explicitSessionFromUrl && requestedSessionKey && !isSeasonSwitch) {
        const fb = findEventBySession(events, picked?.sessionKey);
        appendNotice(`Session #${requestedSessionKey} was not found in ${year} — fell back to ${fb?.event?.country_name || 'default'} (${fb?.session?.session_name || 'Race'}).`);
      }
    }

    const changed = Number(picked?.sessionKey) !== Number(requestedSessionKey);
    store.update({
      year: Number(year), catalog,
      meetingKey: picked?.meetingKey ?? null, sessionKey: picked?.sessionKey ?? null,
      explicitSessionFromUrl: false,
      ...(changed ? { telemetryLapIds: [], telemetry: null } : {}),
    });
    renderCatalogSelects();
    if (picked?.sessionKey) await loadSession(picked.sessionKey, { autoTel: !changed });
    else {
      drawDrivers({ loading: false });
      setStatus('No sessions', false);
    }
  } catch (err) {
    drawDrivers({ loading: false });
    setStatus('Error', false);
    showError(`Failed to load ${year} season catalog: ${err.message}`);
  }
}

function bindEvents() {
  for (const b of els.viewTabs) {
    b.addEventListener('click', () => { store.update({ viewMode: b.dataset.view }); applyViewMode(b.dataset.view, { scrollTop: true }); });
    if (b.dataset.view === 'sim') {
      b.addEventListener('mouseenter', () => simCtrl?.prefetchActive());
      b.addEventListener('focus', () => simCtrl?.prefetchActive());
    }
  }
  els.themeToggle?.addEventListener('click', () => { const n = store.state.theme === 'dark' ? 'light' : 'dark'; store.update({ theme: n }, { syncUrl: false }); applyTheme(n); });
  els.shareLinkBtn?.addEventListener('click', () => copyShareLink(showToast));
  els.exportCsvBtn?.addEventListener('click', () => exportCleanedCsv(showToast));
  els.noticeDismissBtn?.addEventListener('click', () => showNotice(''));
  els.yearSelect?.addEventListener('change', (e) => loadYearCatalog(Number.parseInt(e.target.value, 10), { preserve: true, isSeasonSwitch: true }));
  els.eventSelect?.addEventListener('change', async (e) => {
    const meetingKey = Number.parseInt(e.target.value, 10);
    const ev = (store.state.catalog?.events || []).find((x) => Number(x.meeting_key) === meetingKey);
    const sList = ev?.sessions || [];
    const race = sList.find(isRace) || sList[sList.length - 1];
    if (!race) return;
    showNotice('');
    store.update({ meetingKey, sessionKey: race.session_key, driversRoster: [], telemetryLapIds: [], telemetry: null });
    renderCatalogSelects();
    await loadSession(race.session_key);
  });
  els.sessionSelect?.addEventListener('change', async (e) => {
    const k = Number.parseInt(e.target.value, 10);
    if (!Number.isFinite(k)) return;
    showNotice('');
    store.update({ sessionKey: k, driversRoster: [], telemetryLapIds: [], telemetry: null });
    updateBanner();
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
    store.update({ selectedDrivers: cur });
    drawDrivers();
    await syncAnalysisAndTelemetry();
  });
  els.resetDriversBtn?.addEventListener('click', async () => {
    if (!store.state.sessionKey) return;
    topDriversAbort?.abort();
    topDriversAbort = new AbortController();
    setStatus('Finding top 2 drivers…', true);
    setButtonProgress(els.resetDriversBtn, true, 'Finding…');
    showError('');
    try {
      const resp = await fetchTopDrivers(store.state.sessionKey, 2, topDriversAbort.signal);
      const topIds = (resp.driver_numbers || []).map(Number).filter((n) => Number.isFinite(n));
      const fallback = store.state.driversRoster.slice(0, 2).map((d) => d.driver_number);
      store.update({ selectedDrivers: topIds.length ? topIds : fallback });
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
      store.update({ selectedDrivers: [] });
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
  enhanceSelectWithOriginMenu(els.yearSelect);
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
  els.retryLoadBtn?.addEventListener('click', () => loadYearCatalog(store.state.year, { preserve: true }));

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
  window.addEventListener('resize', () => {
    strategyCharts.resize(); telemetryCharts.resize(); trackMap.resize(); easyTrackMap.resize();
    const activeTab = els.viewTabs.find((b) => b.classList.contains('active'));
    glideTabPill(activeTab?.closest('.view-switcher'), activeTab, { animate: false });
  });
}

async function bootstrap() {
  store.initFromUrl();
  if (store.state.urlWarnings?.length) {
    showNotice(store.state.urlWarnings.join(' '));
  }
  if (els.yearSelect) els.yearSelect.value = String(store.state.year);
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
  telemetryCharts.init(store.state.theme);
  trackMap.draw();
  easyTrackMap.draw();
  bindEvents();
  await loadYearCatalog(store.state.year, { preserve: true });
  if (!store.state.telemetryLapIds.length && store.state.analysis?.laps?.length) {
    await telCtrl.compareFastestLaps({ scroll: false });
  }
  const idlePrefetch = () => simCtrl?.prefetchActive();
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(idlePrefetch, { timeout: 2500 });
  } else {
    window.setTimeout(idlePrefetch, 1200);
  }
}

bootstrap();
