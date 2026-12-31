/**
 * PitWall Tempo — Sim Replay Data & Math Module
 * Fetches and normalizes lap-by-lap replay data (/api/sessions/{session_key}/lap-replay)
 * and Fastest-clean telemetry data into a unified time-aligned replay model.
 */

import { normalizeHexColor } from './state.js';

const DEFAULT_DRIVER_COLORS = ['#22D3EE', '#F97316'];

export const REPLAY_SCHEMA_VERSION = 'v2';

async function _fetchJsonWithTimeoutRetry(url, { signal, timeoutMs = 15000, retries = 1 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        window.clearTimeout(timer);
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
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
        const err = new Error(detail);
        if (res.status >= 500 && attempt < retries) {
          lastErr = err;
          continue;
        }
        throw err;
      }
      return await res.json();
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (attempt >= retries) {
        if (err?.name === 'AbortError') {
          throw new Error('Request timed out — please retry');
        }
        throw err;
      }
    } finally {
      window.clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }
  throw lastErr || new Error('Request failed');
}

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
  params.set('v', REPLAY_SCHEMA_VERSION);
  const url = `/api/sessions/${encodeURIComponent(sessionKey)}/lap-replay?${params.toString()}`;
  return _fetchJsonWithTimeoutRetry(url, { signal, timeoutMs: 15000, retries: 1 });
}

/**
 * Fetch lap index metadata for Continuous playback across all laps.
 * @param {number|string} sessionKey
 * @param {number[]} drivers - Two driver numbers
 * @param {AbortSignal} [signal]
 */
export async function fetchLapIndex(sessionKey, drivers, signal) {
  const params = new URLSearchParams({
    drivers: drivers.join(','),
  });
  params.set('v', REPLAY_SCHEMA_VERSION);
  const url = `/api/sessions/${encodeURIComponent(sessionKey)}/lap-index?${params.toString()}`;
  return _fetchJsonWithTimeoutRetry(url, { signal, timeoutMs: 15000, retries: 1 });
}

/**
 * Normalize a driver entry from GET /api/sessions/{session_key}/lap-replay.
 */
