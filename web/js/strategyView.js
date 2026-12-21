/**
 * PitWall Tempo — Strategy Workspace View (DOM References, KPI Strip, Cleaning Pill & 3 Tables)
 */

import {
  store,
  getCompoundMeta,
  formatLapTime,
  formatSignedDelta,
  formatExcludeReason,
} from './state.js';
import { odometerUpdate } from './microInteractions.js';

const byId = (id) => document.getElementById(id);

export function queryAppElements() {
  return {
    banner: byId('active-session-banner'),
    statusPill: byId('global-status-pill'),
    errorBanner: byId('error-banner'),
    errorBannerText: byId('error-banner-text'),
    retryLoadBtn: byId('retry-load-btn'),
    mobileControlsToggle: byId('mobile-controls-toggle'),
    controlRail: byId('control-rail'),
    viewTabs: Array.from(document.querySelectorAll('.view-tab')),
    themeToggle: byId('theme-toggle'),
    themeIcon: byId('theme-toggle-icon'),
    themeLabel: byId('theme-toggle-label'),
    exportCsvBtn: byId('export-csv-btn'),
    shareLinkBtn: byId('share-link-btn'),

    yearSelect: byId('year-select'),
    eventSelect: byId('event-select'),
    sessionSelect: byId('session-select'),
    catalogCountBadge: byId('catalog-count-badge'),

    driverGrid: byId('driver-grid'),
    selectedDriversCount: byId('selected-drivers-count'),
    resetDriversBtn: byId('reset-drivers-btn'),
    clearDriversBtn: byId('clear-drivers-btn'),
    compareFastestBtn: byId('compare-fastest-btn'),

    fuelToggle: byId('fuel-toggle'),
    fuelSlider: byId('fuel-slider'),
    fuelValueLabel: byId('fuel-value-label'),
    outliersToggle: byId('outliers-toggle'),
    pitLossInput: byId('pit-loss-input'),

    cleaningPillContainer: byId('cleaning-pill-container'),
    cleaningBadge: byId('cleaning-badge'),
    cleaningBadgeText: byId('cleaning-badge-text'),
    cleaningBreakdown: byId('cleaning-breakdown'),

    readoutConfidencePill: byId('readout-confidence-pill'),
    readoutGuideToggle: byId('readout-guide-toggle'),
    readoutGuide: byId('readout-guide'),
    readoutHeadline: byId('readout-headline'),
    readoutDetail: byId('readout-detail'),

    strategyWorkspace: byId('strategy-workspace'),
    telemetryWorkspace: byId('telemetry-workspace'),
    easyWorkspace: byId('easy-workspace'),
    strategyCleaningCard: byId('strategy-cleaning-card'),

    easySamplePill: byId('easy-sample-pill'),
    easyHeadline: byId('easy-headline'),
    easyCaveat: byId('easy-caveat'),
    easyMetricPace: byId('easy-metric-pace'),
    easyMetricPaceSub: byId('easy-metric-pace-sub'),
    easyMetricLaps: byId('easy-metric-laps'),
    easyMetricLapsSub: byId('easy-metric-laps-sub'),
    easyMetricBasis: byId('easy-metric-basis'),
    easyMetricBasisSub: byId('easy-metric-basis-sub'),
    easyToAdvancedBtn: byId('easy-to-advanced-btn'),
    easyTelemetryToAdvancedBtn: byId('easy-telemetry-to-advanced-btn'),
    easyTelemetryDetails: byId('easy-telemetry-details'),
    easyLapPills: byId('easy-lap-pills'),
    easyLapSummaryChip: byId('easy-lap-summary-chip'),
    easyPlayBtn: byId('easy-play-btn'),
    easyResetBtn: byId('easy-reset-btn'),
    easyScrubber: byId('easy-scrubber'),
    easyDistanceLabel: byId('easy-distance-label'),
    easyLiveReadout: byId('easy-live-readout'),
    easyTrackMapCanvas: byId('easy-track-map-canvas'),
    easyTrackMapLegend: byId('easy-track-dominance-legend'),
    advLapCountPill: byId('adv-lap-count-pill'),

    kpiCleanLaps: byId('kpi-clean-laps'),
    kpiFuelModel: byId('kpi-fuel-model'),
    kpiNeutralized: byId('kpi-neutralized'),
    kpiBestIdeal: byId('kpi-best-ideal'),
    kpiLowestDeg: byId('kpi-lowest-deg'),

    racePaceSubtitle: byId('race-pace-subtitle'),
    racePaceChart: byId('race-pace-chart'),
    raceTraceChart: byId('race-trace-chart'),
    degradationChart: byId('degradation-chart'),

    activeSlopeBadge: byId('active-slope-mode-badge'),
    thRawDeg: byId('th-raw-deg'),
    thRawR2: byId('th-raw-r2'),
    thFuelDeg: byId('th-fuel-deg'),
    thFuelR2: byId('th-fuel-r2'),
    thDegConf: byId('th-deg-conf'),
    degradationTbody: byId('degradation-tbody'),
    idealLapsTbody: byId('ideal-laps-tbody'),
    pitLossBadge: byId('pit-loss-badge'),
    pitCrossoverTbody: byId('pit-crossover-tbody'),

    matrixSelectedCount: byId('matrix-selected-count'),
    lapMatrixThead: byId('lap-matrix-thead'),
    lapMatrixTbody: byId('lap-matrix-tbody'),
    matrixTooltip: byId('matrix-tooltip'),

    telemetryFastestCta: byId('telemetry-fastest-cta'),
    telemetryClearBtn: byId('telemetry-clear-btn'),
    telemetryLapCards: byId('telemetry-lap-cards'),

    playbackPlayBtn: byId('playback-play-btn'),
    playbackResetBtn: byId('playback-reset-btn'),
    speedBtns: Array.from(document.querySelectorAll('.speed-btn')),
    playbackScrubber: byId('playback-scrubber'),
    playbackDistanceLabel: byId('playback-distance-label'),
    playbackLiveReadout: byId('playback-live-readout'),

    trackMapCanvas: byId('track-map-canvas'),
    trackMapLegend: byId('track-dominance-legend'),
    trackMapStatusBadge: byId('track-map-status-badge'),
    toastContainer: byId('toast-container'),
  };
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function classifySlopeClass(slope) {
  const val = Number(slope);
  if (!Number.isFinite(val)) return '';
  if (val <= 0.035) return 'slope-low';
  if (val <= 0.1) return 'slope-med';
  return 'slope-high';
}

function formatSlope(slope) {
  const val = Number(slope);
  if (slope == null || !Number.isFinite(val)) return '—';
  return `${val > 0 ? '+' : ''}${val.toFixed(3)}`;
}

function getTrendFitBadge(nLaps, r2) {
  const n = Number(nLaps) || 0;
  const r = Number(r2);
  if (n >= 8 && Number.isFinite(r) && r >= 0.45) {
    return { label: 'Line fit: Strong', cls: 'conf-high', title: `Strong linear trend fit (${n} clean laps, R²=${r.toFixed(2)}). Measures line fit only — does not prove tyre wear or fuel calibration.` };
  }
  if (n >= 5 && Number.isFinite(r) && r >= 0.25) {
    return { label: 'Line fit: Fair', cls: 'conf-med', title: `Fair linear trend fit (${n} clean laps, R²=${r.toFixed(2)}). Measures line fit only.` };
  }
  const rTxt = Number.isFinite(r) ? r.toFixed(2) : '—';
  return { label: 'Line fit: Weak', cls: 'conf-low', title: `Weak linear trend fit (${n} clean laps, R²=${rTxt}) — noisy or small sample.` };
}

function renderRaceReadout(els, analysis, fuelCorrectionEnabled) {
  if (!els.readoutHeadline || !els.readoutDetail || !els.readoutConfidencePill) return;
  const laps = analysis.laps || [];
  const cleanLaps = laps.filter((l) => l.is_clean);
  const paceCol = fuelCorrectionEnabled ? 'lap_duration_fuel_corrected' : 'lap_duration';
  const degs = analysis.degradation || [];
  const slopeField = fuelCorrectionEnabled ? 'deg_s_per_lap_fuel' : 'deg_s_per_lap_raw';
  const r2Field = fuelCorrectionEnabled ? 'r_squared_fuel' : 'r_squared_raw';

  const byDriver = new Map();
  for (const lap of cleanLaps) {
    const val = Number(lap[paceCol]);
    if (!Number.isFinite(val)) continue;
    if (!byDriver.has(lap.driver_code)) byDriver.set(lap.driver_code, []);
    byDriver.get(lap.driver_code).push(val);
  }
  const driverMeans = Array.from(byDriver.entries())
    .map(([code, vals]) => ({ code, mean: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length }))
    .sort((a, b) => a.mean - b.mean);

  if (driverMeans.length >= 2) {
    const leader = driverMeans[0];
    const runner = driverMeans[1];
    const gap = runner.mean - leader.mean;
    const modeTxt = fuelCorrectionEnabled ? 'fuel-adj' : 'raw';
    const rawL1 = cleanLaps.filter((l) => l.driver_code === leader.code && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
    const rawL2 = cleanLaps.filter((l) => l.driver_code === runner.code && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
    const rawGap = rawL1.length && rawL2.length
      ? (rawL2.reduce((a, b) => a + b, 0) / rawL2.length) - (rawL1.reduce((a, b) => a + b, 0) / rawL1.length)
      : null;
    const sensTxt = fuelCorrectionEnabled && rawGap != null ? ` (raw: ${rawGap.toFixed(3)}s/lap)` : '';
    const s2L1 = cleanLaps.filter((l) => l.driver_code === leader.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l[paceCol]))).map((l) => Number(l[paceCol]));
    const s2L2 = cleanLaps.filter((l) => l.driver_code === runner.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l[paceCol]))).map((l) => Number(l[paceCol]));
    if (s2L1.length >= 3 && s2L2.length >= 3) {
      const s2Gap = (s2L2.reduce((a, b) => a + b, 0) / s2L2.length) - (s2L1.reduce((a, b) => a + b, 0) / s2L1.length);
      const s2Winner = s2Gap >= 0 ? leader.code : runner.code;
      const s2Raw1 = cleanLaps.filter((l) => l.driver_code === leader.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
      const s2Raw2 = cleanLaps.filter((l) => l.driver_code === runner.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
      const s2RawGap = s2Raw1.length && s2Raw2.length
        ? Math.abs((s2Raw2.reduce((a, b) => a + b, 0) / s2Raw2.length) - (s2Raw1.reduce((a, b) => a + b, 0) / s2Raw1.length))
        : null;
      const s2RawTxt = fuelCorrectionEnabled && s2RawGap != null ? `raw: ${s2RawGap.toFixed(3)}s/lap • ` : '';
      els.readoutHeadline.textContent = `Stint 2 (matched phase): ${s2Winner} averaged ${Math.abs(s2Gap).toFixed(3)}s/lap faster (${s2RawTxt}${s2L1.length} vs ${s2L2.length} clean ${modeTxt} laps).`;
    } else {
      els.readoutHeadline.textContent = `Overall pooled: ${leader.code} averaged ${gap.toFixed(3)}s/lap faster than ${runner.code} (${leader.n} vs ${runner.n} clean ${modeTxt} laps).`;
    }
    const pooledSummary = `Pooled all stints: ${leader.code} ${gap.toFixed(3)}s/lap${sensTxt}.`;
    const validDegs = degs.filter((d) => Number.isFinite(Number(d[slopeField])));
    const lowestDeg = validDegs.length ? validDegs.slice().sort((a, b) => a[slopeField] - b[slopeField])[0] : null;
    const degSummary = lowestDeg
      ? `Lowest trend: ${lowestDeg.driver_code} S${lowestDeg.stint_number} (${getCompoundMeta(lowestDeg.compound).short}, ${formatSlope(lowestDeg[slopeField])} s/lap, ${getTrendFitBadge(lowestDeg.n_clean_laps, lowestDeg[r2Field]).label}).`
      : '';
    const selContext = new URLSearchParams(window.location.search).has('drivers') ? 'From URL.' : 'Default sample.';
    els.readoutDetail.textContent = `${pooledSummary} ${degSummary} ${selContext}`.trim();
  } else if (driverMeans.length === 1) {
    els.readoutHeadline.textContent = `${driverMeans[0].code} averaged ${formatLapTime(driverMeans[0].mean)} across ${driverMeans[0].n} clean laps.`;
    els.readoutDetail.textContent = `${cleanLaps.length}/${laps.length} driver-laps kept.`;
  } else {
    els.readoutHeadline.textContent = 'Not enough clean laps to summarize pace yet.';
    els.readoutDetail.textContent = 'Select drivers or adjust cleaning filters.';
  }

  const sampleOk = cleanLaps.length >= 20 && driverMeans.every((d) => d.n >= 8);
  const overallConf = sampleOk
    ? { label: `Pace Sample: ${cleanLaps.length}/${laps.length} Clean Laps`, cls: 'conf-high' }
    : cleanLaps.length >= 8
      ? { label: `Limited Sample: ${cleanLaps.length} Clean Laps`, cls: 'conf-med' }
      : { label: `Low Sample: ${cleanLaps.length} Clean Laps`, cls: 'conf-low' };
  els.readoutConfidencePill.textContent = overallConf.label;
  els.readoutConfidencePill.className = `confidence-pill ${overallConf.cls}`;
}

function renderEasyWorkspace(els, analysis, fuelCorrectionEnabled, fuelEffect) {
  if (!els.easyHeadline) return;
  if (!analysis) {
    els.easyHeadline.textContent = 'Select at least one driver to see who had the faster pace.';
    if (els.easySamplePill) { els.easySamplePill.textContent = 'Awaiting Drivers'; els.easySamplePill.className = 'confidence-pill conf-med'; }
    odometerUpdate(els.easyMetricPace, '—', { animate: false });
    odometerUpdate(els.easyMetricLaps, '—', { animate: false });
    if (els.easyMetricBasis) els.easyMetricBasis.textContent = '—';
    return;
  }

  const laps = analysis.laps || [];
  const cleanLaps = laps.filter((l) => l.is_clean);
  const paceCol = fuelCorrectionEnabled ? 'lap_duration_fuel_corrected' : 'lap_duration';
  const byDriver = new Map();
  for (const lap of cleanLaps) {
    const val = Number(lap[paceCol]);
    if (!Number.isFinite(val)) continue;
    if (!byDriver.has(lap.driver_code)) byDriver.set(lap.driver_code, []);
    byDriver.get(lap.driver_code).push(val);
  }
  const driverMeans = Array.from(byDriver.entries())
    .map(([code, vals]) => ({ code, mean: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length }))
    .sort((a, b) => a.mean - b.mean);

  odometerUpdate(els.easyMetricLaps, `${cleanLaps.length} of ${laps.length} laps`);
  if (els.easyCaveat) {
    els.easyCaveat.textContent = fuelCorrectionEnabled
      ? `Based on clean racing laps (excludes Lap 1, pit stops, and Safety Car laps). Fuel adjustment (${Number(fuelEffect).toFixed(3)}s/lap) is an estimate and cannot separate traffic or track evolution.`
      : 'Based on clean racing laps (excludes Lap 1, pit stops, and Safety Car laps). Showing raw lap times with fuel adjustment turned off.';
  }

  const sampleOk = cleanLaps.length >= 20 && driverMeans.every((d) => d.n >= 8);
  if (els.easySamplePill) {
    els.easySamplePill.textContent = `${cleanLaps.length}/${laps.length} Clean Laps`;
    els.easySamplePill.className = `confidence-pill ${sampleOk ? 'conf-high' : cleanLaps.length >= 8 ? 'conf-med' : 'conf-low'}`;
  }

  if (driverMeans.length >= 2) {
    const leader = driverMeans[0];
    const runner = driverMeans[1];
    const gap = runner.mean - leader.mean;
    const rawL1 = cleanLaps.filter((l) => l.driver_code === leader.code && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
    const rawL2 = cleanLaps.filter((l) => l.driver_code === runner.code && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
    const rawGap = rawL1.length && rawL2.length
      ? Math.abs((rawL2.reduce((a, b) => a + b, 0) / rawL2.length) - (rawL1.reduce((a, b) => a + b, 0) / rawL1.length))
      : null;

    const s2L1 = cleanLaps.filter((l) => l.driver_code === leader.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l[paceCol]))).map((l) => Number(l[paceCol]));
    const s2L2 = cleanLaps.filter((l) => l.driver_code === runner.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l[paceCol]))).map((l) => Number(l[paceCol]));
    if (s2L1.length >= 3 && s2L2.length >= 3) {
      const s2Gap = (s2L2.reduce((a, b) => a + b, 0) / s2L2.length) - (s2L1.reduce((a, b) => a + b, 0) / s2L1.length);
      const s2Winner = s2Gap >= 0 ? leader.code : runner.code;
      const s2Other = s2Winner === leader.code ? runner.code : leader.code;
      const s2Raw1 = cleanLaps.filter((l) => l.driver_code === leader.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
      const s2Raw2 = cleanLaps.filter((l) => l.driver_code === runner.code && Number(l.stint_number) === 2 && Number.isFinite(Number(l.lap_duration))).map((l) => Number(l.lap_duration));
      const s2RawGap = s2Raw1.length && s2Raw2.length
        ? Math.abs((s2Raw2.reduce((a, b) => a + b, 0) / s2Raw2.length) - (s2Raw1.reduce((a, b) => a + b, 0) / s2Raw1.length))
        : null;
      const adjAbs = Math.abs(s2Gap).toFixed(3);
      const rawStr = s2RawGap != null ? `${s2RawGap.toFixed(3)}s/lap raw` : 'raw unavailable';
      els.easyHeadline.textContent = fuelCorrectionEnabled
        ? `${s2Winner} was faster than ${s2Other} in Stint 2 — averaging ${adjAbs}s/lap quicker (fuel-adjusted estimate; ${rawStr}).`
        : `${s2Winner} was faster than ${s2Other} in Stint 2 — averaging ${adjAbs}s/lap quicker (raw lap times).`;
      odometerUpdate(els.easyMetricPace, fuelCorrectionEnabled ? `${adjAbs}s/lap (est.) • ${rawStr}` : `${adjAbs}s/lap (raw)`);
      if (els.easyMetricBasis) els.easyMetricBasis.textContent = `Stint 2 (${s2L1.length} vs ${s2L2.length} laps)`;
    } else {
      const rawStr = rawGap != null ? `${rawGap.toFixed(3)}s/lap raw` : 'raw unavailable';
      els.easyHeadline.textContent = fuelCorrectionEnabled
        ? `${leader.code} was faster than ${runner.code} overall — averaging ${gap.toFixed(3)}s/lap quicker (fuel-adjusted estimate; ${rawStr}).`
        : `${leader.code} was faster than ${runner.code} overall — averaging ${gap.toFixed(3)}s/lap quicker (raw lap times).`;
      odometerUpdate(els.easyMetricPace, fuelCorrectionEnabled ? `${gap.toFixed(3)}s/lap (est.) • ${rawStr}` : `${gap.toFixed(3)}s/lap (raw)`);
      if (els.easyMetricBasis) els.easyMetricBasis.textContent = `All stints (${leader.n} vs ${runner.n} laps)`;
    }
  } else if (driverMeans.length === 1) {
    els.easyHeadline.textContent = `${driverMeans[0].code} averaged ${formatLapTime(driverMeans[0].mean)} across ${driverMeans[0].n} clean laps.`;
    odometerUpdate(els.easyMetricPace, formatLapTime(driverMeans[0].mean));
    if (els.easyMetricBasis) els.easyMetricBasis.textContent = `Single driver (${driverMeans[0].n} laps)`;
  } else {
    els.easyHeadline.textContent = 'Not enough clean laps to summarize pace yet.';
    odometerUpdate(els.easyMetricPace, '—', { animate: false });
    if (els.easyMetricBasis) els.easyMetricBasis.textContent = 'Insufficient clean laps';
  }
}

