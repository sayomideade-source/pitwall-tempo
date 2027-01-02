/**
 * PitWall Tempo — Strategy Workspace View (DOM References, KPI Strip, Cleaning Pill & 3 Tables)
 */

import {
  store,
  getCompoundMeta,
  getSessionKind,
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
    noticeBanner: byId('notice-banner'),
    noticeBannerText: byId('notice-banner-text'),
    noticeDismissBtn: byId('notice-dismiss-btn'),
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

    readoutEyebrow: byId('readout-eyebrow'),
    readoutConfidencePill: byId('readout-confidence-pill'),
    readoutGuideToggle: byId('readout-guide-toggle'),
    readoutGuide: byId('readout-guide'),
    readoutHeadline: byId('readout-headline'),
    readoutDetail: byId('readout-detail'),
    readoutLimitsBox: byId('readout-limits-box'),

    strategyWorkspace: byId('strategy-workspace'),
    telemetryWorkspace: byId('telemetry-workspace'),
    easyWorkspace: byId('easy-workspace'),
    strategyCleaningCard: byId('strategy-cleaning-card'),

    easyEyebrow: byId('easy-eyebrow'),
    easySamplePill: byId('easy-sample-pill'),
    easyHeadline: byId('easy-headline'),
    easyCaveat: byId('easy-caveat'),
    easyMetricPaceLabel: byId('easy-metric-pace-label'),
    easyMetricPace: byId('easy-metric-pace'),
    easyMetricPaceSub: byId('easy-metric-pace-sub'),
    easyMetricLapsLabel: byId('easy-metric-laps-label'),
    easyMetricLaps: byId('easy-metric-laps'),
    easyMetricLapsSub: byId('easy-metric-laps-sub'),
    easyMetricBasisLabel: byId('easy-metric-basis-label'),
    easyMetricBasis: byId('easy-metric-basis'),
    easyMetricBasisSub: byId('easy-metric-basis-sub'),
    easyTelemetryTitle: byId('easy-telemetry-title'),
    easyTelemetrySubtitle: byId('easy-telemetry-subtitle'),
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

    racePaceTitle: byId('race-pace-title'),
    racePaceSubtitle: byId('race-pace-subtitle'),
    racePaceChart: byId('race-pace-chart'),
    raceTraceTitle: byId('race-trace-title'),
    raceTraceSubtitle: byId('race-trace-subtitle'),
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

function resolveSessionKind(analysis) {
  if (analysis?.session_type || analysis?.session_name) {
    return getSessionKind(analysis);
  }
  const events = store.state.catalog?.events || [];
  for (const ev of events) {
    const sess = (ev.sessions || []).find((x) => Number(x.session_key) === Number(store.state.sessionKey));
    if (sess) return getSessionKind(sess);
  }
  return 'race';
}

function getFastestCleanByDriver(laps = []) {
  const byDriver = new Map();
  for (const lap of laps) {
    const dur = Number(lap.lap_duration);
    if (!Number.isFinite(dur) || dur <= 0) continue;
    const dNum = Number(lap.driver_number);
    if (!byDriver.has(dNum)) byDriver.set(dNum, []);
    byDriver.get(dNum).push(lap);
  }
  const results = [];
  for (const [dNum, dLaps] of byDriver.entries()) {
    const cleanPool = dLaps.filter((l) => l.is_clean);
    const pool = cleanPool.length > 0 ? cleanPool : dLaps;
    const fastest = pool.slice().sort((a, b) => Number(a.lap_duration) - Number(b.lap_duration))[0];
    if (fastest) {
      results.push({
        driver_number: dNum,
        code: fastest.driver_code,
        best: Number(fastest.lap_duration),
        lapNum: Number(fastest.lap_number),
        isClean: Boolean(fastest.is_clean),
      });
    }
  }
  return results.sort((a, b) => a.best - b.best);
}

function findMatchedStintComparison(cleanLaps, codeA, codeB, paceCol) {
  const stintNums = Array.from(
    new Set(
      cleanLaps
        .map((l) => Number(l.stint_number))
        .filter((n) => Number.isFinite(n) && n >= 2),
    ),
  ).sort((a, b) => a - b);

  for (const stintNum of stintNums) {
    const lapsA = cleanLaps.filter(
      (l) => l.driver_code === codeA && Number(l.stint_number) === stintNum && Number.isFinite(Number(l[paceCol])),
    );
    const lapsB = cleanLaps.filter(
      (l) => l.driver_code === codeB && Number(l.stint_number) === stintNum && Number.isFinite(Number(l[paceCol])),
    );
    if (lapsA.length < 3 || lapsB.length < 3) continue;

    const compA = String(lapsA[0]?.compound || '').toUpperCase();
    const compB = String(lapsB[0]?.compound || '').toUpperCase();
    if (!compA || compA === 'UNKNOWN' || compA !== compB) continue;

    const mapA = new Map(lapsA.map((l) => [Number(l.lap_number), l]));
    const mapB = new Map(lapsB.map((l) => [Number(l.lap_number), l]));
    const sharedLaps = Array.from(mapA.keys())
      .filter((ln) => mapB.has(ln))
      .sort((a, b) => a - b);
    if (sharedLaps.length < 3) continue;

    const overlapStart = sharedLaps[0];
    const overlapEnd = sharedLaps[sharedLaps.length - 1];
    const winA = sharedLaps.map((ln) => mapA.get(ln));
    const winB = sharedLaps.map((ln) => mapB.get(ln));

    const meanAdjA = winA.reduce((acc, l) => acc + Number(l[paceCol]), 0) / winA.length;
    const meanAdjB = winB.reduce((acc, l) => acc + Number(l[paceCol]), 0) / winB.length;
    const rawA = winA.map((l) => Number(l.lap_duration)).filter(Number.isFinite);
    const rawB = winB.map((l) => Number(l.lap_duration)).filter(Number.isFinite);
    const meanRawA = rawA.length ? rawA.reduce((a, b) => a + b, 0) / rawA.length : null;
    const meanRawB = rawB.length ? rawB.reduce((a, b) => a + b, 0) / rawB.length : null;

    return {
      stintNum,
      compound: compA,
      overlapStart,
      overlapEnd,
      nA: winA.length,
      nB: winB.length,
      pairedCount: sharedLaps.length,
      adjGap: meanAdjB - meanAdjA,
      rawGap: meanRawA != null && meanRawB != null ? Math.abs(meanRawB - meanRawA) : null,
    };
  }
  return null;
}

function renderRaceReadout(els, analysis, fuelCorrectionEnabled) {
  if (!els.readoutHeadline || !els.readoutDetail || !els.readoutConfidencePill) return;
  const laps = analysis.laps || [];
  const cleanLaps = laps.filter((l) => l.is_clean);
  const kind = resolveSessionKind(analysis);
  const isRace = kind === 'race';
  const paceCol = fuelCorrectionEnabled && isRace ? 'lap_duration_fuel_corrected' : 'lap_duration';
  const degs = analysis.degradation || [];
  const slopeField = fuelCorrectionEnabled ? 'deg_s_per_lap_fuel' : 'deg_s_per_lap_raw';
  const r2Field = fuelCorrectionEnabled ? 'r_squared_fuel' : 'r_squared_raw';

  if (els.readoutEyebrow) {
    els.readoutEyebrow.textContent = kind === 'qualifying'
      ? 'KEY QUALIFYING TAKEAWAY'
      : kind === 'practice'
        ? 'KEY PRACTICE TAKEAWAY'
        : 'KEY RACE TAKEAWAY';
  }
  if (els.readoutLimitsBox) {
    els.readoutLimitsBox.innerHTML = isRace
      ? '<span><strong>What this shows:</strong> Clean-lap pace on a matched stint (excludes Lap 1, pit in/out, Safety Car / VSC, and 1.5×IQR outliers).</span><span><strong>What it can’t isolate:</strong> Traffic, track evolution, setup, or fuel-assumption error (0.060 s/lap default) — shifting the fuel slider changes both pace edge and trend slopes.</span>'
      : '<span><strong>What this shows:</strong> Fastest clean flying lap per driver (excludes pit in/out laps, neutralized laps, and 1.5×IQR cool-down outliers).</span><span><strong>Session note:</strong> Qualifying and Practice compare single-lap pace without race fuel-burn adjustments or stint wear assumptions.</span>';
  }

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

  if (!isRace) {
    const fastestList = getFastestCleanByDriver(laps);
    if (fastestList.length >= 2) {
      const [leader, runner] = fastestList;
      const gap = runner.best - leader.best;
      els.readoutHeadline.textContent = `Fastest clean lap: ${leader.code} ${formatLapTime(leader.best)} (L${leader.lapNum}) — ahead of ${runner.code} ${formatLapTime(runner.best)} (L${runner.lapNum}) by ${gap.toFixed(3)}s.`;
      els.readoutDetail.textContent = `${cleanLaps.length}/${laps.length} clean flying laps kept across selected drivers.`;
    } else if (fastestList.length === 1) {
      const [only] = fastestList;
      els.readoutHeadline.textContent = `${only.code} set a fastest clean lap of ${formatLapTime(only.best)} (Lap ${only.lapNum}).`;
      els.readoutDetail.textContent = `${cleanLaps.length}/${laps.length} clean flying laps kept.`;
    } else {
      els.readoutHeadline.textContent = 'Not enough clean flying laps to summarize pace yet.';
      els.readoutDetail.textContent = 'Select drivers or adjust cleaning filters.';
    }
  } else if (driverMeans.length >= 2) {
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
    const matched = findMatchedStintComparison(cleanLaps, leader.code, runner.code, paceCol);
    if (matched) {
      const sWinner = matched.adjGap >= 0 ? leader.code : runner.code;
      const sRawTxt = fuelCorrectionEnabled && matched.rawGap != null ? `raw: ${matched.rawGap.toFixed(3)}s/lap • ` : '';
      const compMeta = getCompoundMeta(matched.compound);
      els.readoutHeadline.textContent = `Stint ${matched.stintNum} (L${matched.overlapStart}–L${matched.overlapEnd}, ${compMeta.label}): ${sWinner} averaged ${Math.abs(matched.adjGap).toFixed(3)}s/lap faster (${sRawTxt}${matched.nA} vs ${matched.nB} clean ${modeTxt} laps).`;
    } else {
      els.readoutHeadline.textContent = `Overall pooled (no matched compound window): ${leader.code} averaged ${gap.toFixed(3)}s/lap faster than ${runner.code} (${leader.n} vs ${runner.n} clean ${modeTxt} laps).`;
    }
    const pooledSummary = `Pooled all stints: ${leader.code} ${gap.toFixed(3)}s/lap${sensTxt}.`;
    const validDegs = degs.filter((d) => Number.isFinite(Number(d[slopeField])));
    const lowestDeg = validDegs.length ? validDegs.slice().sort((a, b) => a[slopeField] - b[slopeField])[0] : null;
    const degSummary = lowestDeg
      ? `Lowest trend: ${lowestDeg.driver_code} S${lowestDeg.stint_number} (${getCompoundMeta(lowestDeg.compound).short}, ${formatSlope(lowestDeg[slopeField])} s/lap, ${getTrendFitBadge(lowestDeg.n_clean_laps, lowestDeg[r2Field]).label}).`
      : '';
    els.readoutDetail.textContent = `${pooledSummary} ${degSummary}`.trim();
  } else if (driverMeans.length === 1) {
    els.readoutHeadline.textContent = `${driverMeans[0].code} averaged ${formatLapTime(driverMeans[0].mean)} across ${driverMeans[0].n} clean laps.`;
    els.readoutDetail.textContent = `${cleanLaps.length}/${laps.length} clean laps kept.`;
  } else {
    els.readoutHeadline.textContent = 'Not enough clean laps to summarize pace yet.';
    els.readoutDetail.textContent = 'Select drivers or adjust cleaning filters.';
  }

  const sampleOk = isRace
    ? cleanLaps.length >= 20 && driverMeans.every((d) => d.n >= 8)
    : cleanLaps.length >= 4 && driverMeans.every((d) => d.n >= 2);
  const overallConf = sampleOk
    ? { label: `Pace Sample: ${cleanLaps.length}/${laps.length} Clean Laps`, cls: 'conf-high' }
    : cleanLaps.length >= (isRace ? 8 : 2)
      ? { label: `Limited Sample: ${cleanLaps.length} Clean Laps`, cls: 'conf-med' }
      : { label: `Low Sample: ${cleanLaps.length} Clean Laps`, cls: 'conf-low' };
  els.readoutConfidencePill.textContent = overallConf.label;
  els.readoutConfidencePill.className = `confidence-pill ${overallConf.cls}`;
}

function renderEasyWorkspace(els, analysis, fuelCorrectionEnabled, fuelEffect) {
  if (!els.easyHeadline) return;
  const kind = resolveSessionKind(analysis);
  const isRace = kind === 'race';
  const isSingle = store.state.selectedDrivers.length === 1;

  if (els.easyEyebrow) {
    els.easyEyebrow.textContent = kind === 'qualifying'
      ? 'QUALIFYING TAKEAWAY'
      : kind === 'practice'
        ? 'PRACTICE TAKEAWAY'
        : 'RACE TAKEAWAY';
  }
  if (els.easyTelemetryTitle) {
    els.easyTelemetryTitle.textContent = isSingle ? 'Fastest-Clean-Lap Speed Trace' : 'Fastest-Clean-Lap Speed Comparison';
  }
  if (els.easyTelemetrySubtitle) {
    els.easyTelemetrySubtitle.textContent = isRace
      ? (isSingle
        ? 'Fastest clean racing lap (excludes Lap 1, pit, SC/VSC & IQR outliers) • 25-Minisector Track Map • Full 7-channel telemetry is in Advanced View'
        : 'Fastest clean racing lap per driver (excludes Lap 1, pit, SC/VSC & IQR outliers) • 25-Minisector Track Dominance • Full 7-channel telemetry is in Advanced View')
      : (isSingle
        ? 'Fastest clean flying lap (excludes pit in/out & cool-down outliers) • 25-Minisector Track Map • Full 7-channel telemetry is in Advanced View'
        : 'Fastest clean flying lap per driver (excludes pit in/out & cool-down outliers) • 25-Minisector Track Dominance • Full 7-channel telemetry is in Advanced View');
  }
  if (els.easyMetricPaceLabel) {
    els.easyMetricPaceLabel.textContent = !isRace
      ? (isSingle ? 'Fastest Clean Lap' : 'Fastest Clean Lap Gap')
      : (isSingle ? 'Average Clean Pace' : 'Pace Difference (Est. vs Raw)');
  }
  if (els.easyMetricPaceSub) {
    els.easyMetricPaceSub.textContent = !isRace
      ? (isSingle ? 'Best clean flying lap time in this session.' : 'Time gap between each driver’s fastest clean flying lap.')
      : (isSingle ? 'Mean clean racing lap pace.' : 'Fuel adjustment is an estimate for lighter cars late in the race.');
  }
  if (els.easyMetricLapsLabel) {
    els.easyMetricLapsLabel.textContent = isSingle ? 'Clean Laps Kept' : (isRace ? 'Clean Laps Compared' : 'Flying Laps Kept');
  }
  if (els.easyMetricLapsSub) {
    els.easyMetricLapsSub.textContent = isRace
      ? 'Excludes Lap 1, pit in/out laps, Safety Car/VSC, and outliers.'
      : 'Excludes pit in/out laps, neutralized laps, and slow/cool-down outliers.';
  }
  if (els.easyMetricBasisLabel) {
    els.easyMetricBasisLabel.textContent = isSingle ? 'Analysis Scope' : (isRace ? 'Comparison Basis' : 'Fastest Lap Basis');
  }
  if (els.easyMetricBasisSub) {
    els.easyMetricBasisSub.textContent = isSingle
      ? 'Single-driver clean-lap summary.'
      : (isRace ? 'Matched race stint when both drivers have clean laps.' : 'Fastest clean lap per driver (matches the telemetry cards below).');
  }

  if (!analysis) {
    const hasDrivers = store.state.selectedDrivers.length > 0;
    els.easyHeadline.textContent = hasDrivers
      ? 'Loading or awaiting session analysis for selected drivers.'
      : 'Select at least one driver in the left panel to see session pace and telemetry.';
    if (els.easyCaveat) {
      els.easyCaveat.textContent = hasDrivers
        ? 'Fetching clean-lap pace, stint trends, and telemetry.'
        : 'Choose 1 driver for a solo pace & telemetry breakdown, or 2 drivers for a head-to-head comparison.';
    }
    if (els.easySamplePill) {
      els.easySamplePill.textContent = hasDrivers ? 'Awaiting Data' : 'No Drivers Selected';
      els.easySamplePill.className = 'confidence-pill conf-med';
    }
    odometerUpdate(els.easyMetricPace, '—', { animate: false });
    odometerUpdate(els.easyMetricLaps, '—', { animate: false });
    if (els.easyMetricBasis) els.easyMetricBasis.textContent = '—';
    return;
  }

  const laps = analysis.laps || [];
  const cleanLaps = laps.filter((l) => l.is_clean);
  const paceCol = fuelCorrectionEnabled && isRace ? 'lap_duration_fuel_corrected' : 'lap_duration';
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
    els.easyCaveat.textContent = !isRace
      ? 'Based on clean flying laps (excludes pit in/out laps, neutralized laps, and slow/cool-down outliers). Qualifying and Practice sessions do not apply race fuel-burn adjustments.'
      : fuelCorrectionEnabled
        ? `Based on clean racing laps (excludes Lap 1, pit stops, and Safety Car laps). Fuel adjustment (${Number(fuelEffect).toFixed(3)}s/lap) is an estimate and cannot separate traffic or track evolution.`
        : 'Based on clean racing laps (excludes Lap 1, pit stops, and Safety Car laps). Showing raw lap times with fuel adjustment turned off.';
  }

  const sampleOk = isRace
    ? cleanLaps.length >= 20 && driverMeans.every((d) => d.n >= 8)
    : cleanLaps.length >= 4 && driverMeans.every((d) => d.n >= 2);
  if (els.easySamplePill) {
    els.easySamplePill.textContent = `${cleanLaps.length}/${laps.length} Clean Laps`;
    els.easySamplePill.className = `confidence-pill ${sampleOk ? 'conf-high' : cleanLaps.length >= (isRace ? 8 : 2) ? 'conf-med' : 'conf-low'}`;
  }

  if (!isRace) {
    const fastestList = getFastestCleanByDriver(laps);
    if (fastestList.length >= 2) {
      const [leader, runner] = fastestList;
      const gap = runner.best - leader.best;
      els.easyHeadline.textContent = `${leader.code} ${formatLapTime(leader.best)} — ahead of ${runner.code} (${formatLapTime(runner.best)}) by ${gap.toFixed(3)}s.`;
      odometerUpdate(els.easyMetricPace, `${gap.toFixed(3)}s (${leader.code} faster)`);
      if (els.easyMetricBasis) els.easyMetricBasis.textContent = `Fastest clean lap (${leader.code} L${leader.lapNum} vs ${runner.code} L${runner.lapNum})`;
    } else if (fastestList.length === 1) {
      const [only] = fastestList;
      els.easyHeadline.textContent = `${only.code} set a fastest clean lap of ${formatLapTime(only.best)} (Lap ${only.lapNum}).`;
      odometerUpdate(els.easyMetricPace, formatLapTime(only.best));
      if (els.easyMetricBasis) els.easyMetricBasis.textContent = `Single driver (L${only.lapNum})`;
    } else {
      els.easyHeadline.textContent = 'Not enough clean flying laps to summarize pace yet.';
      odometerUpdate(els.easyMetricPace, '—', { animate: false });
      if (els.easyMetricBasis) els.easyMetricBasis.textContent = 'Insufficient clean laps';
    }
    return;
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

    const matched = findMatchedStintComparison(cleanLaps, leader.code, runner.code, paceCol);
    if (matched) {
      const sWinner = matched.adjGap >= 0 ? leader.code : runner.code;
      const sOther = sWinner === leader.code ? runner.code : leader.code;
      const adjAbs = Math.abs(matched.adjGap).toFixed(3);
      const rawStr = matched.rawGap != null ? `${matched.rawGap.toFixed(3)}s/lap raw` : 'raw unavailable';
      const compMeta = getCompoundMeta(matched.compound);
      els.easyHeadline.textContent = fuelCorrectionEnabled
        ? `${sWinner} was faster than ${sOther} in Stint ${matched.stintNum} (L${matched.overlapStart}–L${matched.overlapEnd}, ${compMeta.label}) — averaging ${adjAbs}s/lap quicker (fuel-adjusted estimate; ${rawStr}).`
        : `${sWinner} was faster than ${sOther} in Stint ${matched.stintNum} (L${matched.overlapStart}–L${matched.overlapEnd}, ${compMeta.label}) — averaging ${adjAbs}s/lap quicker (raw lap times).`;
      odometerUpdate(els.easyMetricPace, fuelCorrectionEnabled ? `${adjAbs}s/lap (est.) • ${rawStr}` : `${adjAbs}s/lap (raw)`);
      if (els.easyMetricBasis) els.easyMetricBasis.textContent = `Stint ${matched.stintNum} L${matched.overlapStart}–L${matched.overlapEnd} ${compMeta.short} (${matched.nA} vs ${matched.nB} laps)`;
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
    const hasDrivers = store.state.selectedDrivers.length > 0;
    renderEasyWorkspace(els, null, fuelCorrectionEnabled, fuelEffect);
    if (els.readoutHeadline) {
      els.readoutHeadline.textContent = hasDrivers
        ? 'Awaiting session readout for selected drivers.'
        : 'Select at least one driver to generate a session readout.';
    }
    if (els.readoutDetail) {
      els.readoutDetail.textContent = 'Use the Drivers panel on the left to compare pace, tyre wear, and distance-aligned telemetry.';
    }
    if (els.readoutConfidencePill) {
      els.readoutConfidencePill.textContent = hasDrivers ? 'Awaiting Data' : 'No Drivers Selected';
      els.readoutConfidencePill.className = 'confidence-pill conf-med';
    }
    els.cleaningBadgeText.textContent = '0 / 0 clean laps kept';
    els.cleaningBreakdown.innerHTML = '<div class="muted-text">Select at least one driver.</div>';
    els.degradationTbody.innerHTML = '<tr><td colspan="9" class="empty-cell">Select drivers to model stint degradation.</td></tr>';
    els.idealLapsTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">Select drivers to compute sector ideals.</td></tr>';
    els.pitCrossoverTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">Select drivers to estimate pit crossovers.</td></tr>';
    if (els.kpiCleanLaps) els.kpiCleanLaps.textContent = '—';
    if (els.kpiFuelModel) els.kpiFuelModel.textContent = '—';
    if (els.kpiNeutralized) els.kpiNeutralized.textContent = '—';
    if (els.kpiBestIdeal) els.kpiBestIdeal.textContent = '—';
    if (els.kpiLowestDeg) els.kpiLowestDeg.textContent = '—';
    if (els.racePaceTitle) els.racePaceTitle.textContent = 'Race Pace & Track Status';
    if (els.racePaceSubtitle) els.racePaceSubtitle.textContent = 'Select drivers to plot lap times.';
    if (els.raceTraceTitle) els.raceTraceTitle.textContent = 'Pit-Wall Cumulative Race Trace';
    if (els.raceTraceSubtitle) els.raceTraceSubtitle.textContent = 'Time delta vs comparison mean pace (s) • Higher = Ahead on track';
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

  const isRace = resolveSessionKind(analysis) === 'race';
  const isSingle = store.state.selectedDrivers.length === 1;

  els.kpiCleanLaps.textContent = `${cleanCount} / ${totalCount}`;
  els.kpiFuelModel.textContent = !isRace
    ? 'N/A (Non-Race)'
    : fuelCorrectionEnabled
      ? `Fuel-Adj (${Number(fuelEffect).toFixed(3)} s/lap)`
      : 'Raw Lap Times (OFF)';
  const neutral = analysis.neutralized_laps || [];
  els.kpiNeutralized.textContent = neutral.length
    ? `${neutral.length} ${isRace ? 'race ' : ''}laps (${neutral.slice(0, 4).join(', ')}${neutral.length > 4 ? '…' : ''})`
    : 'None (Green)';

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

  if (els.racePaceTitle) {
    els.racePaceTitle.textContent = isRace ? 'Race Pace & Track Status' : 'Lap Times & Track Status';
  }
  if (els.racePaceSubtitle) {
    els.racePaceSubtitle.textContent = !isRace
      ? 'Raw lap times (m:ss.SSS) • Drag or use slider to zoom'
      : fuelCorrectionEnabled
        ? `Fuel-corrected lap times (-${Number(fuelEffect).toFixed(3)} s/lap remaining fuel) • Drag or use slider to zoom`
        : 'Raw lap times (fuel correction OFF) • Drag or use slider to zoom';
  }
  if (els.raceTraceTitle) {
    els.raceTraceTitle.textContent = isRace ? 'Pit-Wall Cumulative Race Trace' : 'Session Cumulative Delta';
  }
  if (els.raceTraceSubtitle) {
    const baseSub = isSingle
      ? 'Time delta vs driver mean lap (s) • Higher = Faster'
      : isRace
        ? 'Time delta vs comparison mean pace (s) • Higher = Ahead on track'
        : 'Time delta vs session mean lap (s) • Higher = Faster';
    const holeNotices = [];
    if (isRace) {
      const byDrv = new Map();
      for (const l of laps) {
        const key = l.driver_code || String(l.driver_number ?? '');
        if (!key || !Number.isFinite(Number(l.lap_number))) continue;
        if (!byDrv.has(key)) byDrv.set(key, []);
        byDrv.get(key).push(Number(l.lap_number));
      }
      for (const [drv, nums] of byDrv.entries()) {
        const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
        if (!sorted.length) continue;
        if (sorted[0] > 1) {
          holeNotices.push(`${drv} missing L1–L${sorted[0] - 1}`);
        } else {
          for (let i = 1; i < sorted.length; i += 1) {
            if (sorted[i] !== sorted[i - 1] + 1) {
              const gStart = sorted[i - 1] + 1;
              const gEnd = sorted[i] - 1;
              holeNotices.push(gStart === gEnd ? `${drv} missing L${gStart}` : `${drv} missing L${gStart}–L${gEnd}`);
              break;
            }
          }
        }
      }
    }
    els.raceTraceSubtitle.textContent = holeNotices.length
      ? `${baseSub} • Trace broken & re-zeroed after missing laps (${holeNotices.join('; ')})`
      : baseSub;
  }

  strategyCharts.renderAll({ analysis, driversMap: getDriversMap(), fuelCorrectionEnabled: isRace && fuelCorrectionEnabled, showOutliers, theme });
  // Break race-trace line series across missing-lap holes with explicit null points so ECharts never
  // draws diagonal bridges across missing laps, and ensure dataZoom spans 0..100% on fresh render.
  if (strategyCharts.traceChart) {
    const traceOpt = strategyCharts.traceChart.getOption?.();
    const traceSeries = Array.isArray(traceOpt?.series) ? traceOpt.series : [];
    let traceChanged = false;
    const nextTraceSeries = traceSeries.map((s) => {
      if (s?.type !== 'line' || !Array.isArray(s.data) || s.data.length < 2) return s;
      const nextData = [];
      let prevX = null;
      let insertedBreak = false;
      for (const item of s.data) {
        const coords = Array.isArray(item) ? item : item?.value;
        const curX = Array.isArray(coords) ? Number(coords[0]) : NaN;
        if (Number.isInteger(prevX) && Number.isInteger(curX) && curX > prevX + 1) {
          nextData.push(Array.isArray(item) ? [prevX + 1, null] : { value: [prevX + 1, null] });
          insertedBreak = true;
        }
        nextData.push(item);
        prevX = Number.isInteger(curX) ? curX : null;
      }
      if (!insertedBreak && s.connectNulls === false) return s;
      traceChanged = true;
      return { ...s, data: nextData, connectNulls: false };
    });
    const tracePatch = {};
    if (traceChanged) tracePatch.series = nextTraceSeries;
    if (Array.isArray(traceOpt?.dataZoom) && traceOpt.dataZoom.length) {
      tracePatch.dataZoom = traceOpt.dataZoom.map((dz) => ({ ...dz, start: 0, end: 100 }));
    }
    if (Object.keys(tracePatch).length) {
      strategyCharts.traceChart.setOption(tracePatch);
    }
  }
  // Stagger close SC/VSC markArea labels (< 8 laps apart) so adjacent bands (e.g. L29–30 and L33–34) never collide.
  for (const chart of [strategyCharts.traceChart, strategyCharts.paceChart]) {
    const opt = chart?.getOption?.();
    const series = Array.isArray(opt?.series) ? opt.series : [];
    const targetIdx = series.findIndex((s) => Array.isArray(s?.markArea?.data) && s.markArea.data.length > 1);
    if (targetIdx === -1) continue;
    const target = series[targetIdx];
    let prevEnd = -Infinity;
    let staggerIdx = 0;
    const nextAreas = target.markArea.data.map((pair) => {
      const start = Number(pair?.[0]?.xAxis);
      const end = Number(pair?.[1]?.xAxis);
      if (Number.isFinite(start) && Number.isFinite(prevEnd) && (start - prevEnd) < 8) {
        staggerIdx = (staggerIdx + 1) % 3;
      } else {
        staggerIdx = 0;
      }
      if (Number.isFinite(end)) prevEnd = end;
      const origName = String(pair[0]?.name || '');
      const widthLaps = Number.isFinite(start) && Number.isFinite(end) ? (end - start) : 2;
      const nextName = widthLaps < 1.2 ? origName.replace('SC/VSC ', '') : origName;
      return [
        {
          ...pair[0],
          name: nextName,
          label: {
            ...(pair[0]?.label || {}),
            show: true,
            position: 'insideTop',
            distance: 4 + staggerIdx * 14,
          },
        },
        pair[1],
      ];
    });
    const nextSeries = series.slice();
    nextSeries[targetIdx] = { ...target, markArea: { ...target.markArea, data: nextAreas } };
    chart.setOption({ series: nextSeries });
  }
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
