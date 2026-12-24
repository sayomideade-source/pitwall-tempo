/**
 * PitWall Tempo — High-DPI 25-Segment Track Dominance Canvas & Live Car Marker Renderer
 */

import { normalizeHexColor, store } from './state.js';
import { escapeHtml } from './strategyView.js';

function interpolateAtPct(arr, pct) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  if (arr.length === 1) return Number(arr[0]);
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const pos = (clamped / 100) * (arr.length - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  const frac = pos - i0;
  const v0 = Number(arr[i0]);
  const v1 = Number(arr[i1]);
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return null;
  return v0 + (v1 - v0) * frac;
}

const OFFICIAL_CIRCUIT_TURNS = {
  sakhir: [12.5, 16.5, 21.0, 30.5, 35.5, 38.5, 42.0, 48.5, 55.5, 59.5, 73.5, 79.5, 84.5, 92.5, 95.5],
  bahrain: [12.5, 16.5, 21.0, 30.5, 35.5, 38.5, 42.0, 48.5, 55.5, 59.5, 73.5, 79.5, 84.5, 92.5, 95.5],
  jeddah: [7.5, 9.5, 13.0, 16.5, 19.5, 22.5, 26.0, 29.0, 32.0, 35.5, 38.5, 43.0, 48.5, 53.0, 56.0, 60.0, 63.5, 67.5, 70.5, 74.0, 77.5, 81.0, 84.5, 88.0, 91.5, 94.5, 97.5],
  melbourne: [9.0, 12.0, 19.5, 23.0, 27.0, 36.5, 41.5, 46.5, 58.5, 62.0, 73.0, 78.0, 88.0, 94.0],
  suzuka: [6.0, 10.0, 14.5, 17.5, 20.5, 23.5, 28.0, 35.5, 40.5, 46.0, 50.0, 55.0, 63.5, 67.5, 76.5, 85.0, 88.0, 92.0],
  shanghai: [9.5, 13.0, 16.5, 20.0, 24.5, 30.0, 38.0, 42.5, 46.5, 50.5, 56.5, 61.0, 65.5, 84.0, 89.0, 94.5],
  miami: [8.5, 12.5, 16.0, 23.0, 26.5, 30.5, 35.5, 40.5, 47.0, 51.0, 55.5, 59.5, 63.0, 66.5, 70.0, 74.0, 89.0, 93.5, 96.5],
  imola: [11.0, 15.0, 18.0, 21.5, 28.5, 32.5, 39.5, 44.0, 51.0, 56.5, 62.5, 66.5, 71.0, 78.0, 82.0, 87.0, 91.5, 95.0],
  monaco: [7.5, 14.0, 19.5, 23.5, 29.0, 33.5, 37.5, 42.5, 47.5, 58.0, 62.0, 69.5, 75.5, 79.0, 84.5, 88.0, 91.5, 95.0, 97.5],
  montreal: [7.0, 10.5, 16.5, 20.0, 25.0, 31.5, 35.0, 46.5, 50.0, 63.5, 69.0, 74.5, 89.5, 93.5],
  catalunya: [11.5, 15.0, 21.5, 30.5, 38.0, 43.0, 48.0, 52.0, 58.5, 71.5, 76.0, 81.5, 87.5, 93.0],
  spielberg: [12.0, 22.0, 30.0, 46.5, 53.5, 62.5, 68.5, 76.5, 85.0, 92.0],
  silverstone: [8.0, 12.0, 17.5, 21.0, 25.5, 32.0, 37.5, 43.5, 49.0, 55.5, 59.0, 62.5, 66.0, 70.5, 79.5, 87.0, 91.0, 94.5],
  hungaroring: [11.0, 18.0, 22.5, 31.0, 37.0, 44.5, 48.0, 54.0, 59.5, 65.0, 71.5, 79.0, 85.5, 93.0],
  spa: [7.0, 13.5, 16.0, 19.0, 34.0, 37.0, 41.0, 46.0, 50.5, 56.5, 61.0, 66.0, 70.5, 75.5, 80.5, 87.5, 92.0, 95.5, 97.5],
  zandvoort: [9.5, 16.0, 21.5, 27.0, 31.5, 37.5, 45.0, 52.5, 58.5, 65.0, 71.5, 76.5, 84.5, 92.0],
  monza: [15.5, 18.5, 27.5, 36.0, 40.5, 49.0, 53.5, 68.5, 73.0, 78.0, 89.5],
  baku: [8.5, 14.5, 22.0, 28.0, 33.0, 36.5, 42.5, 47.0, 50.0, 53.5, 57.0, 60.5, 64.5, 69.0, 74.0, 79.5, 84.5, 89.0, 93.5, 96.5],
  singapore: [8.0, 11.5, 14.5, 20.5, 24.5, 31.5, 37.5, 41.5, 46.5, 52.0, 56.0, 60.0, 66.0, 73.0, 78.5, 83.0, 87.5, 91.5, 95.0],
  austin: [8.0, 13.5, 17.5, 20.5, 23.5, 27.0, 30.5, 34.5, 38.0, 42.0, 47.5, 63.0, 67.0, 70.0, 73.5, 77.5, 81.5, 85.0, 90.5, 95.5],
  mexico: [14.5, 17.5, 20.5, 31.0, 34.5, 38.5, 44.0, 48.0, 53.0, 58.0, 63.5, 73.0, 77.5, 81.5, 86.0, 90.0, 94.0],
  interlagos: [9.0, 13.0, 17.5, 31.0, 36.5, 44.5, 49.0, 55.5, 60.0, 66.0, 73.0, 79.5, 85.5, 91.5, 95.5],
  las_vegas: [7.5, 11.5, 15.5, 20.5, 29.0, 34.0, 38.5, 42.0, 46.5, 53.0, 58.5, 64.0, 70.0, 83.5, 87.0, 91.0, 95.5],
  lusail: [11.5, 17.5, 22.0, 29.0, 34.5, 41.0, 47.0, 52.5, 58.0, 64.0, 69.5, 75.5, 81.0, 86.5, 91.5, 95.5],
  yas_marina: [8.5, 14.0, 18.0, 22.5, 28.0, 42.0, 46.0, 55.5, 62.5, 67.5, 72.0, 77.5, 83.5, 88.0, 92.5, 96.0],
};

