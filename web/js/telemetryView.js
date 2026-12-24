/**
 * PitWall Tempo — Telemetry & Track Dominance Studio Controller + 60fps Playback Engine
 */

import { fetchSessionTelemetry } from './api.js';
import {
  store,
  getCompoundMeta,
  normalizeHexColor,
  deriveDistinctColor,
  formatLapTime,
  formatSignedDelta,
} from './state.js';
import { escapeHtml } from './strategyView.js';
import {
  setSkeletonLoading,
  setButtonProgress,
  bindHoldToConfirm,
  odometerUpdate,
  collapseAndUpdateList,
} from './microInteractions.js';

export function resolveTelemetryLapColors(telemetryLaps = []) {
  const colors = {};
  const seenBaseCount = new Map();
  for (const lap of telemetryLaps) {
    const custom = store.state.customLapColors[lap.lap_id];
    const base = normalizeHexColor(lap.team_colour, '#38bdf8');
    const occ = seenBaseCount.get(base) || 0;
    seenBaseCount.set(base, occ + 1);
    colors[lap.lap_id] = custom
      ? normalizeHexColor(custom, base)
      : occ === 0
      ? base
      : deriveDistinctColor(base, occ);
  }
  return colors;
}

export class TelemetryStudioController {
  constructor({ els, trackMap, easyTrackMap, telemetryCharts, setStatus, showError, showToast, onMatrixSync, applyViewMode }) {
    this.els = els;
    this.trackMap = trackMap;
    this.easyTrackMap = easyTrackMap;
    this.telemetryCharts = telemetryCharts;
    this.setStatus = setStatus;
    this.showError = showError;
    this.showToast = showToast;
    this.onMatrixSync = onMatrixSync;
    this.applyViewMode = applyViewMode;

    this.telemetryAbort = null;
    this.playbackRafId = null;
    this.lastFrameTs = 0;
    this.lastTooltipSyncTs = 0;
  }

  async toggleLap(token) {
    const current = store.state.telemetryLapIds.slice();
    const idx = current.indexOf(token);
    if (idx >= 0) {
      current.splice(idx, 1);
    } else {
      if (current.length >= 6) {
        this.showToast('Maximum 6 laps in telemetry comparison — remove one first');
        return;
      }
      current.push(token);
    }
    store.update({ telemetryLapIds: current });
    this.onMatrixSync();
    await this.refresh();
  }

  clearComparison({ syncUrl = true } = {}) {
    this.stopPlayback();
    if (this.telemetryAbort) this.telemetryAbort.abort();
    store.update({ telemetryLapIds: [], telemetry: null }, { syncUrl });
    this.render();
    this.onMatrixSync();
  }

  async compareFastestLaps({ scroll = true, switchView = true } = {}) {
    const laps = store.state.analysis?.laps || [];
    const selectedDrivers = store.state.selectedDrivers;
    if (!laps.length || !selectedDrivers.length) {
      this.clearComparison();
      this.setStatus(selectedDrivers.length ? 'Ready' : 'Select drivers', false);
      if (scroll) this.showToast('Select at least one driver first');
      return;
    }

    const tokens = [];
    for (const dNum of selectedDrivers.slice(0, 6)) {
      const dLaps = laps.filter(
        (l) => Number(l.driver_number) === Number(dNum) && Number.isFinite(Number(l.lap_duration))
      );
      if (!dLaps.length) continue;
      const cleanPool = dLaps.filter((l) => l.is_clean);
      const pool = cleanPool.length > 0 ? cleanPool : dLaps;
      const fastest = pool.slice().sort((a, b) => a.lap_duration - b.lap_duration)[0];
      if (fastest) tokens.push(`${dNum}:${fastest.lap_number}`);
    }

    if (!tokens.length) {
      this.clearComparison();
      this.setStatus('Ready', false);
      if (scroll) this.showToast('No valid timed laps found for selected drivers');
      return;
    }

    if (switchView) {
      const nextView = store.state.viewMode === 'strategy' ? 'combined' : store.state.viewMode;
      store.update({ telemetryLapIds: tokens, viewMode: nextView });
      this.applyViewMode(nextView);
    } else {
      store.update({ telemetryLapIds: tokens });
    }
    this.onMatrixSync();
    if (scroll) this.els.telemetryWorkspace?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    await this.refresh();
  }