function normalizeReplayDriver(raw, index) {
  const rawSamples = Array.isArray(raw?.samples)
    ? raw.samples
        .map((s) => {
          if (s?.t === null || s?.t === undefined || s?.x === null || s?.x === undefined || s?.y === null || s?.y === undefined) {
            return null;
          }
          const t = Number(s.t);
          const x = Number(s.x);
          const y = Number(s.y);
          if (!Number.isFinite(t) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
          return {
            t,
            x,
            y,
            speed: s.speed !== null && s.speed !== undefined && Number.isFinite(Number(s.speed)) ? Number(s.speed) : null,
            throttle: s.throttle !== null && s.throttle !== undefined && Number.isFinite(Number(s.throttle)) ? Number(s.throttle) : null,
            brake: s.brake !== null && s.brake !== undefined && Number.isFinite(Number(s.brake)) ? Number(s.brake) : null,
            gear: s.gear !== null && s.gear !== undefined && Number.isFinite(Number(s.gear)) ? Number(s.gear) : null,
            drs: s.drs !== null && s.drs !== undefined && Number.isFinite(Number(s.drs)) ? Number(s.drs) : null,
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.t - b.t)
    : [];

  // Drop (0, 0) OpenF1 sentinel coordinates when real non-zero track coordinates exist.
  const hasRealCoords = rawSamples.some((s) => Math.hypot(s.x, s.y) > 500);
  const samples = hasRealCoords
    ? rawSamples.filter((s) => !(s.x === 0 && s.y === 0))
    : rawSamples;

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
    gridPos:
      Number.isFinite(Number(raw?.grid_pos)) && Number(raw.grid_pos) >= 1
        ? Math.round(Number(raw.grid_pos))
        : null,
    pitLaneStart: Boolean(raw?.pit_lane_start),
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
    gridSource: apiData?.grid_source || 'unavailable',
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
export function computeRaceClockOffsets(analysis, driverNums, lap, lapTimeline = null) {
  const sessionType = String(analysis?.session_type || analysis?.session_name || lapTimeline?.sessionType || '').toLowerCase();
  if (sessionType && sessionType !== 'race' && !sessionType.includes('sprint')) {
    return { offsets: [0, 0], rawGapSec: 0, supported: false };
  }
  if (!Array.isArray(driverNums) || driverNums.length < 2 || lap <= 1) {
    return { offsets: [0, 0], rawGapSec: 0, supported: lap <= 1 };
  }

  const allLaps = Array.isArray(analysis?.laps) ? analysis.laps : [];
  if (allLaps.length > 0) {
    // 1. Prefer exact lap-start timestamp separation at `lap` when both drivers have valid `date_start`.
    //    This stays accurate even when an interior lap row or duration is missing (e.g. Qatar 11428 BOR/ALB L40).
    const startMs = [NaN, NaN];
    for (let i = 0; i < 2; i += 1) {
      const num = Number(driverNums[i]);
      const lapRow = allLaps.find(
        (l) => Number(l.driver_number) === num && Number(l.lap_number) === Number(lap),
      );
      if (lapRow?.date_start) {
        const parsed = Date.parse(String(lapRow.date_start));
        if (Number.isFinite(parsed)) startMs[i] = parsed;
      }
    }
    if (Number.isFinite(startMs[0]) && Number.isFinite(startMs[1])) {
      const maxMs = Math.max(startMs[0], startMs[1]);
      const leaderIndex = startMs[0] <= startMs[1] ? 0 : 1;
      const trailerIndex = 1 - leaderIndex;
      const rawGapSec = Math.abs(startMs[0] - startMs[1]) / 1000;
      const leaderNum = Number(driverNums[leaderIndex]);
      const trailerMs = startMs[trailerIndex];
      const leaderLapRow = allLaps.find(
        (l) => Number(l.driver_number) === leaderNum && Number(l.lap_number) === Number(lap),
      );
      const leaderDur = Number(leaderLapRow?.lap_duration);
      // Detect lapped deficit: prefer exact next-lap timestamp crossing count, else compare rawGapSec to leader's lap duration.
      let lapsDown = 0;
      const leaderLaterStarts = allLaps
        .filter((l) => Number(l.driver_number) === leaderNum && Number(l.lap_number) > Number(lap) && l.date_start)
        .map((l) => ({ ln: Number(l.lap_number), ms: Date.parse(String(l.date_start)) }))
        .filter((x) => Number.isFinite(x.ms) && x.ms <= trailerMs);
      if (leaderLaterStarts.length > 0) {
        lapsDown = leaderLaterStarts.length;
      } else if (Number.isFinite(leaderDur) && leaderDur > 30 && rawGapSec >= leaderDur) {
        lapsDown = Math.max(1, Math.floor(rawGapSec / leaderDur));
      }
      const isLapped = lapsDown >= 1;
      return {
        offsets: [(maxMs - startMs[0]) / 1000, (maxMs - startMs[1]) / 1000],
        rawGapSec,
        leaderIndex,
        trailerIndex,
        direction: leaderIndex === 0 ? 'driver0_ahead' : 'driver1_ahead',
        reference: 'lap_start_timestamp',
        isLapped,
        lapsDown,
        supported: true,
        source: 'date_start',
      };
    }

    // 2. Fallback to cumulative lap_duration sum ONLY when EVERY lap 1..lap-1 is present and positive.
    const cumTimes = [0, 0];
    let ok = true;
    for (let i = 0; i < 2; i += 1) {
      const num = Number(driverNums[i]);
      const byLap = new Map();
      for (const l of allLaps) {
        if (Number(l.driver_number) === num) {
          const ln = Number(l.lap_number);
          if (Number.isInteger(ln) && ln >= 1 && ln < lap) byLap.set(ln, l);
        }
      }
      if (byLap.size !== lap - 1) {
        ok = false;
        break;
      }
      let sum = 0;
      for (let ln = 1; ln < lap; ln += 1) {
        const row = byLap.get(ln);
        const dur = Number(row?.lap_duration);
        if (!row || !Number.isFinite(dur) || dur <= 0) {
          ok = false;
          break;
        }
        sum += dur;
      }
      if (!ok) break;
      cumTimes[i] = sum;
    }
    if (ok) {
      const maxCum = Math.max(cumTimes[0], cumTimes[1]);
      return {
        offsets: [Math.max(0, maxCum - cumTimes[0]), Math.max(0, maxCum - cumTimes[1])],
        rawGapSec: Math.abs(cumTimes[0] - cumTimes[1]),
        supported: true,
        source: 'cumulative',
      };
    }
  }

  // Fallback to lap-index timeline ONLY when every lap 1..lap-1 is present and valid for both drivers.
  if (lapTimeline?.entries?.length) {
    const cumTimes = [0, 0];
    let seenCount = 0;
    for (const entry of lapTimeline.entries) {
      if (entry.lap >= lap) break;
      seenCount += 1;
      for (let i = 0; i < 2; i += 1) {
        const num = Number(driverNums[i]);
        const drv = entry.drivers?.find((d) => Number(d.number) === num);
        const lt = Number(drv?.lap_time);
        if (!drv || drv.missing || !Number.isFinite(lt) || lt <= 0) {
          return {
            offsets: [0, 0],
            rawGapSec: 0,
            supported: false,
            reason: `missing lap ${entry.lap} timing`,
          };
        }
        cumTimes[i] += lt;
      }
    }
    if (seenCount === lap - 1) {
      const maxCum = Math.max(cumTimes[0], cumTimes[1]);
      return {
        offsets: [Math.max(0, maxCum - cumTimes[0]), Math.max(0, maxCum - cumTimes[1])],
        rawGapSec: Math.abs(cumTimes[0] - cumTimes[1]),
        supported: true,
        source: 'timeline',
      };
    }
  }

  return {
    offsets: [0, 0],
    rawGapSec: 0,
    supported: false,
    reason: 'incomplete lap history',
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

/**
 * Compute a stable unit heading tangent { x, z } in Three.js world axes (x, z = -y)
 * at replay time `tSec`. Rejects sub-meter GPS quantization jitter (< `minRawDist`,
 * default 30 raw units ~3m) by looking ahead along the lap (or backward at lap end).
 */
export function computeSampleHeadingTangent(
  samples,
  tSec,
  maxT = null,
  minRawDist = 30.0,
) {
  if (!Array.isArray(samples) || samples.length < 2) {
    return { x: 0, z: 1 };
  }
  const tEnd = Number.isFinite(Number(maxT)) && Number(maxT) > 0
    ? Number(maxT)
    : samples[samples.length - 1].t;
  const sBase = sampleDriverAtTime(samples, tSec);
  const sPrev = sampleDriverAtTime(samples, Math.max(samples[0].t, tSec - 0.35));
  const sNext = sampleDriverAtTime(samples, Math.min(tEnd, tSec + 0.35));

  if (sPrev && sNext) {
    const dx = sNext.x - sPrev.x;
    const dy = sNext.y - sPrev.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= minRawDist) {
      return { x: dx / dist, z: -dy / dist };
    }
  }

  const baseX = sBase ? sBase.x : samples[0].x;
  const baseY = sBase ? sBase.y : samples[0].y;
  for (let i = 0; i < samples.length; i += 1) {
    const sk = samples[i];
    if (sk.t < tSec) continue;
    const dx = sk.x - baseX;
    const dy = sk.y - baseY;
    const dist = Math.hypot(dx, dy);
    if (dist >= minRawDist) {
      return { x: dx / dist, z: -dy / dist };
    }
  }
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const sk = samples[i];
    if (sk.t > tSec) continue;
    const dx = baseX - sk.x;
    const dy = baseY - sk.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= minRawDist) {
      return { x: dx / dist, z: -dy / dist };
    }
  }
  // Last-resort non-zero displacement if the entire lap moved less than minRawDist.
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const dist = Math.hypot(dx, dy);
  if (dist > 1e-6) {
    return { x: dx / dist, z: -dy / dist };
  }
  return { x: 0, z: 1 };
}

/**
 * Invert cumulative arc-length fraction `distFrac` in [0, 1] back to sample time (seconds).
 * Continuous, monotonic O(log N) lookup using the cached _getCumDistFracs table.
 */
export function timeAtDistProgress(samples, distFrac) {
  if (!Array.isArray(samples) || samples.length === 0) return 0;
  if (samples.length === 1 || distFrac <= 0) return samples[0].t;
  const lastIdx = samples.length - 1;
  if (distFrac >= 1) return samples[lastIdx].t;

  const fracs = _getCumDistFracs(samples);
  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (fracs[mid] <= distFrac) lo = mid;
    else hi = mid;
  }

  const span = fracs[hi] - fracs[lo];
  const f = span > 1e-9 ? Math.max(0, Math.min(1, (distFrac - fracs[lo]) / span)) : 0;
  return samples[lo].t + (samples[hi].t - samples[lo].t) * f;
}

/**
 * Standard FIA Formula 1 standing-start longitudinal grid slot spacing in OpenF1 raw units (~10 units/m => 8m = 80 units).
 * Used ONLY when real /v1/position grid order contradicts corrupted/collapsed /v1/location coordinates at t=0.
 */
const GRID_SLOT_SPACING_RAW = 80.0;
const GRID_COLLAPSED_RAW_DIST = 25.0;
const GRID_WRONG_DIR_RAW_PROJ = 5.0;
const GRID_WRONG_DIR_MAX_DIST = 250.0;
const GRID_BLEND_WINDOW_SEC = 3.5;

/**
 * Determine whether Lap 1 standing-start /v1/location coordinates contradict the true /v1/position starting grid.
 * Returns { applied: false, reason } when data is valid, missing, rolling/SC, pit-lane, or non-race (never fabricates).
 * Returns { applied: true, reason, leaderIndex, trailerIndex, slotDiff, gridGapDistRaw, correctionRaw, blendWindowSec }
 * ONLY when both drivers have valid distinct gridPos AND raw location is collapsed (< 2.5m) or wrong-direction (> 0.5m).
 */
export function resolveStandingGridStartCorrection(
  d1,
  d2,
  { isRace = true, lap = 1, isRollingOrSc = false, isPitLane = false } = {},
) {
  if (!isRace || Number(lap) !== 1) return { applied: false, reason: 'not_standing_lap1' };
  if (isRollingOrSc) return { applied: false, reason: 'rolling_or_sc' };
  if (isPitLane) return { applied: false, reason: 'pit_lane' };

  const g1 = Number(d1?.gridPos);
  const g2 = Number(d2?.gridPos);
  if (!Number.isInteger(g1) || g1 < 1 || !Number.isInteger(g2) || g2 < 1 || g1 === g2) {
    return { applied: false, reason: 'missing_grid_pos' };
  }
  const s1 = d1?.samples;
  const s2 = d2?.samples;
  if (!Array.isArray(s1) || s1.length < 2 || !Array.isArray(s2) || s2.length < 2) {
    return { applied: false, reason: 'missing_samples' };
  }

  const leaderIndex = g1 < g2 ? 0 : 1;
  const trailerIndex = 1 - leaderIndex;
  const leaderSamples = leaderIndex === 0 ? s1 : s2;
  const trailerSamples = trailerIndex === 0 ? s1 : s2;
  const lx0 = Number(leaderSamples[0].x);
  const ly0 = Number(leaderSamples[0].y);
  const tx0 = Number(trailerSamples[0].x);
  const ty0 = Number(trailerSamples[0].y);
  if (![lx0, ly0, tx0, ty0].every(Number.isFinite)) {
    return { applied: false, reason: 'non_finite_coords' };
  }

  // Launch heading tangent from leader's first displacement >= 30 raw units (~3m), else last sample.
  let ux = 0;
  let uy = 1;
  let foundDir = false;
  for (let i = 1; i < leaderSamples.length; i += 1) {
    const dx = Number(leaderSamples[i].x) - lx0;
    const dy = Number(leaderSamples[i].y) - ly0;
    const dist = Math.hypot(dx, dy);
    if (dist >= 30.0) {
      ux = dx / dist;
      uy = dy / dist;
      foundDir = true;
      break;
    }
  }
  if (!foundDir) {
    const last = leaderSamples[leaderSamples.length - 1];
    const dx = Number(last.x) - lx0;
    const dy = Number(last.y) - ly0;
    const dist = Math.hypot(dx, dy);
    if (dist > 1e-6) {
      ux = dx / dist;
      uy = dy / dist;
      foundDir = true;
    }
  }
  if (!foundDir) return { applied: false, reason: 'no_launch_tangent' };

  const dx0 = tx0 - lx0;
  const dy0 = ty0 - ly0;
  const rawDistAtStart = Math.hypot(dx0, dy0);
  // Negative means trailer is behind leader along launch tangent (expected).
  const longProjAtStart = dx0 * ux + dy0 * uy;

  let reason = null;
  if (longProjAtStart > GRID_WRONG_DIR_RAW_PROJ && rawDistAtStart < GRID_WRONG_DIR_MAX_DIST) {
    reason = 'wrong-direction';
  } else if (rawDistAtStart < GRID_COLLAPSED_RAW_DIST) {
    reason = 'same-position';
  }
  if (!reason) {
    return {
      applied: false,
      reason: 'location_consistent',
      rawDistAtStart,
      longProjAtStart,
    };
  }

  const slotDiff = Math.abs(g1 - g2);
  const gridGapDistRaw = slotDiff * GRID_SLOT_SPACING_RAW;
  const targetTx = lx0 - ux * gridGapDistRaw;
  const targetTy = ly0 - uy * gridGapDistRaw;

  return {
    applied: true,
    reason,
    leaderIndex,
    trailerIndex,
    slotDiff,
    gridGapDistRaw,
    rawDistAtStart,
    longProjAtStart,
    correctionRaw: { x: targetTx - tx0, y: targetTy - ty0 },
    blendWindowSec: GRID_BLEND_WINDOW_SEC,
  };
}

/**
 * Smooth blend weight in [0, 1] for fading a standing-grid correction back into real /v1/location samples.
 */
export function gridCorrectionBlendWeight(elapsedSec, blendWindowSec = GRID_BLEND_WINDOW_SEC) {
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 1;
  if (!Number.isFinite(blendWindowSec) || blendWindowSec <= 0 || elapsedSec >= blendWindowSec) return 0;
  const u = Math.max(0, Math.min(1, elapsedSec / blendWindowSec));
  return 1 - u * u * (3 - 2 * u);
}

/**
 * Format GAP readout honestly. Never emit bare "+116.857s" when a car is lapped.
 */
export function formatSimGapLabel({ gapVal, isLapped = false, lapsDown = 0, leaderCode = '', lap = null } = {}) {
  if (isLapped && Number(lapsDown) >= 1) {
    const n = Math.round(Number(lapsDown));
    const unit = n === 1 ? '1 lap' : `${n} laps`;
    const refPart = leaderCode ? ` vs ${leaderCode}` : '';
    const lapPart = Number.isFinite(Number(lap)) && Number(lap) >= 1 ? ` L${Math.round(Number(lap))}` : '';
    return `+${n}L (${unit} down${refPart}${lapPart})`;
  }
  if (!Number.isFinite(gapVal)) return '—';
  return `+${gapVal.toFixed(3)}s`;
}

/**
 * Compute continuous, distance-derived time gap (in seconds) between two drivers.
 * Works identically for Lap 1, Lap N, Race Clock, Ghost Start, and Fastest Clean.
 * Returns null if either driver has no valid telemetry sample.
 */
export function computeDistanceGapSec(d1, d2, s1, s2, offsets, elapsed) {
  if (!s1 || !s2 || !d1?.samples?.length || !d2?.samples?.length) return null;
  const p1 = Number.isFinite(s1.distProgress) ? s1.distProgress : (s1.progress ?? 0);
  const p2 = Number.isFinite(s2.distProgress) ? s2.distProgress : (s2.progress ?? 0);
  const off1 = Array.isArray(offsets) && Number.isFinite(offsets[0]) ? offsets[0] : 0;
  const off2 = Array.isArray(offsets) && Number.isFinite(offsets[1]) ? offsets[1] : 0;

  if (p1 >= p2) {
    const t1AtP2 = timeAtDistProgress(d1.samples, p2);
    return Math.max(0, off1 + elapsed - t1AtP2);
  }
  const t2AtP1 = timeAtDistProgress(d2.samples, p1);
  return Math.max(0, off2 + elapsed - t2AtP1);
}

/**
 * Build cumulative timeline entries from GET /api/sessions/{key}/lap-index.
 * Returns { totalLaps, sessionType, totalDuration, entries: [{ lap, duration, cumStart, cumEnd, flags, drivers }] }.
 */
export function buildLapIndexTimeline(apiIndex) {
  const rawLaps = Array.isArray(apiIndex?.laps) ? [...apiIndex.laps] : [];
  rawLaps.sort((a, b) => Number(a.lap) - Number(b.lap));
  let cum = 0;
  const entries = rawLaps.map((item) => {
    const lap = Number(item.lap) || 1;
    const rawDur = Number(item.duration_s);
    const duration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
    const cumStart = cum;
    cum += duration;
    return {
      lap,
      duration,
      cumStart,
      cumEnd: cum,
      flags: {
        pit: Boolean(item?.flags?.pit),
        safety_car: Boolean(item?.flags?.safety_car),
        vsc: Boolean(item?.flags?.vsc),
        deleted: Boolean(item?.flags?.deleted),
        missing_telemetry: Boolean(item?.flags?.missing_telemetry),
      },
      drivers: Array.isArray(item?.drivers) ? item.drivers : [],
    };
  });

  return {
    totalLaps: Number(apiIndex?.total_laps) || entries.length || 1,
    sessionType: apiIndex?.session_type || 'Race',
    totalDuration: Math.max(1, cum),
    entries,
  };
}