const OFFICIAL_DRS_ZONES = {
  sakhir: [[3.0, 11.5], [22.5, 29.5], [61.5, 72.5]],
  bahrain: [[3.0, 11.5], [22.5, 29.5], [61.5, 72.5]],
  jeddah: [[45.0, 52.0], [79.0, 86.5], [93.0, 99.0]],
  melbourne: [[1.5, 8.0], [13.5, 18.5], [47.5, 57.5], [94.5, 99.0]],
  suzuka: [[93.5, 99.0]],
  shanghai: [[67.5, 82.5], [95.0, 99.5]],
  miami: [[36.5, 45.5], [75.5, 88.0], [97.0, 99.5]],
  imola: [[95.5, 99.5]],
  monaco: [[96.0, 99.5]],
  montreal: [[51.5, 62.5], [76.5, 88.5]],
  catalunya: [[94.0, 99.5]],
  spielberg: [[3.0, 11.0], [14.0, 21.0], [23.5, 29.0]],
  silverstone: [[26.5, 31.0], [71.5, 78.5]],
  hungaroring: [[94.0, 99.5]],
  spa: [[20.5, 33.0], [94.0, 99.5]],
  zandvoort: [[66.0, 70.5], [93.0, 99.5]],
  monza: [[28.5, 35.0], [54.5, 67.5], [90.5, 99.5]],
  baku: [[16.0, 21.0], [95.0, 99.5]],
  singapore: [[25.5, 30.5], [61.0, 65.0], [95.5, 99.5]],
  austin: [[49.0, 62.0], [96.0, 99.5]],
  mexico: [[4.0, 13.5], [22.0, 30.0], [95.0, 99.5]],
  interlagos: [[2.0, 8.0], [19.0, 30.0]],
  las_vegas: [[22.0, 28.0], [71.5, 82.5]],
  lusail: [[96.0, 99.5]],
  yas_marina: [[29.5, 41.0], [47.5, 54.5]],
};

function getOfficialDrsZones(circuitHint = '', nPoints = 250) {
  const txt = String(circuitHint || '').toLowerCase();
  for (const [key, ranges] of Object.entries(OFFICIAL_DRS_ZONES)) {
    if (txt.includes(key.replace('_', ' ')) || txt.includes(key)) {
      return ranges.map(([p0, p1]) => ({
        start: Math.max(0, Math.round((p0 / 100) * (nPoints - 1))),
        end: Math.min(nPoints - 1, Math.round((p1 / 100) * (nPoints - 1))),
        official: true,
      }));
    }
  }
  return [];
}

