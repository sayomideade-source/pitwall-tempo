/**
 * PitWall Tempo — Sticky Horizontal Lap & Compound Matrix + Client-Side CSV Export
 */

import {
  store,
  getCompoundMeta,
  normalizeHexColor,
  formatLapTime,
  formatExcludeReason,
  formatExcludeShortBadge,
} from './state.js';
import { escapeHtml } from './strategyView.js';

let matrixCellLookup = new Map();

export function renderStickyLapMatrix({ analysis, els, getDriversMap }) {
  const laps = analysis?.laps || [];
  const driversMap = getDriversMap();
  const neutralSet = new Set((analysis?.neutralized_laps || []).map(Number));
  const selectedTelSet = new Set(store.state.telemetryLapIds);

  if (els.matrixSelectedCount) {
    els.matrixSelectedCount.textContent = `${selectedTelSet.size} lap${selectedTelSet.size === 1 ? '' : 's'} in Telemetry`;
  }

  if (laps.length === 0) {
    els.lapMatrixThead.innerHTML = '';
    els.lapMatrixTbody.innerHTML = '<tr><td class="empty-cell">No laps recorded.</td></tr>';
    return;
  }

  const maxLap = Math.max(
    Number(analysis.total_laps) || 1,
    laps.reduce((mx, l) => Math.max(mx, Number(l.lap_number) || 0), 1)
  );

  const headerCols = ['<th class="sticky-driver-col">Driver</th>'];
  for (let lapNum = 1; lapNum <= maxLap; lapNum += 1) {
    const isSc = neutralSet.has(lapNum);
    headerCols.push(
      `<th class="matrix-lap-th ${isSc ? 'is-sc' : ''}" title="${isSc ? `Lap ${lapNum} (SC / VSC Neutralized)` : `Lap ${lapNum}`}">L${lapNum}${isSc ? ' • SC' : ''}</th>`
    );
  }
  els.lapMatrixThead.innerHTML = `<tr>${headerCols.join('')}</tr>`;

  const driverOrder = store.state.selectedDrivers.filter((dNum) =>
    laps.some((l) => Number(l.driver_number) === Number(dNum))
  );
  for (const lap of laps) {
    const dNum = Number(lap.driver_number);
    if (!driverOrder.includes(dNum)) driverOrder.push(dNum);
  }

  matrixCellLookup = new Map();

  els.lapMatrixTbody.innerHTML = driverOrder
    .map((dNum) => {
      const dLaps = laps.filter((l) => Number(l.driver_number) === Number(dNum));
      const drvMeta = driversMap.get(Number(dNum)) || {
        driver_code: dLaps[0]?.driver_code || String(dNum),
        team_colour: dLaps[0]?.team_colour || '#38bdf8',
      };
      const color = normalizeHexColor(drvMeta.team_colour);

      let bestCleanLapNum = null;
      let bestCleanTime = Infinity;
      for (const l of dLaps) {
        if (l.is_clean && Number.isFinite(Number(l.lap_duration)) && l.lap_duration < bestCleanTime) {
          bestCleanTime = Number(l.lap_duration);
          bestCleanLapNum = Number(l.lap_number);
        }
      }

      const byLap = new Map(dLaps.map((l) => [Number(l.lap_number), l]));
      const cells = [
        `<td class="sticky-driver-col"><div class="matrix-driver-badge">` +
          `<span class="matrix-driver-swatch" style="background:${color};"></span>` +
          `<div><div><strong>${escapeHtml(drvMeta.driver_code)}</strong></div>` +
          `<div style="font-size:10px;color:var(--text-muted);">#${dNum}</div></div></div></td>`,
      ];

      for (let lapNum = 1; lapNum <= maxLap; lapNum += 1) {
        const lap = byLap.get(lapNum);
        const token = `${dNum}:${lapNum}`;
        if (!lap || lap.lap_duration == null) {
          cells.push(
            `<td class="lap-cell is-disabled"><div class="lap-cell-top"><span class="lap-cell-time">—</span></div>` +
              `<div class="lap-cell-meta"><span>N/A</span></div></td>`
          );
          continue;
        }

        matrixCellLookup.set(token, lap);
        const comp = getCompoundMeta(lap.compound);
        const isSelected = selectedTelSet.has(token);
        const isPb = lapNum === bestCleanLapNum;
        const isExcl = !lap.is_clean;
        const cls = ['lap-cell', isExcl ? 'is-excluded' : '', isPb ? 'is-personal-best' : '', isSelected ? 'is-selected' : '']
          .filter(Boolean)
          .join(' ');
        const exclBadge = isExcl
          ? `<span class="lap-excl-tag">${escapeHtml(formatExcludeShortBadge(lap.exclude_reason))}</span>`
          : `<span>${lap.tyre_age ?? 0}L</span>`;

        cells.push(
          `<td class="${cls}" data-lap-token="${token}">` +
            `<div class="lap-cell-top"><span class="lap-cell-time">${formatLapTime(lap.lap_duration)}</span>` +
            (isSelected
              ? `<span class="lap-cell-check" title="Selected in Telemetry">✓</span>`
              : `<span class="compound-pill ${comp.cls}">${comp.short}</span>`) +
            `</div><div class="lap-cell-meta">` +
            (isSelected
              ? `<span class="compound-pill ${comp.cls}">${comp.short}</span><span>${lap.tyre_age ?? 0}L</span>`
              : `<span>S${lap.stint_number ?? '—'}</span>${exclBadge}`) +
            `</div></td>`
        );
      }
      return `<tr>${cells.join('')}</tr>`;
    })
    .join('');
}

