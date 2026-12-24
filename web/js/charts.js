import { formatLapTime, formatSignedDelta, formatExcludeReason, getCompoundMeta, normalizeHexColor } from './state.js';
import { escapeHtml } from './strategyView.js';

const CROSS_PATH = 'path://M-6,-4.4 L-4.4,-6 L0,-1.6 L4.4,-6 L6,-4.4 L1.6,0 L6,4.4 L4.4,6 L0,1.6 L-4.4,6 L-6,4.4 L-1.6,0 Z';
const mono = 'font-family:monospace;';
const monoRow = (l, r) => `<div style="display:flex;justify-content:space-between;gap:12px;${mono}"><span>${l}</span><strong>${r}</strong></div>`;
const SYMS = ['circle', 'rect', 'diamond', 'triangle', 'roundRect'];

export const TELEMETRY_CHANNELS = [
  { key: 'speed', elId: 'tel-chart-speed', label: 'Speed (km/h)', unit: 'km/h', scale: true, decimals: 0 },
  { key: 'delta', elId: 'tel-chart-delta', label: 'Delta (s)', unit: 's', scale: true, decimals: 3, zeroLine: true },
  { key: 'throttle', elId: 'tel-chart-throttle', label: 'Throttle (%)', unit: '%', min: 0, max: 100, decimals: 0 },
  { key: 'brake', elId: 'tel-chart-brake', label: 'Brake (ON/OFF)', unit: '', min: 0, max: 1, interval: 1, step: 'end', binary: true },
  { key: 'gear', elId: 'tel-chart-gear', label: 'Gear (1-8)', unit: '', min: 1, max: 8, interval: 1, step: 'end', decimals: 0 },
  { key: 'rpm', elId: 'tel-chart-rpm', label: 'RPM (rpm)', unit: 'rpm', scale: true, decimals: 0 },
  { key: 'drs', elId: 'tel-chart-drs', label: 'DRS (ON/OFF)', unit: '', min: 0, max: 1, interval: 1, step: 'end', binary: true, isBottom: true },
];

export function getThemePalette(theme = 'dark') {
  return theme === 'light'
    ? { text: '#0f172a', subtext: '#475569', muted: '#64748b', gridBorder: '#cbd5e1', splitLine: '#e2e8f0', tooltipBg: 'rgba(255,255,255,0.96)', tooltipBorder: '#cbd5e1', scFill: 'rgba(245,158,11,0.16)', scText: '#b45309', zoomFill: 'rgba(2,132,199,0.16)', zeroLine: '#64748b' }
    : { text: '#f1f5f9', subtext: '#94a3b8', muted: '#64748b', gridBorder: '#243044', splitLine: '#1b2333', tooltipBg: 'rgba(15,20,30,0.95)', tooltipBorder: '#334155', scFill: 'rgba(245,158,11,0.13)', scText: '#fbbf24', zoomFill: 'rgba(6,182,212,0.18)', zeroLine: '#64748b' };
}

function buildScAreas(neutralized = [], pal) {
  const sorted = Array.from(new Set(neutralized.map(Number).filter(Number.isFinite))).sort((a, b) => a - b);
  if (!sorted.length) return [];
  const ranges = [];
  let s = sorted[0];
  let p = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === p + 1) p = sorted[i];
    else { ranges.push([s, p]); s = sorted[i]; p = sorted[i]; }
  }
  ranges.push([s, p]);
  return ranges.map(([a, b]) => [
    { name: a === b ? `SC/VSC L${a}` : `SC/VSC L${a}–${b}`, xAxis: Math.max(0.6, a - 0.45), itemStyle: { color: pal.scFill, borderColor: 'rgba(245,158,11,0.35)', borderWidth: 1 }, label: { show: true, position: 'insideTop', color: pal.scText, fontSize: 10, fontFamily: 'monospace' } },
    { xAxis: b + 0.45 },
  ]);
}