export function renderStrategyWorkspace({ els, strategyCharts, getDriversMap, renderStickyLapMatrix }) {
  const { analysis, fuelCorrectionEnabled, fuelEffect, showOutliers, pitLoss, theme } = store.state;
  if (els.pitLossBadge) els.pitLossBadge.textContent = `Pit Loss: ${Number(pitLoss).toFixed(1)}s`;

  if (!analysis) {
    renderEasyWorkspace(els, null, fuelCorrectionEnabled, fuelEffect);
    if (els.readoutHeadline) els.readoutHeadline.textContent = 'Select at least one driver to generate a race readout.';
    if (els.readoutDetail) els.readoutDetail.textContent = 'Use the Drivers panel to compare pace, tyre wear, and distance-aligned telemetry.';
    if (els.readoutConfidencePill) { els.readoutConfidencePill.textContent = 'Awaiting Drivers'; els.readoutConfidencePill.className = 'confidence-pill conf-med'; }
    els.cleaningBadgeText.textContent = '0 / 0 clean laps kept';
    els.cleaningBreakdown.innerHTML = '<div class="muted-text">Select at least one driver.</div>';
    els.degradationTbody.innerHTML = '<tr><td colspan="9" class="empty-cell">Select drivers to model stint degradation.</td></tr>';
    els.idealLapsTbody.innerHTML = '<tr><td colspan="7" class="empty-cell">Select drivers to compute sector ideals.</td></tr>';
    els.pitCrossoverTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">Select drivers to estimate pit crossovers.</td></tr>';
    if (els.kpiCleanLaps) els.kpiCleanLaps.textContent = '—';
    if (els.kpiFuelModel) els.kpiFuelModel.textContent = '—';
    if (els.kpiNeutralized) els.kpiNeutralized.textContent = '—';
    if (els.kpiBestIdeal) els.kpiBestIdeal.textContent = '—';
    if (els.kpiLowestDeg) els.kpiLowestDeg.textContent = '—';
    strategyCharts.renderAll({ analysis: null, driversMap: getDriversMap(), fuelCorrectionEnabled, showOutliers, theme });
    els.lapMatrixThead.innerHTML = '';
    els.lapMatrixTbody.innerHTML = '<tr><td class="empty-cell">Select drivers from the left rail to view lap matrix.</td></tr>';
    return;
  }

  const laps = analysis.laps || [];
  const totalCount = laps.length;
  const cleanCount = laps.filter((l) => l.is_clean).length;
  els.cleaningBadgeText.textContent = `${cleanCount} / ${totalCount} clean laps kept`;

  const reasonCounts = new Map();
  for (const lap of laps) {
    const r = lap.exclude_reason || (lap.is_clean ? 'keep' : 'excluded');
    reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
  }
  const orderedReasons = ['keep', 'pit_in_lap', 'pit_out_lap', 'safety_car_vsc', 'lap_1', 'outlier_iqr', 'missing_time'];
  const breakdownRows = [];
  for (const key of orderedReasons) {
    if (reasonCounts.has(key)) {
      breakdownRows.push(`<div class="breakdown-row"><span>${escapeHtml(formatExcludeReason(key))}</span><strong>${reasonCounts.get(key)}</strong></div>`);
    }
  }
  for (const [key, cnt] of reasonCounts.entries()) {
    if (!orderedReasons.includes(key)) breakdownRows.push(`<div class="breakdown-row"><span>${escapeHtml(key)}</span><strong>${cnt}</strong></div>`);
  }
  const excludedByDriver = new Map();
  for (const lap of laps) {
    if (lap.is_clean) continue;
    const list = excludedByDriver.get(lap.driver_code) || [];
    list.push(`L${lap.lap_number} (${formatExcludeReason(lap.exclude_reason || 'excluded')})`);
    excludedByDriver.set(lap.driver_code, list);
  }
  const auditHtml = excludedByDriver.size
    ? `<div class="cleaning-audit-list">${Array.from(excludedByDriver.entries()).map(([drv, items]) => `<div><strong>${escapeHtml(drv)}:</strong> ${escapeHtml(items.join(', '))}</div>`).join('')}</div>`
    : '';
  els.cleaningBreakdown.innerHTML = `<div class="breakdown-header">Counts below are driver-laps (summed across selected drivers):</div>` + breakdownRows.join('') + auditHtml;

  els.kpiCleanLaps.textContent = `${cleanCount} / ${totalCount}`;
  els.kpiFuelModel.textContent = fuelCorrectionEnabled ? `Fuel-Adj (${Number(fuelEffect).toFixed(3)} s/lap)` : 'Raw Lap Times (OFF)';
  const neutral = analysis.neutralized_laps || [];
  els.kpiNeutralized.textContent = neutral.length ? `${neutral.length} race laps (${neutral.slice(0, 4).join(', ')}${neutral.length > 4 ? '…' : ''})` : 'None (Green)';

  const ideals = (analysis.ideal_laps || []).filter((i) => Number.isFinite(Number(i.ideal_lap_s)));
  els.kpiBestIdeal.textContent = ideals.length
    ? `${ideals.slice().sort((a, b) => a.ideal_lap_s - b.ideal_lap_s)[0].driver_code} ${formatLapTime(ideals.slice().sort((a, b) => a.ideal_lap_s - b.ideal_lap_s)[0].ideal_lap_s)}`
    : '—';

  const degs = analysis.degradation || [];
  const slopeField = fuelCorrectionEnabled ? 'deg_s_per_lap_fuel' : 'deg_s_per_lap_raw';
  const r2Field = fuelCorrectionEnabled ? 'r_squared_fuel' : 'r_squared_raw';
  const validDegs = degs.filter((d) => Number.isFinite(Number(d[slopeField])));
  if (validDegs.length) {
    const lo = validDegs.slice().sort((a, b) => a[slopeField] - b[slopeField])[0];
    const v = Number(lo[slopeField]);
    const conf = getTrendFitBadge(lo.n_clean_laps, lo[r2Field]);
    els.kpiLowestDeg.textContent = `${lo.driver_code} S${lo.stint_number} (${getCompoundMeta(lo.compound).short}) ${v > 0 ? '+' : ''}${v.toFixed(3)}s • ${lo.n_clean_laps}L (${conf.label})`;
  } else {
    els.kpiLowestDeg.textContent = '—';
  }

  renderRaceReadout(els, analysis, fuelCorrectionEnabled);
  renderEasyWorkspace(els, analysis, fuelCorrectionEnabled, fuelEffect);

  if (els.racePaceSubtitle) {
    els.racePaceSubtitle.textContent = fuelCorrectionEnabled
      ? `Fuel-corrected lap times (-${Number(fuelEffect).toFixed(3)} s/lap remaining fuel) • Drag or use slider to zoom`
      : 'Raw lap times (fuel correction OFF) • Drag or use slider to zoom';
  }

  strategyCharts.renderAll({ analysis, driversMap: getDriversMap(), fuelCorrectionEnabled, showOutliers, theme });
  renderDegradationTable(els, degs, fuelCorrectionEnabled);
  renderIdealLapsTable(els, analysis.ideal_laps || [], analysis.laps || []);
  renderPitCrossoverTable(els, analysis.pit_crossovers || []);
  renderStickyLapMatrix(analysis);
}

