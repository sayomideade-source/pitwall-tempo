/**
 * PitWall Tempo — Sim Replay Data & Math Module
 * Fetches and normalizes lap-by-lap replay data (/api/sessions/{session_key}/lap-replay)
 * and Fastest-clean telemetry data into a unified time-aligned replay model.
 */

import { normalizeHexColor } from './state.js';

const DEFAULT_DRIVER_COLORS = ['#22D3EE', '#F97316'];

/**
 * Fetch lap-by-lap replay data for two drivers on a specific lap.
 * @param {number|string} sessionKey
 * @param {number[]} drivers - Two driver numbers
 * @param {number} lap
 * @param {AbortSignal} [signal]
 */
export async function fetchLapReplay(sessionKey, drivers, lap, signal) {
  const params = new URLSearchParams({
    drivers: drivers.join(','),
    lap: String(lap),
  });
  const url = `/api/sessions/${encodeURIComponent(sessionKey)}/lap-replay?${params.toString()}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) {
        detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
      }
    } catch (_) {
      // ignore parse failure
    }
    throw new Error(detail);
  }
  return res.json();
}

/**
 * Normalize a driver entry from GET /api/sessions/{session_key}/lap-replay.
 */
function normalizeReplayDriver(raw, index) {
  const samples = Array.isArray(raw?.samples)
    ? raw.samples
        .map((s) => ({
          t: Number(s.t),
          x: Number(s.x),
          y: Number(s.y),
          speed: Number.isFinite(Number(s.speed)) ? Number(s.speed) : null,
          throttle: Number.isFinite(Number(s.throttle)) ? Number(s.throttle) : null,
          brake: Number.isFinite(Number(s.brake)) ? Number(s.brake) : null,
          gear: Number.isFinite(Number(s.gear)) ? Number(s.gear) : null,
          drs: Number.isFinite(Number(s.drs)) ? Number(s.drs) : null,
        }))
        .filter((s) => Number.isFinite(s.t) && Number.isFinite(s.x) && Number.isFinite(s.y))
        .sort((a, b) => a.t - b.t)
    : [];

  const lastSampleT = samples.length > 0 ? samples[samples.length - 1].t : 0;
  const lapTimeRaw = Number(raw?.lap_time);
  const lapTime = Number.isFinite(lapTimeRaw) && lapTimeRaw > 0 ? lapTimeRaw : lastSampleT;

  return {
    code: raw?.code || `D${index + 1}`,
    number: Number.isFinite(Number(raw?.number)) ? Number(raw.number) : null,
    color: normalizeHexColor(raw?.team_colour, DEFAULT_DRIVER_COLORS[index % 2]),
    lapTime: lapTime > 0 ? lapTime : 0,
    maxT: Math.max(lastSampleT, lapTime > 0 ? lapTime : 0),
    compound: raw?.compound || null,
    tyreAge: Number.isFinite(Number(raw?.tyre_age)) ? Number(raw.tyre_age) : null,
    samples,
  };
}

/**
 * Build a unified ReplaySession from the lap-replay API response.
 */
export function buildLapReplaySession(apiData) {
  const rawDrivers = Array.isArray(apiData?.drivers) ? apiData.drivers : [];
  const drivers = [0, 1].map((i) => normalizeReplayDriver(rawDrivers[i] || {}, i));
  const flags = {
    pit: Boolean(apiData?.flags?.pit),
    safety_car: Boolean(apiData?.flags?.safety_car),
    vsc: Boolean(apiData?.flags?.vsc),
    deleted: Boolean(apiData?.flags?.deleted),
    missing_telemetry:
      Boolean(apiData?.flags?.missing_telemetry) ||
      drivers.some((d) => d.samples.length < 2),
  };

  return {
    mode: 'lap',
    lap: Number(apiData?.lap) || 1,
    totalLaps: Number(apiData?.total_laps) || 1,
    sessionType: apiData?.session_type || 'Race',
    flags,
    drivers,
  };
}

/**
 * Convert store.state.telemetry (Fastest-clean laps) into the unified ReplaySession shape.
 */
export function buildFastestCleanSession(telemetry, analysis) {
  const laps = Array.isArray(telemetry?.laps) ? telemetry.laps : [];
  if (laps.length < 2) return null;

  const drivers = [0, 1].map((i) => {
    const lap = laps[i];
    const xs = Array.isArray(lap.x) ? lap.x : [];
    const ys = Array.isArray(lap.y) ? lap.y : [];
    const n = Math.min(xs.length, ys.length);
    const lapTimeRaw = Number(lap.lap_duration_s ?? lap.lap_duration);
    const lapTime = Number.isFinite(lapTimeRaw) && lapTimeRaw > 0 ? lapTimeRaw : 90;

    const samples = [];
    for (let k = 0; k < n; k += 1) {
      const x = Number(xs[k]);
      const y = Number(ys[k]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const pct = n > 1 ? k / (n - 1) : 0;
      samples.push({
        t: pct * lapTime,
        x,
        y,
        speed: Number.isFinite(Number(lap.speed?.[k])) ? Number(lap.speed[k]) : null,
        throttle: Number.isFinite(Number(lap.throttle?.[k])) ? Number(lap.throttle[k]) : null,
        brake: Number.isFinite(Number(lap.brake?.[k])) ? Number(lap.brake[k]) : null,
        gear: Number.isFinite(Number(lap.gear?.[k])) ? Number(lap.gear[k]) : null,
        drs: Number.isFinite(Number(lap.drs?.[k])) ? Number(lap.drs[k]) : null,
      });
    }

    return {
      code: lap.driver_code || `D${i + 1}`,
      number: Number.isFinite(Number(lap.driver_number)) ? Number(lap.driver_number) : null,
      color: normalizeHexColor(lap.team_colour, DEFAULT_DRIVER_COLORS[i % 2]),
      lapTime,
      maxT: lapTime,
      compound: lap.compound || null,
      tyreAge: Number.isFinite(Number(lap.tyre_age_at_lap)) ? Number(lap.tyre_age_at_lap) : null,
      lapNumber: Number(lap.lap_number) || null,
      samples,
    };
  });

  return {
    mode: 'fastest',
    lap: null,
    totalLaps: Number(analysis?.total_laps) || 1,
    sessionType: analysis?.session_type || 'Race',
    flags: {
      pit: false,
      safety_car: false,
      vsc: false,
      deleted: false,
      missing_telemetry: drivers.some((d) => d.samples.length < 2),
    },
    drivers,
  };
}

/**
 * Compute real cumulative race-clock start offsets (in seconds) for two drivers entering `lap`.
 * Returns [offset0, offset1] where >=0 means how many seconds ahead of the trailing car
 * each driver is when the trailing car crosses the start line of `lap`.
 * Returns { offsets: [0, 0], rawGapSec: 0, supported: false } if cumulative data is unavailable.
 */
export function computeRaceClockOffsets(analysis, driverNums, lap) {
  const sessionType = String(analysis?.session_type || analysis?.session_name || '').toLowerCase();
  if (sessionType && sessionType !== 'race' && !sessionType.includes('sprint')) {
    return { offsets: [0, 0], rawGapSec: 0, supported: false };
  }
  const allLaps = Array.isArray(analysis?.laps) ? analysis.laps : [];
  if (!allLaps.length || !Array.isArray(driverNums) || driverNums.length < 2 || lap <= 1) {
    return { offsets: [0, 0], rawGapSec: 0, supported: lap <= 1 };
  }

  const cumTimes = [0, 0];
  for (let i = 0; i < 2; i += 1) {
    const num = Number(driverNums[i]);
    const prevLaps = allLaps.filter(
      (l) => Number(l.driver_number) === num && Number(l.lap_number) >= 1 && Number(l.lap_number) < lap,
    );
    if (prevLaps.length === 0) {
      return { offsets: [0, 0], rawGapSec: 0, supported: false };
    }
    let sum = 0;
    for (const l of prevLaps) {
      const dur = Number(l.lap_duration);
      if (!Number.isFinite(dur) || dur <= 0) {
        return { offsets: [0, 0], rawGapSec: 0, supported: false };
      }
      sum += dur;
    }
    cumTimes[i] = sum;
  }

  // Smaller cumulative time = further ahead in the race.
  const maxCum = Math.max(cumTimes[0], cumTimes[1]);
  const lead0 = Math.max(0, maxCum - cumTimes[0]);
  const lead1 = Math.max(0, maxCum - cumTimes[1]);
  return {
    offsets: [lead0, lead1],
    rawGapSec: Math.abs(cumTimes[0] - cumTimes[1]),
    supported: true,
  };
}

const _distCache = new WeakMap();

function _getCumDistFracs(samples) {
  let cached = _distCache.get(samples);
  if (cached) return cached;
  const n = samples.length;
  const cum = new Float64Array(n);
  let total = 0;
  for (let i = 1; i < n; i += 1) {
    const dx = (samples[i].x || 0) - (samples[i - 1].x || 0);
    const dy = (samples[i].y || 0) - (samples[i - 1].y || 0);
    total += Math.hypot(dx, dy);
    cum[i] = total;
  }
  const fracs = new Float64Array(n);
  if (total > 1e-6) {
    for (let i = 0; i < n; i += 1) fracs[i] = cum[i] / total;
  } else {
    for (let i = 0; i < n; i += 1) fracs[i] = n > 1 ? i / (n - 1) : 0;
  }
  _distCache.set(samples, fracs);
  return fracs;
}

/**
 * Binary-search + linear interpolation of a driver's telemetry sample at time `tSec`.
 */
export function sampleDriverAtTime(samples, tSec) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  if (samples.length === 1 || tSec <= samples[0].t) {
    return { ...samples[0], progress: 0, distProgress: 0 };
  }
  const lastIdx = samples.length - 1;
  if (tSec >= samples[lastIdx].t) {
    return { ...samples[lastIdx], progress: 1, distProgress: 1 };
  }

  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t <= tSec) lo = mid;
    else hi = mid;
  }

  const a = samples[lo];
  const b = samples[hi];
  const span = b.t - a.t;
  const f = span > 1e-6 ? Math.max(0, Math.min(1, (tSec - a.t) / span)) : 0;

  const lerpOpt = (va, vb) => {
    if (va === null && vb === null) return null;
    if (va === null) return vb;
    if (vb === null) return va;
    return va + (vb - va) * f;
  };

  const totalT = samples[lastIdx].t - samples[0].t;
  const progress = totalT > 0 ? Math.max(0, Math.min(1, (tSec - samples[0].t) / totalT)) : 0;
  const fracs = _getCumDistFracs(samples);
  const distProgress = fracs[lo] + (fracs[hi] - fracs[lo]) * f;

  return {
    t: tSec,
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    speed: lerpOpt(a.speed, b.speed),
    throttle: lerpOpt(a.throttle, b.throttle),
    brake: lerpOpt(a.brake, b.brake),
    gear: f < 0.5 ? a.gear : b.gear,
    drs: f < 0.5 ? a.drs : b.drs,
    progress,
    distProgress,
  };
}