  async refresh() {
    this.stopPlayback();
    const { sessionKey, telemetryLapIds } = store.state;
    if (!sessionKey || telemetryLapIds.length === 0) {
      store.update({ telemetry: null });
      this.render();
      return;
    }

    if (this.telemetryAbort) this.telemetryAbort.abort();
    this.telemetryAbort = new AbortController();

    this.setStatus('Loading 7-channel telemetry…', true);
    setButtonProgress(this.els.compareFastestBtn, true, 'Loading telemetry…');
    setButtonProgress(this.els.telemetryFastestCta, true, 'Loading…');
    setSkeletonLoading([this.els.easyTelemetryDetails?.closest('.panel-card'), this.els.telemetryLapCards?.closest('.panel-card')], true);
    this.showError('');

    try {
      const tel = await fetchSessionTelemetry(sessionKey, telemetryLapIds, this.telemetryAbort.signal);
      const seenDriverCounts = new Map();
      for (const lap of tel.laps || []) {
        const cnt = seenDriverCounts.get(lap.driver_code) || 0;
        seenDriverCounts.set(lap.driver_code, cnt + 1);
        lap.is_secondary_style = Boolean(lap.is_secondary_teammate && cnt === 0);
      }

      store.update({ telemetry: tel }, { syncUrl: true });
      this.render();
      this.updateCursor(0, { syncTooltip: false });
      this.setStatus('Ready', false);
    } catch (err) {
      if (err.name === 'AbortError') return;
      this.setStatus('Error', false);
      this.showError(`Telemetry load failed: ${err.message}`);
    } finally {
      setButtonProgress(this.els.compareFastestBtn, false);
      setButtonProgress(this.els.telemetryFastestCta, false);
      setSkeletonLoading([this.els.easyTelemetryDetails?.closest('.panel-card'), this.els.telemetryLapCards?.closest('.panel-card')], false);
    }
  }