export function bindMatrixEvents({ els, onToggleLap }) {
  els.lapMatrixTbody?.addEventListener('click', (e) => {
    const cell = e.target.closest('td.lap-cell[data-lap-token]');
    if (cell) onToggleLap(cell.dataset.lapToken);
  });

  els.lapMatrixTbody?.addEventListener('mousemove', (e) => {
    const cell = e.target.closest('td.lap-cell[data-lap-token]');
    if (!cell || !els.matrixTooltip) {
      els.matrixTooltip?.classList.add('hidden');
      return;
    }
    const lap = matrixCellLookup.get(cell.dataset.lapToken);
    if (!lap) {
      els.matrixTooltip.classList.add('hidden');
      return;
    }

    const comp = getCompoundMeta(lap.compound);
    const fmtS = (v) => (Number.isFinite(Number(v)) ? `${Number(v).toFixed(3)}s` : '—');
    els.matrixTooltip.innerHTML =
      `<div class="tt-title"><span>${escapeHtml(lap.driver_code)} • Lap ${lap.lap_number}</span><span>Stint ${lap.stint_number ?? '—'} (${comp.label})</span></div>` +
      `<div class="tt-row"><span>Raw Lap Time</span><strong>${formatLapTime(lap.lap_duration)}</strong></div>` +
      `<div class="tt-row"><span>Fuel-Corrected</span><strong>${formatLapTime(lap.lap_duration_fuel_corrected)}</strong></div>` +
      `<div class="tt-row"><span>S1 / S2 / S3</span><strong>${fmtS(lap.duration_sector_1)} / ${fmtS(lap.duration_sector_2)} / ${fmtS(lap.duration_sector_3)}</strong></div>` +
      `<div class="tt-row"><span>Tyre Age</span><strong>${lap.tyre_age ?? 0} laps</strong></div>` +
      `<div class="tt-row"><span>Cleaning Status</span><strong>${escapeHtml(formatExcludeReason(lap.exclude_reason))}</strong></div>`;

    els.matrixTooltip.classList.remove('hidden');
    const pad = 14;
    const ttRect = els.matrixTooltip.getBoundingClientRect();
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    if (x + ttRect.width > window.innerWidth - 10) x = e.clientX - ttRect.width - pad;
    if (y + ttRect.height > window.innerHeight - 10) y = e.clientY - ttRect.height - pad;
    els.matrixTooltip.style.left = `${Math.max(8, x)}px`;
    els.matrixTooltip.style.top = `${Math.max(8, y)}px`;
  });

  els.lapMatrixTbody?.addEventListener('mouseleave', () => {
    els.matrixTooltip?.classList.add('hidden');
  });
}