function getOfficialTurnPercentages(circuitHint = '') {
  const txt = String(circuitHint || '').toLowerCase();
  for (const [key, pcts] of Object.entries(OFFICIAL_CIRCUIT_TURNS)) {
    if (txt.includes(key.replace('_', ' ')) || txt.includes(key)) {
      return pcts;
    }
  }
  return null;
}

export function detectCircuitTurns(xs = [], ys = [], circuitHint = '') {
  const n = Math.min(xs.length, ys.length);
  if (n < 20) return [];
  const official = getOfficialTurnPercentages(circuitHint);
  if (official) {
    return official.map((pct, idx) => ({
      num: idx + 1,
      x: interpolateAtPct(xs, pct),
      y: interpolateAtPct(ys, pct),
    })).filter((t) => Number.isFinite(t.x) && Number.isFinite(t.y));
  }
  // Fallback curvature detector for circuits not in the official map
  const sx = new Array(n);
  const sy = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = (i - 1 + n) % n;
    const q = (i + 1) % n;
    sx[i] = (Number(xs[p]) + Number(xs[i]) + Number(xs[q])) / 3;
    sy[i] = (Number(ys[p]) + Number(ys[i]) + Number(ys[q])) / 3;
  }
  const curv = new Array(n).fill(0);
  const step = 3;
  for (let i = step; i < n - step; i += 1) {
    const v1x = sx[i] - sx[i - step];
    const v1y = sy[i] - sy[i - step];
    const v2x = sx[i + step] - sx[i];
    const v2y = sy[i + step] - sy[i];
    const m1 = Math.hypot(v1x, v1y);
    const m2 = Math.hypot(v2x, v2y);
    if (m1 < 1e-3 || m2 < 1e-3) continue;
    const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
    curv[i] = Math.acos(dot);
  }
  const peaks = [];
  const minGap = Math.max(4, Math.floor(n / 46));
  for (let i = step + 1; i < n - step - 1; i += 1) {
    if (curv[i] > 0.14 && curv[i] >= curv[i - 1] && curv[i] >= curv[i + 1]) {
      if (peaks.length && i - peaks[peaks.length - 1].idx < minGap) {
        if (curv[i] > peaks[peaks.length - 1].val) {
          peaks[peaks.length - 1] = { idx: i, val: curv[i] };
        }
      } else {
        peaks.push({ idx: i, val: curv[i] });
      }
    }
  }
  return peaks.map((p, idx) => ({ num: idx + 1, x: Number(xs[p.idx]), y: Number(ys[p.idx]) }));
}

function detectDrsZones(drs = [], xs = [], ys = []) {
  const n = Math.min(drs.length, xs.length, ys.length);
  const zones = [];
  let start = -1;
  for (let i = 0; i < n; i += 1) {
    const on = Number(drs[i]) >= 1;
    if (on && start < 0) start = i;
    else if (!on && start >= 0) {
      if (i - start >= 4) zones.push({ start, end: i - 1 });
      start = -1;
    }
  }
  if (start >= 0 && n - start >= 4) zones.push({ start, end: n - 1 });
  return zones;
}

export class TrackDominanceMap {
  constructor({ canvasEl, legendEl, statusBadgeEl }) {
    this.canvas = canvasEl;
    this.legendEl = legendEl;
    this.statusBadgeEl = statusBadgeEl;

    this.telemetry = null;
    this.lapColors = {};
    this.distancePct = 0;
    this.theme = 'dark';
  }

  setData({ telemetry, lapColors = {}, theme = 'dark' }) {
    this.telemetry = telemetry;
    this.lapColors = lapColors;
    this.theme = theme;
    this.renderLegend();
    this.draw();
  }

  setDistancePct(pct) {
    this.distancePct = Math.max(0, Math.min(100, Number(pct) || 0));
    this.draw();
  }

  setTheme(theme) {
    this.theme = theme;
    this.draw();
  }

  resize() {
    this.draw();
  }