function renderDegradationTable(els, degs, fuelCorrectionEnabled) {
  if (els.activeSlopeBadge) els.activeSlopeBadge.textContent = fuelCorrectionEnabled ? 'Active: Fuel-Corrected' : 'Active: Raw Pace';
  if (els.thDegConf) els.thDegConf.textContent = fuelCorrectionEnabled ? 'Fit (Fuel R²)' : 'Fit (Raw R²)';
  els.thRawDeg?.classList.toggle('active-col', !fuelCorrectionEnabled);
  els.thRawR2?.classList.toggle('active-col', !fuelCorrectionEnabled);
  els.thFuelDeg?.classList.toggle('active-col', fuelCorrectionEnabled);
  els.thFuelR2?.classList.toggle('active-col', fuelCorrectionEnabled);

  if (!degs.length) {
    els.degradationTbody.innerHTML = '<tr><td colspan="9" class="empty-cell">Need ≥3 clean laps per stint to fit OLS degradation.</td></tr>';
    return;
  }
  els.degradationTbody.innerHTML = degs.map((d) => {
    const comp = getCompoundMeta(d.compound);
    const rawCls = !fuelCorrectionEnabled ? 'active-col' : '';
    const fuelCls = fuelCorrectionEnabled ? 'active-col' : '';
    const rawR2 = Number.isFinite(Number(d.r_squared_raw)) ? Number(d.r_squared_raw).toFixed(2) : '—';
    const fuelR2 = Number.isFinite(Number(d.r_squared_fuel)) ? Number(d.r_squared_fuel).toFixed(2) : '—';
    const activeR2 = fuelCorrectionEnabled ? d.r_squared_fuel : d.r_squared_raw;
    const conf = getTrendFitBadge(d.n_clean_laps, activeR2);
    return `<tr><td><strong>${escapeHtml(d.driver_code)}</strong></td><td>S${d.stint_number}</td><td><span class="compound-pill ${comp.cls}" title="${comp.label}">${comp.short}</span></td><td>${d.n_clean_laps} <span style="color:var(--text-muted);">(${d.tyre_age_min}–${d.tyre_age_max}L)</span></td><td class="${rawCls} ${classifySlopeClass(d.deg_s_per_lap_raw)}">${formatSlope(d.deg_s_per_lap_raw)}</td><td class="${rawCls}">${rawR2}</td><td class="${fuelCls} ${classifySlopeClass(d.deg_s_per_lap_fuel)}">${formatSlope(d.deg_s_per_lap_fuel)}</td><td class="${fuelCls}">${fuelR2}</td><td><span class="confidence-pill ${conf.cls}" title="${escapeHtml(conf.title)}">${conf.label}</span></td></tr>`;
  }).join('');
}