  render() {
    const { telemetry, theme } = store.state;
    const laps = telemetry?.laps || [];
    const lapColors = resolveTelemetryLapColors(laps);

    const hasLaps = laps.length > 0;
    const controls = [
      this.els.easyPlayBtn,
      this.els.easyResetBtn,
      this.els.easyScrubber,
      this.els.playbackPlayBtn,
      this.els.playbackResetBtn,
      this.els.playbackScrubber,
      ...(this.els.speedBtns || []),
    ];
    for (const ctrl of controls) {
      if (ctrl) ctrl.disabled = !hasLaps;
    }
    const curSpeed = Number(store.state.playback.speed || 1);
    for (const sBtn of this.els.speedBtns || []) {
      sBtn.classList.toggle('active', Number.parseFloat(sBtn.dataset.speed) === curSpeed);
    }

    if (!hasLaps) {
      store.state.playback.distancePct = 0;
      if (this.els.easyScrubber) this.els.easyScrubber.value = '0';
      if (this.els.playbackScrubber) this.els.playbackScrubber.value = '0';
      odometerUpdate(this.els.easyDistanceLabel, '0:00.0 / —', { animate: false });
      odometerUpdate(this.els.playbackDistanceLabel, '0:00.0 / —', { animate: false });
      const hasDrivers = store.state.selectedDrivers.length > 0;
      collapseAndUpdateList(this.els.telemetryLapCards, () => {
        this.els.telemetryLapCards.innerHTML = hasDrivers
          ? '<div class="telemetry-empty-prompt"><span>No telemetry laps loaded yet. Click <strong>Compare Fastest Laps</strong> or click any lap cell in the matrix to inspect 7-channel telemetry &amp; 25-segment track dominance.</span></div>'
          : '<div class="telemetry-empty-prompt"><span>Select at least one driver in the left panel to inspect 7-channel telemetry &amp; 25-segment track dominance.</span></div>';
      });
      if (this.els.easyLapPills) {
        collapseAndUpdateList(this.els.easyLapPills, () => {
          this.els.easyLapPills.innerHTML = hasDrivers
            ? '<div class="telemetry-empty-prompt"><span>No laps loaded yet. Click <strong>Compare Fastest Laps</strong> in the left panel.</span></div>'
            : '<div class="telemetry-empty-prompt"><span>Select at least one driver in the left panel to compare fastest laps.</span></div>';
        });
      }
      if (this.els.easyLapSummaryChip) this.els.easyLapSummaryChip.textContent = hasDrivers ? 'No laps loaded' : 'No drivers selected';
      if (this.els.advLapCountPill) this.els.advLapCountPill.textContent = '0 laps';
    } else {
      const refId = telemetry.reference_lap_id;
      collapseAndUpdateList(this.els.telemetryLapCards, () => {
        this.els.telemetryLapCards.innerHTML = laps
          .map((lap) => {
            const comp = getCompoundMeta(lap.compound);
            const col = lapColors[lap.lap_id];
            const deltaBadge = lap.lap_id === refId
              ? '<span class="delta-ref-pill">REF</span>'
              : `<span class="delta-gap-pill odo-value">${formatSignedDelta(lap.gap_to_ref_s, 3)}</span>`;
            return (
              `<div class="tel-lap-card" data-lap-id="${escapeHtml(lap.lap_id)}" style="--lap-color:${col};">` +
              `<div class="tel-lap-main"><div class="tel-lap-title">` +
              `<span>${escapeHtml(lap.driver_code)} #${lap.driver_number}</span><span>• L${lap.lap_number}</span>` +
              `<span class="compound-pill ${comp.cls}">${comp.short}</span></div>` +
              `<div class="tel-lap-sub"><strong class="odo-value">${formatLapTime(lap.lap_duration_s)}</strong>${deltaBadge}</div></div>` +
              `<input type="color" class="lap-color-picker" data-lap-id="${escapeHtml(lap.lap_id)}" value="${col}" title="Customize trace &amp; circuit color" />` +
              `<button type="button" class="lap-remove-btn" data-remove-lap="${escapeHtml(lap.lap_id)}" title="Remove lap">×</button></div>`
            );
          })
          .join('');
      });
      if (this.els.easyLapPills) {
        collapseAndUpdateList(this.els.easyLapPills, () => {
          this.els.easyLapPills.innerHTML = laps
            .map((lap) => {
              const comp = getCompoundMeta(lap.compound);
              const col = lapColors[lap.lap_id];
              const deltaBadge = lap.lap_id === refId
                ? ''
                : `<span class="delta-gap-pill odo-value">${formatSignedDelta(lap.gap_to_ref_s, 3)}</span>`;
              return (
                `<div class="tel-lap-card" data-lap-id="${escapeHtml(lap.lap_id)}" style="--lap-color:${col};">` +
                `<div class="tel-lap-main"><div class="tel-lap-title"><span>${escapeHtml(lap.driver_code)} • Lap ${lap.lap_number}</span><span class="compound-pill ${comp.cls}">${comp.short}</span></div>` +
                `<div class="tel-lap-sub"><strong class="odo-value">${formatLapTime(lap.lap_duration_s)}</strong>${deltaBadge}</div></div></div>`
              );
            })
            .join('');
        });
      }
      if (this.els.easyLapSummaryChip) {
        this.els.easyLapSummaryChip.textContent = laps.map((l) => `${l.driver_code} L${l.lap_number}`).join(' vs ');
      }
      if (this.els.advLapCountPill) {
        this.els.advLapCountPill.textContent = `${laps.length} ${laps.length === 1 ? 'lap' : 'laps'}`;
      }
    }

    this.trackMap.setData({ telemetry, lapColors, theme });
    this.easyTrackMap?.setData({ telemetry, lapColors, theme });
    this.telemetryCharts.render({ telemetry, lapColors, theme });
    this.updateReadout(store.state.playback.distancePct);
  }

  updateCursor(pct, { syncTooltip = true } = {}) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    store.state.playback.distancePct = clamped;
    const laps = store.state.telemetry?.laps || [];
    const refLap = laps.find((l) => l.lap_id === store.state.telemetry?.reference_lap_id) || laps[0];
    const totalS = Number(refLap?.lap_duration_s);
    const fmtElapsed = (sec) => {
      const s = formatLapTime(sec, 1);
      if (s === '—') return '0:00.0';
      return s.endsWith('s') ? `0:${s.slice(0, -1).padStart(4, '0')}` : s;
    };
    const timeLabel = Number.isFinite(totalS) && totalS > 0
      ? `${fmtElapsed((clamped / 100) * totalS)} / ${formatLapTime(totalS, 1)}`
      : `${clamped.toFixed(1)}%`;
    if (this.els.playbackScrubber) this.els.playbackScrubber.value = String(clamped);
    odometerUpdate(this.els.playbackDistanceLabel, timeLabel, { animate: !store.state.playback.playing });
    if (this.els.easyScrubber) this.els.easyScrubber.value = String(clamped);
    odometerUpdate(this.els.easyDistanceLabel, timeLabel, { animate: !store.state.playback.playing });