  _prepareCanvas() {
    if (!this.canvas) return null;
    const rect = this.canvas.parentElement?.getBoundingClientRect() || {
      width: 350,
      height: 350,
    };
    const width = Math.max(200, Math.floor(rect.width));
    const height = Math.max(200, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    if (
      this.canvas.width !== Math.round(width * dpr) ||
      this.canvas.height !== Math.round(height * dpr)
    ) {
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
    }

    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width, height };
  }

  renderLegend() {
    if (!this.legendEl) return;
    const laps = this.telemetry?.laps || [];
    const segments = this.telemetry?.track_map?.segments || [];

    if (laps.length === 0) {
      const hasDrivers = store.state.selectedDrivers.length > 0;
      this.legendEl.innerHTML = hasDrivers
        ? '<div class="muted-text" style="font-size:11px;">Select laps to compute 25-minisector dominance.</div>'
        : '<div class="muted-text" style="font-size:11px;">Select drivers in the left panel to compute 25-minisector dominance.</div>';
      if (this.statusBadgeEl) {
        this.statusBadgeEl.textContent = hasDrivers ? 'Awaiting Laps' : 'Awaiting Drivers';
      }
      return;
    }

    const hasCoords = Boolean(this.telemetry?.track_map?.has_coordinates && segments.length > 0);
    if (this.statusBadgeEl) {
      this.statusBadgeEl.textContent = hasCoords
        ? `${segments.length} Mini-Sectors`
        : 'Telemetry Active';
    }

    // Count mini-sector wins per lap_id
    const winCounts = new Map(laps.map((l) => [l.lap_id, 0]));
    for (const seg of segments) {
      if (winCounts.has(seg.winner_id)) {
        winCounts.set(seg.winner_id, winCounts.get(seg.winner_id) + 1);
      }
    }

    // If segments weren't emitted (e.g. missing GPS), compute fallback mini-sector winners from elapsed_s
    let effectiveWinnerIds = segments.map((s) => s.winner_id);
    if (effectiveWinnerIds.length === 0 && laps[0]?.elapsed_s?.length >= 25) {
      const nGrid = laps[0].elapsed_s.length;
      const nSeg = 25;
      effectiveWinnerIds = [];
      for (let s = 0; s < nSeg; s += 1) {
        const i0 = Math.floor((s * (nGrid - 1)) / nSeg);
        const i1 = Math.floor(((s + 1) * (nGrid - 1)) / nSeg);
        let bestId = laps[0].lap_id;
        let bestDt = Infinity;
        for (const lap of laps) {
          const dt = Number(lap.elapsed_s?.[i1]) - Number(lap.elapsed_s?.[i0]);
          if (Number.isFinite(dt) && dt < bestDt) {
            bestDt = dt;
            bestId = lap.lap_id;
          }
        }
        effectiveWinnerIds.push(bestId);
        winCounts.set(bestId, (winCounts.get(bestId) || 0) + 1);
      }
    }

    const totalSegs = Math.max(1, effectiveWinnerIds.length);
    const barCellsHtml = effectiveWinnerIds
      .map((winId, idx) => {
        const lapObj = laps.find((l) => l.lap_id === winId);
        const col =
          this.lapColors[winId] || normalizeHexColor(lapObj?.team_colour, '#38bdf8');
        const label = lapObj ? `${lapObj.driver_code} L${lapObj.lap_number}` : winId;
        return `<div class="dominance-seg-cell" style="background:${col};" title="Mini-Sector ${
          idx + 1
        }: ${escapeHtml(label)}"></div>`;
      })
      .join('');

    const summaryRowsHtml = laps
      .map((lap) => {
        const wins = winCounts.get(lap.lap_id) || 0;
        const pct = Math.round((wins / totalSegs) * 100);
        const col =
          this.lapColors[lap.lap_id] || normalizeHexColor(lap.team_colour, '#38bdf8');
        return (
          `<div class="dominance-summary-row">` +
          `<span style="display:inline-flex;align-items:center;gap:6px;">` +
          `<span class="live-dot" style="background:${col};"></span>` +
          `<strong>${escapeHtml(lap.driver_code)}</strong> L${lap.lap_number}` +
          `</span>` +
          `<span><strong>${wins}/${totalSegs}</strong> sectors (${pct}%)</span>` +
          `</div>`
        );
      })
      .join('');

    this.legendEl.innerHTML =
      (barCellsHtml
        ? `<div class="dominance-bar" style="grid-template-columns:repeat(${effectiveWinnerIds.length}, 1fr);">${barCellsHtml}</div>`
        : '') + `<div class="dominance-summary-list">${summaryRowsHtml}</div>`;
  }

