/**
 * PitWall Tempo — Sim View Controller (Phase 1)
 * Animated two-car circuit simulation using loaded session telemetry & 25-minisector geometry.
 */
import { store } from './state.js';
import { detectCircuitTurns } from './trackMap.js';

const DEFAULT_CAR1 = { code: 'ALO', lapTime: 96.331, color: '#22d3ee' };
const DEFAULT_CAR2 = { code: 'SAI', lapTime: 97.130, color: '#da291c' };

function formatLapTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}

export class SimViewController {
  constructor() {
    this.canvas = document.getElementById('sim-track-canvas');
    this.subtitleEl = document.getElementById('sim-subtitle');
    this.playBtn = document.getElementById('sim-play-btn');
    this.resetBtn = document.getElementById('sim-reset-btn');
    this.speedBtns = Array.from(document.querySelectorAll('.sim-speed-btn'));

    this.lapReadout = document.getElementById('sim-lap-readout');
    this.gapReadout = document.getElementById('sim-gap-readout');
    this.car1Dot = document.getElementById('sim-car1-dot');
    this.car1Name = document.getElementById('sim-car1-name');
    this.car1Sector = document.getElementById('sim-car1-sector');
    this.car2Dot = document.getElementById('sim-car2-dot');
    this.car2Name = document.getElementById('sim-car2-name');
    this.car2Sector = document.getElementById('sim-car2-sector');

    this.playing = false;
    this.speed = 4;
    this.elapsedSec = 0;
    this._rafId = null;
    this._lastTs = null;
    this._tintedSegments = new Set();

    this._bindEvents();
    this.syncFromStore();
    this.draw();
  }