function renderIdealLapsTable(els, idealLaps, allLaps = []) {
  if (!idealLaps.length) {
    els.idealLapsTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No valid sector times recorded.</td></tr>';
    return;
  }
  const cleanBestByDriver = new Map();
  for (const lap of allLaps) {
    if (!lap.is_clean) continue;
    const dur = Number(lap.lap_duration);
    if (!Number.isFinite(dur) || dur <= 0) continue;
    const prev = cleanBestByDriver.get(lap.driver_code);
    if (!prev || dur < prev.dur) {
      cleanBestByDriver.set(lap.driver_code, { dur, lapNum: lap.lap_number });
    }
  }
  const f3 = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(3) : '—');
  els.idealLapsTbody.innerHTML = idealLaps.map((r) => {
    const gain = Number.isFinite(Number(r.potential_gain_s)) ? `-${Math.abs(Number(r.potential_gain_s)).toFixed(3)}s` : '—';
    const cleanBest = cleanBestByDriver.get(r.driver_code);
    const cleanCell = cleanBest
      ? `${formatLapTime(cleanBest.dur)} <span style="color:var(--text-muted);font-size:11px;">(L${cleanBest.lapNum})</span>`
      : '—';
    return `<tr><td><strong>${escapeHtml(r.driver_code)}</strong></td><td>${f3(r.best_s1_s)}s</td><td>${f3(r.best_s2_s)}s</td><td>${f3(r.best_s3_s)}s</td><td>${formatLapTime(r.best_lap_s)}</td><td>${cleanCell}</td><td><span class="theoretical-cell" title="Theoretical sum of best S1+S2+S3 from separate laps; not an actual driven lap">${formatLapTime(r.ideal_lap_s)}</span></td><td style="color:var(--accent-cyan);">${gain}</td></tr>`;
  }).join('');
}