function ensureChart(el, inst) {
  const ec = window.echarts;
  return !ec || !el ? null : inst && !inst.isDisposed() ? inst : ec.init(el, null, { renderer: 'canvas' });
}

function groupByDriver(laps, driversMap) {
  const byDrv = new Map();
  for (const l of laps) {
    const d = Number(l.driver_number);
    if (!byDrv.has(d)) byDrv.set(d, []);
    byDrv.get(d).push(l);
  }
  return Array.from(byDrv.entries()).map(([dNum, dLaps]) => {
    const sorted = dLaps.slice().sort((a, b) => a.lap_number - b.lap_number);
    const drv = driversMap.get(dNum) || { driver_code: sorted[0]?.driver_code || String(dNum), team_colour: sorted[0]?.team_colour || '#38bdf8', is_secondary_teammate: false };
    return { sorted, drv, color: normalizeHexColor(drv.team_colour), isSec: Boolean(drv.is_secondary_teammate) };
  });
}

const makeAxis = (pal, extra) => ({
  type: 'value', axisLabel: { color: pal.subtext, fontFamily: 'monospace', fontSize: 11 },
  nameTextStyle: { color: pal.muted, fontSize: 11 }, axisLine: { lineStyle: { color: pal.gridBorder } },
  splitLine: { lineStyle: { color: pal.splitLine } }, ...extra,
});