  draw() {
    const prep = this._prepareCanvas();
    if (!prep) return;
    const { ctx, width, height } = prep;

    const isLight = this.theme === 'light';
    const bg = isLight ? '#f8fafc' : '#0b0e14';
    const asphaltStroke = isLight ? '#cbd5e1' : '#1e293b';
    const mutedText = isLight ? '#64748b' : '#64748b';
    const labelBg = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(15, 23, 42, 0.9)';
    const labelText = isLight ? '#0f172a' : '#f8fafc';

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const laps = this.telemetry?.laps || [];
    const trackMap = this.telemetry?.track_map;
    const segments = trackMap?.segments || [];

    if (laps.length === 0) {
      const msg = store.state.selectedDrivers.length > 0
        ? 'Click "Compare Fastest Laps" to render circuit dominance'
        : 'Select drivers in the left panel to render circuit dominance';
      this._drawPlaceholder(ctx, width, height, mutedText, msg);
      return;
    }

    if (!trackMap?.has_coordinates || segments.length === 0) {
      this._drawPlaceholder(
        ctx,
        width,
        height,
        mutedText,
        'X/Y GPS coordinates unavailable for this lap — distance traces active'
      );
      return;
    }

    // Compute bounding box across all segment coordinates
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const seg of segments) {
      const xs = seg.x || [];
      const ys = seg.y || [];
      const n = Math.min(xs.length, ys.length);
      for (let i = 0; i < n; i += 1) {
        const x = Number(xs[i]);
        const y = Number(ys[i]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      this._drawPlaceholder(ctx, width, height, mutedText, 'No valid circuit coordinates');
      return;
    }

    const pad = 18;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const offsetX = (width - spanX * scale) / 2;
    const offsetY = (height - spanY * scale) / 2;

    const toScreen = (x, y) => [
      offsetX + (Number(x) - minX) * scale,
      offsetY + (maxY - Number(y)) * scale,
    ];

    // 0. Subtle corner watermark (clear of track & labels)
    ctx.save();
    ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(241, 245, 249, 0.16)';
    ctx.font = '700 10px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('PITWALL TEMPO', width - 12, height - 10);
    ctx.restore();

    // 1. Crisp outer circuit border (white in dark mode, slate in light mode)
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isLight ? '#1e293b' : '#f1f5f9';
    ctx.lineWidth = 11.5;
    ctx.beginPath();
    let startedBase = false;
    for (const seg of segments) {
      const xs = seg.x || [];
      const ys = seg.y || [];
      const n = Math.min(xs.length, ys.length);
      for (let i = 0; i < n; i += 1) {
        const [sx, sy] = toScreen(xs[i], ys[i]);
        if (!startedBase) {
          ctx.moveTo(sx, sy);
          startedBase = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      }
    }
    ctx.stroke();
    ctx.restore();

    // 2. Colored 25 mini-sector dominance polylines
    for (const seg of segments) {
      const xs = seg.x || [];
      const ys = seg.y || [];
      const n = Math.min(xs.length, ys.length);
      if (n < 2) continue;

      const winLap = laps.find((l) => l.lap_id === seg.winner_id);
      const segColor =
        this.lapColors[seg.winner_id] || normalizeHexColor(winLap?.team_colour, '#38bdf8');

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = segColor;
      ctx.lineWidth = 7.2;
      ctx.beginPath();
      for (let i = 0; i < n; i += 1) {
        const [sx, sy] = toScreen(xs[i], ys[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 2b. DRS Zone indicators (live active DRS if any compared lap opened DRS, else official FIA DRS zones)
    const refLap = laps.find((l) => l.lap_id === this.telemetry?.reference_lap_id) || laps[0];
    const circuitHint = document.getElementById('active-session-banner')?.textContent || '';
    if (Array.isArray(refLap?.x) && Array.isArray(refLap?.y)) {
      const anyDrs = refLap.x.map((_, i) => (laps.some((l) => Number(l.drs?.[i]) >= 1) ? 1 : 0));
      const liveZones = detectDrsZones(anyDrs, refLap.x, refLap.y);
      const drsZones = liveZones.length ? liveZones : getOfficialDrsZones(circuitHint, refLap.x.length);
      for (const z of drsZones) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = z.official ? 'rgba(16, 185, 129, 0.75)' : '#10b981';
        ctx.lineWidth = 2.6;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        for (let i = z.start; i <= z.end; i += 1) {
          const [sx, sy] = toScreen(refLap.x[i], refLap.y[i]);
          if (i === z.start) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        const mid = Math.floor((z.start + z.end) / 2);
        const [mx, my] = toScreen(refLap.x[mid], refLap.y[mid]);
        ctx.font = '800 8.5px monospace';
        const dw = ctx.measureText('DRS').width + 6;
        ctx.fillStyle = z.official ? 'rgba(16, 185, 129, 0.78)' : 'rgba(16, 185, 129, 0.95)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(mx - dw / 2, my - 15, dw, 12, 3);
        else ctx.rect(mx - dw / 2, my - 15, dw, 12);
        ctx.fill();
        ctx.fillStyle = '#052e16';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('DRS', mx, my - 9);
        ctx.restore();
      }
    }

    // 2c. Official FIA Turn Number Labels (1, 2, 3, ...)
    if (Array.isArray(refLap?.x) && Array.isArray(refLap?.y)) {
      const turns = detectCircuitTurns(refLap.x, refLap.y, circuitHint);
      ctx.save();
      ctx.font = '800 9px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const t of turns) {
        const [tx, ty] = toScreen(t.x, t.y);
        const r = 7.5;
        ctx.beginPath();
        ctx.arc(tx, ty, r, 0, Math.PI * 2);
        ctx.fillStyle = isLight ? '#0f172a' : '#0b0e14';
        ctx.fill();
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(t.num), tx, ty + 0.5);
      }
      ctx.restore();
    }

    // 3. Start / Finish Line Marker at segment 0 start
    const firstSeg = segments[0];
    if (firstSeg?.x?.length && firstSeg?.y?.length) {
      const [sfx, sfy] = toScreen(firstSeg.x[0], firstSeg.y[0]);
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sfx, sfy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = '700 9.5px monospace';
      ctx.fillStyle = mutedText;
      const sfOnLeft = sfx <= offsetX + (spanX * scale) / 2;
      ctx.fillText('S/F', sfOnLeft ? sfx - 24 : sfx + 8, sfy - 6);
      ctx.restore();
    }

    // 4. Animated Live Car Markers at current distancePct
    laps.forEach((lap, idx) => {
      if (!Array.isArray(lap.x) || !Array.isArray(lap.y)) return;
      const wx = interpolateAtPct(lap.x, this.distancePct);
      const wy = interpolateAtPct(lap.y, this.distancePct);
      if (wx === null || wy === null) return;

      const [cx, cy] = toScreen(wx, wy);
      const col = this.lapColors[lap.lap_id] || normalizeHexColor(lap.team_colour, '#38bdf8');

      ctx.save();
      // Outer glow halo
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fillStyle = `${col}33`;
      ctx.fill();

      // Car dot
      ctx.beginPath();
      ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Place driver label tag outward from circuit center so it never covers the track line
      const tagText = `${lap.driver_code}`;
      ctx.font = '700 10px monospace';
      const tw = ctx.measureText(tagText).width;
      const centerX = offsetX + (spanX * scale) / 2;
      const onLeftSide = cx <= centerX;
      const offsetAngle = idx % 2 === 0 ? -1 : 1;
      const lx = onLeftSide
        ? Math.max(6, cx - tw - 14)
        : Math.min(width - tw - 10, cx + 12);
      const ly = Math.max(14, Math.min(height - 8, cy + offsetAngle * 11));

      ctx.fillStyle = labelBg;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(lx - 4, ly - 10, tw + 8, 14, 3);
      } else {
        ctx.rect(lx - 4, ly - 10, tw + 8, 14);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = labelText;
      ctx.fillText(tagText, lx, ly);
      ctx.restore();
    });
  }

  _drawPlaceholder(ctx, width, height, color, message) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = '600 11.5px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxWidth = width - 40;
    ctx.fillText(message, width / 2, height / 2, maxWidth);
    ctx.restore();
  }
}