function renderPitCrossoverTable(els, crossovers) {
  if (!crossovers.length) {
    els.pitCrossoverTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No multi-stint pit transitions found for selected drivers.</td></tr>';
    return;
  }
  els.pitCrossoverTbody.innerHTML = crossovers.map((c) => {
    const fromC = getCompoundMeta(c.from_compound);
    const toC = getCompoundMeta(c.to_compound);
    const payback = c.payback_laps != null && Number.isFinite(Number(c.payback_laps))
      ? `<strong style="color:var(--accent-emerald);">Est. ~${Math.max(1, Math.round(Number(c.payback_laps)))} laps</strong>`
      : `<span style="color:var(--text-muted);">No crossover</span>`;
    const slopeVal = Number(c.old_deg_s_per_lap);
    const slopeTxt = c.old_deg_s_per_lap != null && Number.isFinite(slopeVal)
      ? `${slopeVal > 0 ? '+' : ''}${slopeVal.toFixed(2)} s/l`
      : '—';
    const freshAdv = Number.isFinite(Number(c.fresh_advantage_s)) ? formatSignedDelta(c.fresh_advantage_s, 1) : '—';
    const lossVal = Number(c.pit_loss_s ?? store.state.pitLoss);
    const lossTxt = Number.isInteger(lossVal) ? `${lossVal}s` : `${lossVal.toFixed(1)}s`;
    const hasModel = c.payback_laps != null && Number.isFinite(slopeVal) && slopeVal > 0;
    const conf = hasModel
      ? {
          label: 'Rough',
          cls: 'conf-med',
          assump: `Const. ${slopeVal.toFixed(2)}s/l wear, ${lossTxt} pit loss; no traffic/SC/warm-up`,
        }
      : {
          label: 'No Slope',
          cls: 'conf-low',
          assump: 'Prior-stint wear ≤ 0; crossover undefined',
        };
    return `<tr><td><strong>${escapeHtml(c.driver_code)}</strong></td><td>S${c.from_stint} <span class="compound-pill ${fromC.cls}">${fromC.short}</span> → S${c.to_stint} <span class="compound-pill ${toC.cls}">${toC.short}</span></td><td>${c.pit_lap ? `L${c.pit_lap}` : '—'}</td><td>${slopeTxt}</td><td>${freshAdv}</td><td>${lossTxt}</td><td>${payback}</td><td><div class="payback-caveat-cell"><span class="confidence-pill ${conf.cls}">${conf.label}</span><span class="payback-assump">${escapeHtml(conf.assump)}</span></div></td></tr>`;
  }).join('');
}
