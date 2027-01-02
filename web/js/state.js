/**
 * PitWall Tempo — Centralized Reactive State, URL Deep-Link Sync & Formatting Utilities
 */

export const DEFAULT_STATE = {
  year: 2023,
  meetingKey: null,
  sessionKey: 7953, // 2023 Bahrain Grand Prix Race
  selectedDrivers: [14, 55], // Alonso vs Sainz
  fuelCorrectionEnabled: true,
  fuelEffect: 0.06,
  showOutliers: false,
  pitLoss: 23.0,
  iqrK: 1.5,
  viewMode: 'easy', // 'easy' | 'combined' | 'strategy' | 'telemetry'
  theme: 'dark', // 'dark' | 'light'
  telemetryLapIds: [], // e.g. ['14:36', '55:37']
  customLapColors: {}, // lap_id -> '#hex'
  simLap: 1,
  simMode: 'lap', // 'lap' | 'fastest'
  simSync: 'race', // 'race' | 'ghost'
};

export const COMPOUND_META = {
  SOFT: { short: 'S', label: 'Soft', cls: 'compound-soft', color: '#ef4444' },
  MEDIUM: { short: 'M', label: 'Medium', cls: 'compound-medium', color: '#eab308' },
  HARD: { short: 'H', label: 'Hard', cls: 'compound-hard', color: '#f1f5f9' },
  INTERMEDIATE: { short: 'I', label: 'Inter', cls: 'compound-inter', color: '#22c55e' },
  WET: { short: 'W', label: 'Wet', cls: 'compound-wet', color: '#3b82f6' },
  UNKNOWN: { short: 'U', label: 'Unknown', cls: 'compound-unknown', color: '#64748b' },
};

const FALLBACK_PALETTE = [
  '#38bdf8',
  '#f97316',
  '#a855f7',
  '#22c55e',
  '#eab308',
  '#ec4899',
  '#14b8a6',
  '#f43f5e',
];

export function getCompoundMeta(compound) {
  const key = String(compound || 'UNKNOWN').toUpperCase();
  return COMPOUND_META[key] || COMPOUND_META.UNKNOWN;
}

export function normalizeHexColor(hex, fallback = '#38bdf8') {
  if (!hex || typeof hex !== 'string') return fallback;
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  return fallback;
}

/**
 * Shifts or accents a hex color when comparing multiple laps from the same driver/team
 * so every telemetry trace and track dominance segment remains visually distinct.
 */
export function deriveDistinctColor(baseHex, occurrenceIndex = 0) {
  const norm = normalizeHexColor(baseHex);
  if (occurrenceIndex <= 0) return norm;
  return FALLBACK_PALETTE[(occurrenceIndex - 1) % FALLBACK_PALETTE.length];
}

/**
 * Format seconds into motorsport lap time string `m:ss.SSS` (e.g. 96.156 -> `1:36.156`).
 */
export function formatLapTime(seconds, precision = 3) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return '—';
  }
  const val = Number(seconds);
  if (!Number.isFinite(val) || val <= 0) return '—';
  const mins = Math.floor(val / 60);
  const rem = val - mins * 60;
  const secStr = rem.toFixed(precision).padStart(precision > 0 ? 3 + precision : 2, '0');
  return mins > 0 ? `${mins}:${secStr}` : `${rem.toFixed(precision)}s`;
}