const makeZoom = (pal) => [
  { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
  { type: 'slider', xAxisIndex: 0, filterMode: 'none', height: 18, bottom: 6, borderColor: pal.gridBorder, fillerColor: pal.zoomFill, textStyle: { color: pal.muted, fontSize: 10 } },
];
const makeLegend = (pal, left, right, extra = {}) => ({ type: 'scroll', top: 4, left, right, textStyle: { color: pal.subtext, fontSize: 11, fontFamily: 'monospace' }, ...extra });
const makeTip = (pal, trigger, formatter) => ({ trigger, backgroundColor: pal.tooltipBg, borderColor: pal.tooltipBorder, textStyle: { color: pal.text, fontSize: 11.5 }, formatter });
const maxLapOf = (analysis) => Math.max(2, analysis.total_laps || (analysis.laps || []).reduce((mx, l) => Math.max(mx, Number(l.lap_number) || 0), 1));
const yPaceAxis = (pal, name) => makeAxis(pal, { scale: true, name, nameLocation: 'middle', nameRotate: 90, nameGap: 62, axisLabel: { color: pal.subtext, fontFamily: 'monospace', fontSize: 11, formatter: (v) => formatLapTime(v, 1) } });

export class StrategyChartsManager {
  constructor({ paceEl, traceEl, degEl, onLapPointClick }) {
    Object.assign(this, { paceEl, traceEl, degEl, onLapPointClick, paceChart: null, traceChart: null, degChart: null, _bound: false });
  }

  init() {
    this.paceChart = ensureChart(this.paceEl, this.paceChart);
    this.traceChart = ensureChart(this.traceEl, this.traceChart);
    this.degChart = ensureChart(this.degEl, this.degChart);
    if (this.paceChart && !this._bound) {
      this._bound = true;
      this.paceChart.on('click', (p) => {
        const m = p?.data?.meta;
        if (m?.driver_number && m?.lap_number && this.onLapPointClick) this.onLapPointClick(m.driver_number, m.lap_number);
      });
    }
  }

  resize() { this.paceChart?.resize(); this.traceChart?.resize(); this.degChart?.resize(); }

  renderAll(ctx) {
    this.init();
    if (!ctx.analysis) {
      const pal = getThemePalette(ctx.theme);
      const renderEmpty = (chart, msg) => {
        if (!chart) return;
        chart.setOption({
          animation: false,
          graphic: [{
            type: 'text',
            left: 'center',
            top: 'middle',
            silent: true,
            style: {
              text: msg,
              fill: pal.muted,
              font: '500 12px Inter, -apple-system, BlinkMacSystemFont, sans-serif',
            },
          }],
        }, true);
      };
      renderEmpty(this.paceChart, 'Select drivers from the left panel to plot lap times.');
      renderEmpty(this.traceChart, 'Select drivers from the left panel to plot cumulative delta.');
      renderEmpty(this.degChart, 'Select drivers from the left panel to model stint pace trends.');
      return;
    }
    this.renderRacePace(ctx);
    this.renderRaceTrace(ctx);
    this.renderDegradation(ctx);
  }

  renderRacePace({ analysis, driversMap, fuelCorrectionEnabled, showOutliers, theme }) {
    if (!this.paceChart) return;
    const pal = getThemePalette(theme);
    const maxLap = maxLapOf(analysis);
    const yKey = fuelCorrectionEnabled ? 'lap_duration_fuel_corrected' : 'lap_duration';
    const scAreas = buildScAreas(analysis.neutralized_laps, pal);
    const series = [];
    let hasMark = false;

    for (const { sorted, drv, color, isSec } of groupByDriver(analysis.laps || [], driversMap)) {
      const cleanPts = [];
      const outPts = [];
      for (const r of sorted) {
        if (r[yKey] == null || !Number.isFinite(Number(r[yKey]))) continue;
        const pt = { value: [Number(r.lap_number), Number(r[yKey])], meta: r };
        if (r.is_clean) cleanPts.push(pt); else if (showOutliers) outPts.push(pt);
      }
      const line = { name: drv.driver_code, type: 'line', data: cleanPts, showSymbol: true, symbol: isSec ? 'emptyCircle' : 'circle', symbolSize: 6, smooth: 0.12, itemStyle: { color }, lineStyle: { color, width: 2.2, type: isSec ? 'dashed' : 'solid' }, emphasis: { focus: 'series' } };
      if (!hasMark && scAreas.length) { line.markArea = { silent: true, data: scAreas }; hasMark = true; }
      series.push(line);
      if (showOutliers && outPts.length) series.push({ name: `${drv.driver_code} (Outliers)`, type: 'scatter', data: outPts, symbol: CROSS_PATH, symbolSize: 10, itemStyle: { color, opacity: 0.85 }, z: 5 });
    }
    if (!hasMark && scAreas.length) series.push({ name: 'Track Status', type: 'line', data: [], markArea: { silent: true, data: scAreas } });

    this.paceChart.setOption({
      animationDuration: 260, grid: { left: 84, right: 20, top: 40, bottom: 58 },
      legend: makeLegend(pal, 84, 20),
      tooltip: makeTip(pal, 'axis', (ps) => {
        if (!Array.isArray(ps) || !ps.length) return '';
        const out = [`<div style="${mono}font-weight:700;margin-bottom:4px;">Lap ${ps[0].axisValue} ${fuelCorrectionEnabled ? '(Fuel-Corr)' : '(Raw)'}</div>`];
        for (const p of ps) {
          const m = p.data?.meta;
          if (!m) continue;
          const y = p.data.value[1];
          const tag = m.is_clean ? '' : ` [${escapeHtml(formatExcludeReason(m.exclude_reason))} (${escapeHtml(m.exclude_reason)})]`;
          out.push(monoRow(`${p.marker}<strong>${escapeHtml(m.driver_code)}</strong> (${getCompoundMeta(m.compound).short} • ${m.tyre_age ?? 0}L)${tag}`, `${formatLapTime(y)} (${y.toFixed(3)}s)`));
        }
        return out.join('');
      }),
      xAxis: makeAxis(pal, {
        name: 'Lap', nameLocation: 'middle', nameGap: 24, min: 1, max: maxLap, minInterval: 1,
        axisLabel: { color: pal.subtext, fontFamily: 'monospace', fontSize: 11, formatter: (v) => (Number.isInteger(v) ? String(v) : '') },
      }),
      yAxis: yPaceAxis(pal, fuelCorrectionEnabled ? 'Fuel-Corr Lap Time' : 'Raw Lap Time'),
      dataZoom: makeZoom(pal), series,
    }, true);
  }

  renderRaceTrace({ analysis, driversMap, theme }) {
    if (!this.traceChart) return;
    const pal = getThemePalette(theme);
    const maxLap = maxLapOf(analysis);
    const scAreas = buildScAreas(analysis.neutralized_laps, pal);
    const grouped = groupByDriver(analysis.laps || [], driversMap);
    const series = [];
    let hasMark = false;

    for (const { sorted, drv, color, isSec } of grouped) {
      const pts = [];
      const pits = [];
      for (const r of sorted) {
        if (r.race_trace_delta_s == null || !Number.isFinite(Number(r.race_trace_delta_s))) continue;
        const pt = { value: [Number(r.lap_number), Number(r.race_trace_delta_s)], meta: r };
        pts.push(pt);
        if (r.is_pit_in_lap) pits.push(pt);
      }
      const line = { name: drv.driver_code, type: 'line', data: pts, showSymbol: false, itemStyle: { color }, lineStyle: { color, width: 2.3, type: isSec ? 'dashed' : 'solid' }, emphasis: { focus: 'series' } };
      if (!hasMark && scAreas.length) { line.markArea = { silent: true, data: scAreas }; hasMark = true; }
      series.push(line);
      if (pits.length) series.push({ name: `${drv.driver_code} Pit`, type: 'scatter', data: pits, symbol: 'triangle', symbolSize: 10, itemStyle: { color, borderColor: '#fff', borderWidth: 1 }, tooltip: { show: false }, z: 6 });
    }

    this.traceChart.setOption({
      animationDuration: 260, grid: { left: 72, right: 20, top: 40, bottom: 58 },
      legend: makeLegend(pal, 72, 20, { data: grouped.map((g) => g.drv.driver_code) }),
      tooltip: makeTip(pal, 'axis', (ps) => {
        if (!Array.isArray(ps) || !ps.length) return '';
        const rows = ps.filter((p) => p.seriesType === 'line' && p.data?.meta).sort((a, b) => b.data.value[1] - a.data.value[1]);
        const out = [`<div style="${mono}font-weight:700;margin-bottom:4px;">Lap ${ps[0].axisValue} • Race Trace</div>`];
        for (const p of rows) {
          const m = p.data.meta;
          const pTag = m.is_pit_in_lap ? ' [PIT IN]' : m.is_pit_out_lap ? ' [PIT OUT]' : '';
          out.push(monoRow(`${p.marker}<strong>${escapeHtml(m.driver_code)}</strong>${pTag}`, formatSignedDelta(p.data.value[1], 2)));
        }
        return out.join('');
      }),
      xAxis: makeAxis(pal, {
        name: 'Lap', nameLocation: 'middle', nameGap: 24, min: 1, max: maxLap, minInterval: 1,
        axisLabel: { color: pal.subtext, fontFamily: 'monospace', fontSize: 11, formatter: (v) => (Number.isInteger(v) ? String(v) : '') },
      }),
      yAxis: makeAxis(pal, { scale: true, name: 'Delta vs Avg Pace (s) ↑ Ahead', nameLocation: 'middle', nameRotate: 90, nameGap: 50, axisLabel: { color: pal.subtext, fontFamily: 'monospace', fontSize: 11, formatter: (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(0)}s` } }),
      dataZoom: makeZoom(pal), series,
    }, true);
  }

  renderDegradation({ analysis, driversMap, fuelCorrectionEnabled, theme }) {
    if (!this.degChart) return;
    const pal = getThemePalette(theme);
    const yKey = fuelCorrectionEnabled ? 'lap_duration_fuel_corrected' : 'lap_duration';
    const codeMap = new Map(Array.from(driversMap.values()).map((d) => [d.driver_code, d]));
    const groups = new Map();

    for (const lap of (analysis.laps || []).filter((l) => l.is_clean)) {
      if (lap[yKey] == null || !Number.isFinite(Number(lap[yKey])) || lap.tyre_age == null) continue;
      const key = `${lap.driver_code}|${lap.stint_number}|${lap.compound}`;
      if (!groups.has(key)) groups.set(key, { driver_code: lap.driver_code, stint_number: Number(lap.stint_number), compound: lap.compound, points: [] });
      groups.get(key).points.push({ value: [Number(lap.tyre_age), Number(lap[yKey])], meta: lap });
    }

    const degLookup = new Map((analysis.degradation || []).map((d) => [`${d.driver_code}|${d.stint_number}|${d.compound}`, d]));
    const series = [];

    for (const [key, grp] of groups.entries()) {
      const drv = codeMap.get(grp.driver_code) || { team_colour: '#38bdf8', is_secondary_teammate: false };
      const color = normalizeHexColor(drv.team_colour);
      const comp = getCompoundMeta(grp.compound);
      const label = `${grp.driver_code} S${grp.stint_number} (${comp.short})`;
      series.push({ name: label, type: 'scatter', data: grp.points, symbolSize: 7.5, symbol: SYMS[(Math.max(1, grp.stint_number) - 1) % SYMS.length], itemStyle: { color, borderColor: comp.color, borderWidth: 1.4, opacity: 0.9 } });

      const m = degLookup.get(key);
      if (m) {
        const slope = fuelCorrectionEnabled ? m.deg_s_per_lap_fuel : m.deg_s_per_lap_raw;
        const icpt = fuelCorrectionEnabled ? m.intercept_s_fuel : m.intercept_s_raw;
        const r2 = fuelCorrectionEnabled ? m.r_squared_fuel : m.r_squared_raw;
        if ([slope, icpt, m.tyre_age_min, m.tyre_age_max].every((x) => Number.isFinite(Number(x)))) {
          const [x0, x1] = [Number(m.tyre_age_min), Number(m.tyre_age_max)];
          series.push({ name: `${label} OLS`, type: 'line', showSymbol: false, z: 4, data: [{ value: [x0, Number(icpt) + Number(slope) * x0], ols: { label, slope, r2 } }, { value: [x1, Number(icpt) + Number(slope) * x1], ols: { label, slope, r2 } }], lineStyle: { color, width: 2.3, type: drv.is_secondary_teammate ? 'dashed' : 'solid' } });
        }
      }
    }

    this.degChart.setOption({
      animationDuration: 260, grid: { left: 84, right: 18, top: 40, bottom: 42 },
      legend: makeLegend(pal, 84, 18, { data: series.filter((s) => s.type === 'scatter').map((s) => s.name) }),
      tooltip: makeTip(pal, 'item', (p) => {
        if (p.data?.ols) return `<div style="${mono}"><strong>${escapeHtml(p.data.ols.label)} OLS</strong><br/>Slope: <strong>${p.data.ols.slope > 0 ? '+' : ''}${Number(p.data.ols.slope).toFixed(3)} s/lap</strong> • R²: <strong>${Number(p.data.ols.r2).toFixed(3)}</strong></div>`;
        const m = p.data?.meta;
        if (!m) return '';
        const y = p.data.value[1];
        return `<div style="${mono}"><strong>${escapeHtml(m.driver_code)} • S${m.stint_number} (${getCompoundMeta(m.compound).label})</strong><br/>L${m.lap_number} • Age: <strong>${m.tyre_age}L</strong> • <strong>${formatLapTime(y)} (${y.toFixed(3)}s)</strong></div>`;
      }),
      xAxis: makeAxis(pal, { name: 'Tyre Age (Laps)', nameLocation: 'middle', nameGap: 25, min: 0, minInterval: 1 }),
      yAxis: yPaceAxis(pal, fuelCorrectionEnabled ? 'Fuel-Corr Pace' : 'Raw Pace'),
      series,
    }, true);
  }
}