  _bindEvents() {
    this.playBtn?.addEventListener('click', () => {
      if (this.playing) this.pause();
      else this.play();
    });

    this.resetBtn?.addEventListener('click', () => {
      this.reset();
    });

    for (const btn of this.speedBtns) {
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.simSpeed);
        if (![1, 4, 16].includes(s)) return;
        this.speed = s;
        for (const b of this.speedBtns) b.classList.toggle('active', b === btn);
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.playing) this.pause();
    });

    window.addEventListener('resize', () => {
      if (store.state.viewMode === 'sim') this.draw();
    });
  }

  _getCars() {
    const laps = store.state.telemetry?.laps || [];
    if (laps.length >= 2) {
      const l1 = laps[0];
      const l2 = laps[1];
      const t1 = Number(l1.lap_duration);
      const t2 = Number(l2.lap_duration);
      return [
        {
          code: l1.driver_code || DEFAULT_CAR1.code,
          lapTime: Number.isFinite(t1) && t1 > 0 ? t1 : DEFAULT_CAR1.lapTime,
          color: l1.team_colour ? `#${String(l1.team_colour).replace('#', '')}` : DEFAULT_CAR1.color,
          lapId: l1.lap_id,
        },
        {
          code: l2.driver_code || DEFAULT_CAR2.code,
          lapTime: Number.isFinite(t2) && t2 > 0 ? t2 : DEFAULT_CAR2.lapTime,
          color: l2.team_colour ? `#${String(l2.team_colour).replace('#', '')}` : DEFAULT_CAR2.color,
          lapId: l2.lap_id,
        },
      ];
    }
    return [{ ...DEFAULT_CAR1 }, { ...DEFAULT_CAR2 }];
  }

  syncFromStore() {
    const [c1, c2] = this._getCars();
    if (this.subtitleEl) {
      const banner = document.getElementById('active-session-banner')?.textContent || '2023 Bahrain GP';
      this.subtitleEl.textContent = `${banner} — ${c1.code} (${formatLapTime(c1.lapTime)}) vs ${c2.code} (${formatLapTime(c2.lapTime)})`;
    }
    if (this.car1Dot) this.car1Dot.style.background = c1.color;
    if (this.car1Name) this.car1Name.textContent = c1.code;
    if (this.car2Dot) this.car2Dot.style.background = c2.color;
    if (this.car2Name) this.car2Name.textContent = c2.code;
    this._updateReadouts(c1, c2);
  }

  play() {
    if (this.playing) return;
    this.playing = true;
    if (this.playBtn) this.playBtn.textContent = 'Pause';
    this._lastTs = null;
    const tick = (ts) => {
      if (!this.playing || document.hidden || store.state.viewMode !== 'sim') {
        this.pause();
        return;
      }
      if (this._lastTs !== null) {
        const dt = Math.min(0.1, (ts - this._lastTs) / 1000);
        this.elapsedSec += dt * this.speed;
      }
      this._lastTs = ts;
      this.draw();
      this._rafId = window.requestAnimationFrame(tick);
    };
    this._rafId = window.requestAnimationFrame(tick);
  }

  pause() {
    this.playing = false;
    if (this.playBtn) this.playBtn.textContent = 'Play';
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._lastTs = null;
  }

  reset() {
    this.pause();
    this.elapsedSec = 0;
    this._tintedSegments.clear();
    this.draw();
  }

  onViewActivated() {
    this.syncFromStore();
    this.draw();
  }

  _updateReadouts(c1, c2) {
    const leaderTime = Math.min(c1.lapTime, c2.lapTime);
    const slowerTime = Math.max(c1.lapTime, c2.lapTime);
    const leaderLap = Math.floor(this.elapsedSec / leaderTime) + 1;
    const pct1 = (this.elapsedSec % c1.lapTime) / c1.lapTime;
    const pct2 = (this.elapsedSec % c2.lapTime) / c2.lapTime;
    const sec1 = pct1 < 0.3333 ? 1 : pct1 < 0.6667 ? 2 : 3;
    const sec2 = pct2 < 0.3333 ? 1 : pct2 < 0.6667 ? 2 : 3;
    const gapSec = Math.abs(this.elapsedSec / c1.lapTime - this.elapsedSec / c2.lapTime) * slowerTime;

    if (this.lapReadout) this.lapReadout.textContent = `Lap ${leaderLap}`;
    if (this.gapReadout) this.gapReadout.textContent = `+${gapSec.toFixed(3)}s`;
    if (this.car1Sector) this.car1Sector.textContent = `Sector ${sec1}`;
    if (this.car2Sector) this.car2Sector.textContent = `Sector ${sec2}`;
  }

  _samplePoint(xs, ys, pct) {
    const n = Math.min(xs.length, ys.length);
    if (n === 0) return null;
    const idx = Math.min(n - 1, Math.max(0, Math.floor(pct * (n - 1))));
    return [Number(xs[idx]), Number(ys[idx])];
  }

  draw() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(100, Math.floor(rect.width));
    const height = Math.max(100, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== width * dpr || this.canvas.height !== height * dpr) {
      this.canvas.width = width * dpr;
      this.canvas.height = height * dpr;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#181818';
    ctx.fillRect(0, 0, width, height);

    const [c1, c2] = this._getCars();
    this._updateReadouts(c1, c2);

    const trackMap = store.state.telemetry?.track_map;
    const segments = trackMap?.segments || [];
    const laps = store.state.telemetry?.laps || [];

    if (!trackMap?.has_coordinates || segments.length === 0) {
      ctx.fillStyle = '#9ca3af';
      ctx.font = '600 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Loading circuit geometry…', width / 2, height / 2);
      return;
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const seg of segments) {
      const xs = seg.x || [], ys = seg.y || [];
      for (let i = 0; i < Math.min(xs.length, ys.length); i += 1) {
        const x = Number(xs[i]), y = Number(ys[i]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) return;

    const pad = 26;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const offsetX = (width - spanX * scale) / 2;
    const offsetY = (height - spanY * scale) / 2;
    const toScreen = (x, y) => [offsetX + (Number(x) - minX) * scale, offsetY + (maxY - Number(y)) * scale];

    const pct1 = (this.elapsedSec % c1.lapTime) / c1.lapTime;
    const pct2 = (this.elapsedSec % c2.lapTime) / c2.lapTime;
    const segCount = segments.length;
    if (this.elapsedSec > 0) {
      this._tintedSegments.add(Math.min(segCount - 1, Math.floor(pct1 * segCount)));
      this._tintedSegments.add(Math.min(segCount - 1, Math.floor(pct2 * segCount)));
    }

    // Outer track border
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 11;
    ctx.beginPath();
    let started = false;
    for (const seg of segments) {
      const xs = seg.x || [], ys = seg.y || [];
      for (let i = 0; i < Math.min(xs.length, ys.length); i += 1) {
        const [sx, sy] = toScreen(xs[i], ys[i]);
        if (!started) { ctx.moveTo(sx, sy); started = true; }
        else ctx.lineTo(sx, sy);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Minisectors (tinted as cars pass if dominance data is present)
    segments.forEach((seg, idx) => {
      const xs = seg.x || [], ys = seg.y || [];
      const n = Math.min(xs.length, ys.length);
      if (n < 2) return;
      let segColor = '#2a2a2a';
      if (this._tintedSegments.has(idx) && seg.winner_id) {
        if (seg.winner_id === c1.lapId) segColor = c1.color;
        else if (seg.winner_id === c2.lapId) segColor = c2.color;
      }
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = segColor;
      ctx.lineWidth = 7;
      ctx.beginPath();
      for (let i = 0; i < n; i += 1) {
        const [sx, sy] = toScreen(xs[i], ys[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.restore();
    });

    // Turn numbers 1-15
    const refLap = laps.find((l) => l.lap_id === store.state.telemetry?.reference_lap_id) || laps[0];
    const circuitHint = document.getElementById('active-session-banner')?.textContent || '';
    if (Array.isArray(refLap?.x) && Array.isArray(refLap?.y)) {
      const turns = detectCircuitTurns(refLap.x, refLap.y, circuitHint);
      ctx.save();
      ctx.font = '800 9px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const t of turns) {
        const [tx, ty] = toScreen(t.x, t.y);
        ctx.fillStyle = 'rgba(24, 24, 24, 0.9)';
        ctx.beginPath();
        ctx.arc(tx, ty, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(241, 245, 249, 0.4)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(String(t.num), tx, ty + 0.5);
      }
      ctx.restore();

      // Car dots
      for (const [car, pct] of [[c2, pct2], [c1, pct1]]) {
        const pt = this._samplePoint(refLap.x, refLap.y, pct);
        if (!pt) continue;
        const [cx, cy] = toScreen(pt[0], pt[1]);
        ctx.save();
        ctx.fillStyle = car.color;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
  }
}