export function formatSignedDelta(seconds, precision = 3) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return '—';
  }
  const val = Number(seconds);
  if (!Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(precision)}s`;
}

export function formatExcludeReason(reason) {
  const map = {
    keep: 'Clean Racing Lap',
    lap_1: 'Lap 1 Standing Start',
    pit_in_lap: 'Pit In-Lap',
    pit_out_lap: 'Pit Out-Lap',
    deleted_lap: 'Deleted (Track Limits)',
    safety_car_vsc: 'SC / VSC / Red Flag',
    outlier_iqr: 'IQR Pace Outlier',
    missing_time: 'Missing Lap Time',
  };
  return map[reason] || String(reason || 'Excluded');
}

export function formatExcludeShortBadge(reason) {
  const map = {
    lap_1: 'L1',
    pit_in_lap: 'PIT IN',
    pit_out_lap: 'PIT OUT',
    deleted_lap: 'DEL',
    safety_car_vsc: 'SC/VSC',
    outlier_iqr: 'IQR',
    missing_time: 'N/A',
  };
  return map[reason] || 'EXCL';
}

export function getSessionKind(sessionObj) {
  const name = String(sessionObj?.session_name || '').toLowerCase();
  const type = String(sessionObj?.session_type || '').toLowerCase();
  const combined = `${type} ${name}`;
  if (combined.includes('qualifying') || combined.includes('shootout')) return 'qualifying';
  if (combined.includes('practice')) return 'practice';
  return 'race';
}

export class Store {
  constructor() {
    this.state = {
      ...DEFAULT_STATE,
      catalog: null,
      driversRoster: [],
      analysis: null,
      telemetry: null,
      loadingAnalysis: false,
      loadingTelemetry: false,
      loadError: null,
      shareUnavailableReason: null,
      urlWarnings: [],
      explicitSessionFromUrl: false,
      explicitDriversFromUrl: false,
      playback: {
        playing: false,
        speed: 1,
        distancePct: 0,
      },
    };
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  update(patch, { syncUrl = true, notify = true, historyMode = 'replace' } = {}) {
    const prev = { ...this.state };
    Object.assign(this.state, patch);
    if (syncUrl) {
      this.writeUrlParams(historyMode);
    }
    if (notify) {
      for (const fn of this.listeners) {
        fn(this.state, prev);
      }
    }
  }

  initFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const savedTheme = window.localStorage?.getItem('pitwall_theme');
    const patch = {
      year: DEFAULT_STATE.year,
      sessionKey: DEFAULT_STATE.sessionKey,
      selectedDrivers: [...DEFAULT_STATE.selectedDrivers],
      fuelCorrectionEnabled: DEFAULT_STATE.fuelCorrectionEnabled,
      fuelEffect: DEFAULT_STATE.fuelEffect,
      showOutliers: DEFAULT_STATE.showOutliers,
      pitLoss: DEFAULT_STATE.pitLoss,
      viewMode: DEFAULT_STATE.viewMode,
      telemetryLapIds: [],
      simLap: DEFAULT_STATE.simLap,
      simMode: DEFAULT_STATE.simMode,
      simSync: DEFAULT_STATE.simSync,
      explicitSessionFromUrl: false,
      explicitDriversFromUrl: false,
    };
    const warnings = [];

    if (savedTheme === 'light' || savedTheme === 'dark') {
      patch.theme = savedTheme;
    }

    if (params.has('year')) {
      const y = Number.parseInt(params.get('year'), 10);
      if (Number.isInteger(y) && y >= 2023 && y <= 2030) {
        patch.year = y;
      } else {
        warnings.push(`Invalid season "${params.get('year')}" in URL — fell back to ${DEFAULT_STATE.year}.`);
      }
    }

    if (params.has('session')) {
      const s = Number.parseInt(params.get('session'), 10);
      if (Number.isFinite(s) && s > 0) {
        patch.sessionKey = s;
        patch.explicitSessionFromUrl = true;
      } else {
        warnings.push(`Invalid session "${params.get('session')}" in URL — fell back to default session.`);
      }
    } else if (patch.year && patch.year !== DEFAULT_STATE.year) {
      // Let catalog pick default Race session for non-2023 year when session is unspecified
      patch.sessionKey = null;
    }

    if (params.has('drivers')) {
      const raw = params.get('drivers') || '';
      const parsed = Array.from(
        new Set(
          raw
            .split(',')
            .map((t) => Number.parseInt(t.trim(), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
        )
      );
      if (parsed.length === 0) {
        warnings.push('Invalid driver selection in URL — fell back to default comparison.');
      } else if (parsed.length > 2) {
        warnings.push('URL requested more than 2 drivers — fell back to default 2-driver comparison.');
      } else {
        patch.selectedDrivers = parsed;
        patch.explicitDriversFromUrl = true;
      }
    }

    if (params.has('fuel')) {
      const f = Number.parseFloat(params.get('fuel'));
      if (Number.isFinite(f) && f >= 0 && f <= 0.2) {
        if (f === 0) {
          patch.fuelCorrectionEnabled = false;
          patch.fuelEffect = DEFAULT_STATE.fuelEffect;
        } else {
          patch.fuelCorrectionEnabled = true;
          patch.fuelEffect = Number(f.toFixed(3));
        }
      } else {
        warnings.push(`Invalid fuel "${params.get('fuel')}" in URL — using default ${DEFAULT_STATE.fuelEffect} s/lap.`);
      }
    }

    if (params.has('outliers')) {
      const o = params.get('outliers');
      patch.showOutliers = o === '1' || o === 'true';
    }

    if (params.has('pit_loss')) {
      const p = Number.parseFloat(params.get('pit_loss'));
      if (Number.isFinite(p) && p >= 5 && p <= 60) {
        patch.pitLoss = Number(p.toFixed(1));
      } else {
        warnings.push(`Invalid pit_loss "${params.get('pit_loss')}" in URL — using default ${DEFAULT_STATE.pitLoss.toFixed(1)}s.`);
      }
    }

    if (params.has('view')) {
      const v = params.get('view');
      if (['easy', 'combined', 'strategy', 'telemetry', 'sim'].includes(v)) {
        patch.viewMode = v;
      } else {
        warnings.push(`Unknown view "${v}" in URL — fell back to Easy View.`);
      }
    }

    if (params.has('laps')) {
      const rawLaps = params.get('laps') || '';
      const validTokens = rawLaps
        .split(',')
        .map((t) => t.trim())
        .filter((t) => /^\d+:\d+$/.test(t));
      if (validTokens.length > 0) {
        const uniqueTokens = Array.from(new Set(validTokens)).slice(0, 6);
        const drvSet = new Set((patch.selectedDrivers || []).map(Number));
        const filteredTokens = drvSet.size > 0
          ? uniqueTokens.filter((t) => drvSet.has(Number(t.split(':')[0])))
          : uniqueTokens;
        if (filteredTokens.length < uniqueTokens.length) {
          warnings.push('Dropped deep-linked telemetry laps for drivers not in the selected comparison.');
        }
        patch.telemetryLapIds = filteredTokens;
      } else if (rawLaps.trim().length > 0) {
        warnings.push('Invalid lap tokens in URL — cleared telemetry lap selection.');
      }
    }

    if (params.has('sim_lap')) {
      const sl = Number.parseInt(params.get('sim_lap'), 10);
      if (Number.isFinite(sl) && sl >= 1 && sl <= 500) {
        patch.simLap = sl;
      }
    }

    if (params.has('sim_mode')) {
      const sm = params.get('sim_mode');
      if (sm === 'lap' || sm === 'fastest') patch.simMode = sm;
    }

    if (params.has('sim_sync')) {
      const ss = params.get('sim_sync');
      if (ss === 'race' || ss === 'ghost') patch.simSync = ss;
    }

    patch.urlWarnings = warnings;
    Object.assign(this.state, patch);
  }

  buildShareUrl() {
    const s = this.state;
    const params = new URLSearchParams();
    params.set('year', String(s.year));
    if (s.sessionKey) {
      params.set('session', String(s.sessionKey));
    }
    if (s.selectedDrivers.length > 0) {
      params.set('drivers', s.selectedDrivers.join(','));
    }
    params.set(
      'fuel',
      s.fuelCorrectionEnabled ? Number(s.fuelEffect).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : '0'
    );
    params.set('outliers', s.showOutliers ? '1' : '0');
    if (Number(s.pitLoss) !== 23.0) {
      params.set('pit_loss', Number(s.pitLoss).toFixed(1));
    }
    if (s.viewMode !== 'easy') {
      params.set('view', s.viewMode);
    }
    if (s.telemetryLapIds.length > 0) {
      params.set('laps', s.telemetryLapIds.join(','));
    }
    if (s.viewMode === 'sim') {
      if (Number.isFinite(Number(s.simLap)) && Number(s.simLap) >= 1) {
        params.set('sim_lap', String(Math.round(Number(s.simLap))));
      }
      if (s.simMode && s.simMode !== 'lap') {
        params.set('sim_mode', String(s.simMode));
      }
      if (s.simSync && s.simSync !== 'race') {
        params.set('sim_sync', String(s.simSync));
      }
    }
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}?${params.toString()}`;
  }

  writeUrlParams(historyMode = 'replace') {
    try {
      const nextUrl = this.buildShareUrl();
      const rel = nextUrl.slice(window.location.origin.length);
      const curRel = `${window.location.pathname}${window.location.search}`;
      if (historyMode === 'push' && rel !== curRel) {
        window.history.pushState(null, '', rel);
      } else {
        window.history.replaceState(null, '', rel);
      }
    } catch (_) {
      // ignore history errors in sandboxed contexts
    }
  }
}

export const store = new Store();