export function exportCleanedCsv(showToast) {
  const laps = store.state.analysis?.laps || [];
  if (laps.length === 0) {
    showToast('No session lap data loaded to export');
    return;
  }

  const columns = [
    'driver_number', 'driver_code', 'lap_number', 'stint_number', 'compound',
    'tyre_age', 'lap_duration', 'lap_duration_fuel_corrected',
    'duration_sector_1', 'duration_sector_2', 'duration_sector_3',
    'is_pit_in_lap', 'is_pit_out_lap', 'is_clean', 'exclude_reason',
    'cumulative_time_s', 'race_trace_delta_s',
  ];

  const csvEscape = (val) => {
    if (val === null || val === undefined) return '';
    let s = String(val);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const rows = [columns.join(',')];
  for (const lap of laps) {
    rows.push(columns.map((col) => csvEscape(lap[col])).join(','));
  }

  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pitwall_tempo_${store.state.year}_session_${store.state.sessionKey}_laps.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${laps.length} laps to CSV`);
}

export async function copyShareLink(showToast) {
  const url = store.buildShareUrl();
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
    else {
      const ta = Object.assign(document.createElement('textarea'), { value: url });
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    showToast('Deep-linked session URL copied to clipboard!');
  } catch (_) {
    showToast(`Share URL: ${url}`);
  }
}

export function renderDriverGrid({ els, loading = false }) {
  const roster = store.state.driversRoster || [];
  const sel = new Set(store.state.selectedDrivers.map(Number));
  const hasDrivers = sel.size > 0;
  if (els.selectedDriversCount) els.selectedDriversCount.textContent = `${sel.size} selected`;
  if (els.compareFastestBtn) els.compareFastestBtn.disabled = loading || !hasDrivers;
  if (els.telemetryFastestCta) els.telemetryFastestCta.disabled = loading || !hasDrivers;
  const simTheatreBtn = document.getElementById('sim-theatre-btn');
  if (simTheatreBtn) {
    const canTheatre = sel.size >= 2;
    simTheatreBtn.disabled = !canTheatre;
    simTheatreBtn.title = canTheatre ? 'Expand simulation to Theatre Mode' : 'Select 2 drivers to use Theatre Mode';
  }
  if (loading) {
    els.driverGrid.innerHTML = '<div class="muted-text" style="grid-column:1/-1;padding:6px;">Loading drivers…</div>';
    return;
  }
  if (!roster.length) {
    els.driverGrid.innerHTML = '<div class="muted-text" style="grid-column:1/-1;padding:6px;">No drivers available.</div>';
    return;
  }
  const maxed = sel.size >= 2;
  const ordered = roster.slice().sort((a, b) => Number(a.driver_number) - Number(b.driver_number));
  els.driverGrid.innerHTML = ordered.map((drv) => {
    const num = Number(drv.driver_number);
    const on = sel.has(num);
    const sec = Boolean(drv.is_secondary_teammate);
    const code = drv.driver_code || drv.name_acronym || String(num);
    const fullName = drv.full_name || code;
    const teamName = drv.team_name || 'F1';
    const ariaLabel = `${code} #${num}, ${fullName} (${teamName})${sec ? ', 2nd car' : ''}`;
    return `<button type="button" class="driver-tile ${on ? 'selected' : ''} ${sec ? 'is-secondary' : ''} ${maxed && !on ? 'is-maxed' : ''}" data-driver="${num}" style="--team-color:${normalizeHexColor(drv.team_colour, '#64748b')};" title="${escapeHtml(`${fullName} (${teamName})`)}" aria-label="${escapeHtml(ariaLabel)}" aria-pressed="${on}"><span class="driver-code">${escapeHtml(code)}</span><span class="driver-num">#${num}</span></button>`;
  }).join('');
}