    this.trackMap.setDistancePct(clamped);
    this.easyTrackMap?.setDistancePct(clamped);
    this.updateReadout(clamped);
    if (syncTooltip && store.state.telemetry?.laps?.length) {
      this.telemetryCharts.highlightDistancePct(clamped, store.state.telemetry);
    }
  }

  updateReadout(pct) {
    const laps = store.state.telemetry?.laps || [];
    if (!laps.length) {
      const hasDrivers = store.state.selectedDrivers.length > 0;
      if (this.els.playbackLiveReadout) {
        this.els.playbackLiveReadout.innerHTML = hasDrivers
          ? '<span class="muted-text">Scrub or press Play to inspect live telemetry channels</span>'
          : '<span class="muted-text">Select at least one driver to inspect live telemetry</span>';
      }
      if (this.els.easyLiveReadout) {
        this.els.easyLiveReadout.innerHTML = hasDrivers
          ? '<span class="muted-text">Press Play or drag slider to compare speed</span>'
          : '<span class="muted-text">Select at least one driver to compare speed</span>';
      }
      return;
    }

    const lapColors = resolveTelemetryLapColors(laps);
    if (this.els.easyLiveReadout) {
      this.els.easyLiveReadout.innerHTML = laps
        .map((lap) => {
          const n = lap.distance_pct?.length || 0;
          if (!n) return '';
          const idx = Math.min(n - 1, Math.max(0, Math.round((pct / 100) * (n - 1))));
          const col = lapColors[lap.lap_id];
          const spd = Math.round(Number(lap.speed?.[idx]) || 0);
          return `<div class="live-readout-item"><span class="live-dot" style="background:${col};"></span><strong>${escapeHtml(lap.driver_code)}</strong><span>${spd} km/h</span></div>`;
        })
        .join('');
    }
    if (!this.els.playbackLiveReadout) return;
    this.els.playbackLiveReadout.innerHTML = laps
      .map((lap) => {
        const n = lap.distance_pct?.length || 0;
        if (!n) return '';
        const idx = Math.min(n - 1, Math.max(0, Math.round((pct / 100) * (n - 1))));
        const col = lapColors[lap.lap_id];
        const spd = Math.round(Number(lap.speed?.[idx]) || 0);
        const gear = Number(lap.gear?.[idx]) || 0;
        const rpm = Math.round(Number(lap.rpm?.[idx]) || 0);
        const thr = Math.round(Number(lap.throttle?.[idx]) || 0);
        const brk = Number(lap.brake?.[idx]) >= 1;
        const drs = Number(lap.drs?.[idx]) >= 1;
        const dlt = formatSignedDelta(lap.delta_s?.[idx], 2);
        return (
          `<div class="live-readout-item"><span class="live-dot" style="background:${col};"></span>` +
          `<strong>${escapeHtml(lap.driver_code)}</strong><span>${spd} km/h</span><span>G${gear}</span>` +
          `<span>${rpm} rpm</span><span>T:${thr}%</span>` +
          (brk ? `<span style="color:var(--accent-red);font-weight:700;">BRK</span>` : '') +
          (drs ? `<span style="color:var(--accent-emerald);font-weight:700;">DRS</span>` : '') +
          `<span style="color:var(--accent-cyan);">${dlt}</span></div>`
        );
      })
      .join('');
  }

  _loop(ts) {
    if (!store.state.playback.playing) return;
    if (!this.lastFrameTs) this.lastFrameTs = ts;
    const dtSec = Math.min(0.1, (ts - this.lastFrameTs) / 1000);
    this.lastFrameTs = ts;

    const laps = store.state.telemetry?.laps || [];
    if (!laps.length) {
      this.stopPlayback();
      return;
    }
    const refLap = laps.find((l) => l.lap_id === store.state.telemetry?.reference_lap_id) || laps[0];
    const lapDuration = Math.max(30, Number(refLap?.lap_duration_s) || 90);
    const pctPerSec = (100 / lapDuration) * Number(store.state.playback.speed || 1);

    let nextPct = store.state.playback.distancePct + pctPerSec * dtSec;
    if (nextPct >= 100) nextPct = 0;

    const shouldSyncTooltip = ts - this.lastTooltipSyncTs > 65;
    if (shouldSyncTooltip) this.lastTooltipSyncTs = ts;

    this.updateCursor(nextPct, { syncTooltip: shouldSyncTooltip });
    this.playbackRafId = window.requestAnimationFrame((t) => this._loop(t));
  }

  togglePlayback() {
    if (!store.state.telemetry?.laps?.length) {
      this.showToast('Load telemetry laps first to start circuit playback');
      return;
    }
    if (store.state.playback.playing) {
      this.stopPlayback();
    } else {
      store.state.playback.playing = true;
      this.lastFrameTs = 0;
      if (this.els.playbackPlayBtn) this.els.playbackPlayBtn.textContent = '⏸ Pause';
      if (this.els.easyPlayBtn) this.els.easyPlayBtn.textContent = '⏸ Pause';
      this.playbackRafId = window.requestAnimationFrame((t) => this._loop(t));
    }
  }

  stopPlayback() {
    store.state.playback.playing = false;
    if (this.playbackRafId) {
      window.cancelAnimationFrame(this.playbackRafId);
      this.playbackRafId = null;
    }
    if (this.els.playbackPlayBtn) this.els.playbackPlayBtn.textContent = '▶ Play';
    if (this.els.easyPlayBtn) this.els.easyPlayBtn.textContent = '▶ Play';
  }

  clearLaps() {
    this.stopPlayback();
    store.update({ telemetryLapIds: [], telemetry: null });
    this.onMatrixSync();
    this.render();
  }

  bindEvents() {
    this.els.compareFastestBtn?.addEventListener('click', () => this.compareFastestLaps());
    this.els.telemetryFastestCta?.addEventListener('click', () => this.compareFastestLaps());
    bindHoldToConfirm(this.els.telemetryClearBtn, {
      durationMs: 650,
      onShortPress: () => this.showToast('Hold Clear Laps briefly to clear'),
      onConfirm: () => this.clearLaps(),
    });

    this.els.telemetryLapCards?.addEventListener('input', (e) => {
      const picker = e.target.closest('.lap-color-picker');
      const lapId = picker?.dataset?.lapId;
      if (!lapId) return;
      store.update(
        { customLapColors: { ...store.state.customLapColors, [lapId]: picker.value } },
        { syncUrl: false }
      );
      picker.closest('.tel-lap-card')?.style.setProperty('--lap-color', picker.value);
      const lapColors = resolveTelemetryLapColors(store.state.telemetry?.laps || []);
      this.trackMap.setData({ telemetry: store.state.telemetry, lapColors, theme: store.state.theme });
      this.telemetryCharts.render({ telemetry: store.state.telemetry, lapColors, theme: store.state.theme });
      this.updateReadout(store.state.playback.distancePct);
    });

    this.els.telemetryLapCards?.addEventListener('click', (e) => {
      const remBtn = e.target.closest('[data-remove-lap]');
      if (remBtn?.dataset?.removeLap) this.toggleLap(remBtn.dataset.removeLap);
    });

    this.els.playbackPlayBtn?.addEventListener('click', () => this.togglePlayback());
    this.els.easyPlayBtn?.addEventListener('click', () => this.togglePlayback());
    this.els.playbackResetBtn?.addEventListener('click', () => {
      this.stopPlayback();
      this.updateCursor(0);
    });
    this.els.easyResetBtn?.addEventListener('click', () => {
      this.stopPlayback();
      this.updateCursor(0);
    });

    for (const sBtn of this.els.speedBtns) {
      sBtn.addEventListener('click', () => {
        const spd = Number.parseFloat(sBtn.dataset.speed);
        if (!Number.isFinite(spd)) return;
        store.state.playback.speed = spd;
        for (const b of this.els.speedBtns) b.classList.toggle('active', b === sBtn);
      });
    }

    this.els.playbackScrubber?.addEventListener('input', (e) => {
      const pct = Number.parseFloat(e.target.value);
      if (Number.isFinite(pct)) this.updateCursor(pct);
    });
    this.els.easyScrubber?.addEventListener('input', (e) => {
      const pct = Number.parseFloat(e.target.value);
      if (Number.isFinite(pct)) this.updateCursor(pct);
    });
  }
}
