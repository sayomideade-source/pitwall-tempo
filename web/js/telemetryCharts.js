/**
 * PitWall Tempo — 7-Channel Synchronized Telemetry ECharts Manager
 * Linked via echarts.connect('telemetry') across 0%–100% normalized lap distance.
 */

import { formatSignedDelta, normalizeHexColor } from './state.js';
import { escapeHtml } from './strategyView.js';
import { TELEMETRY_CHANNELS, getThemePalette } from './charts.js';

function resolveLapSectorBounds(lap, telemetry) {
  const hasOwnBounds = lap !== null && typeof lap === 'object' && Object.prototype.hasOwnProperty.call(lap, 'sector_boundaries_pct') && lap.sector_boundaries_pct !== undefined;
  const candidates = hasOwnBounds ? [lap.sector_boundaries_pct] : [telemetry?.sector_boundaries_pct];
  for (const raw of candidates) {
    if (Array.isArray(raw) && raw.length === 2) {
      const b1 = Number(raw[0]);
      const b2 = Number(raw[1]);
      if (Number.isFinite(b1) && Number.isFinite(b2) && b1 > 0 && b1 < b2 && b2 < 100) {
        return [b1, b2];
      }
    }
  }
  return null;
}

function buildSectorMarkLines(laps, telemetry, lapColors, palette) {
  if (!Array.isArray(laps) || laps.length === 0) {
    return { marks: [], sectorStatus: 'none', availableCodes: [], missingCodes: [] };
  }
  const refLapId = telemetry?.reference_lap_id;
  const annotated = laps.map((lap) => ({
    code: lap.driver_code || '',
    isRef: lap.lap_id === refLapId,
    color: lapColors[lap.lap_id] || normalizeHexColor(lap.team_colour),
    lineType: lap.is_secondary_style ? 'dashed' : 'solid',
    bounds: resolveLapSectorBounds(lap, telemetry),
  }));
  const resolved = annotated.filter((r) => Array.isArray(r.bounds));
  const missing = annotated.filter((r) => !Array.isArray(r.bounds));
  const availableCodes = resolved.map((r) => r.code).filter(Boolean);
  const missingCodes = missing.map((r) => r.code).filter(Boolean);

  if (resolved.length === 0) {
    return { marks: [], sectorStatus: 'unavailable', availableCodes, missingCodes };
  }

  const sectorStatus = missing.length > 0 ? 'partial' : 'full';
  const refEntry = resolved.find((r) => r.isRef) || resolved[0];

  const marks = [];
  const tags = ['S2', 'S3'];
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    const vals = resolved.map((r) => r.bounds[i]);
    const spread = Math.max(...vals) - Math.min(...vals);

    if (resolved.length === 1 || spread <= 0.5) {
      const v = refEntry.bounds[i];
      marks.push({
        xAxis: v,
        lineStyle: { color: palette.gridBorder, type: 'dashed', width: 1 },
        label: {
          formatter: `${tag} ${v.toFixed(1)}%`,
          position: 'insideEndTop',
          rotate: 0,
          offset: [0, 14],
          color: palette.subtext,
          fontSize: 11,
          fontWeight: 600,
        },
      });
    } else {
      resolved.forEach((r, lapIdx) => {
        const v = r.bounds[i];
        marks.push({
          xAxis: v,
          lineStyle: { color: r.color, type: r.lineType, width: 1.2, opacity: 0.85 },
          label: {
            formatter: `${r.code ? `${r.code} ` : ''}${tag} ${v.toFixed(1)}%`,
            position: 'insideEndTop',
            rotate: 0,
            offset: [lapIdx % 2 === 0 ? -4 : 4, 14 + lapIdx * 15],
            color: r.color,
            fontSize: 10.5,
            fontWeight: 600,
          },
        });
      });
    }
  }
  return { marks, sectorStatus, availableCodes, missingCodes };
}

export class TelemetryChartsManager {
  constructor({ onHoverDistancePct } = {}) {
    this.charts = new Map();
    this.easySpeedChart = null;
    this.onHoverDistancePct = onHoverDistancePct;
    this._initialized = false;
  }

  init(theme = 'dark') {
    const echarts = window.echarts;
    if (!echarts) {
      for (const ch of TELEMETRY_CHANNELS) {
        const dom = document.getElementById(ch.elId);
        if (dom && !dom.dataset.cdnFallback) {
          dom.dataset.cdnFallback = '1';
          dom.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-secondary);font-size:12px;">Charts unavailable (chart library CDN blocked or failed to load).</div>';
        }
      }
      const easyDom = document.getElementById('easy-speed-chart');
      if (easyDom && !easyDom.dataset.cdnFallback) {
        easyDom.dataset.cdnFallback = '1';
        easyDom.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-secondary);font-size:12px;">Charts unavailable (chart library CDN blocked or failed to load).</div>';
      }
      return;
    }

    for (const ch of TELEMETRY_CHANNELS) {
      const dom = document.getElementById(ch.elId);
      if (!dom) continue;
      let inst = this.charts.get(ch.key);
      if (!inst || inst.isDisposed()) {
        inst = echarts.init(dom, null, { renderer: 'canvas' });
        inst.group = 'telemetry';
        inst.on('updateAxisPointer', (evt) => {
          const axesInfo = evt?.axesInfo;
          if (Array.isArray(axesInfo) && axesInfo.length > 0 && this.onHoverDistancePct) {
            const val = axesInfo[0]?.value;
            if (Number.isFinite(Number(val))) {
              this.onHoverDistancePct(Number(val));
            }
          }
        });
        this.charts.set(ch.key, inst);
      }
    }

    echarts.connect('telemetry');

    const easyDom = document.getElementById('easy-speed-chart');
    if (easyDom && (!this.easySpeedChart || this.easySpeedChart.isDisposed())) {
      this.easySpeedChart = echarts.init(easyDom, null, { renderer: 'canvas' });
      this.easySpeedChart.on('updateAxisPointer', (evt) => {
        const axesInfo = evt?.axesInfo;
        if (Array.isArray(axesInfo) && axesInfo.length > 0 && this.onHoverDistancePct) {
          const val = axesInfo[0]?.value;
          if (Number.isFinite(Number(val))) this.onHoverDistancePct(Number(val));
        }
      });
    }

    if (!this._initialized) {
      this._initialized = true;
      this.render({ telemetry: null, lapColors: {}, theme });
    }
  }

  resize() {
    for (const inst of this.charts.values()) {
      inst?.resize();
    }
    this.easySpeedChart?.resize();
  }

  highlightDistancePct(distancePct, telemetry) {
    const firstInst = this.charts.get('speed');
    if (!telemetry?.laps?.length) return;
    const gridLen = telemetry.laps[0]?.distance_pct?.length || 0;
    if (gridLen < 2) return;
    const idx = Math.min(
      gridLen - 1,
      Math.max(0, Math.round((Number(distancePct) / 100) * (gridLen - 1)))
    );
    firstInst?.dispatchAction({
      type: 'showTip',
      seriesIndex: 0,
      dataIndex: idx,
    });
    this.easySpeedChart?.dispatchAction({
      type: 'showTip',
      seriesIndex: 0,
      dataIndex: idx,
    });
  }

  render({ telemetry, lapColors = {}, theme = 'dark' }) {
    this.init(theme);
    const palette = getThemePalette(theme);
    const laps = telemetry?.laps || [];
    const {
      marks: sectorMarks,
      sectorStatus,
      availableCodes,
      missingCodes,
    } = buildSectorMarkLines(laps, telemetry, lapColors, palette);

    for (const ch of TELEMETRY_CHANNELS) {
      const inst = this.charts.get(ch.key);
      if (!inst) continue;

      const series = laps.map((lap) => {
        const rawArr = ch.key === 'delta' ? lap.delta_s : lap[ch.key];
        const distArr = lap.distance_pct || [];
        const color = lapColors[lap.lap_id] || normalizeHexColor(lap.team_colour);
        const data = [];
        const len = Math.min(distArr.length, Array.isArray(rawArr) ? rawArr.length : 0);
        for (let i = 0; i < len; i += 1) {
          data.push([Number(distArr[i]), Number(rawArr[i])]);
        }

        const s = {
          name: `${lap.driver_code} L${lap.lap_number}`,
          type: 'line',
          data,
          showSymbol: false,
          step: ch.step || false,
          itemStyle: { color },
          lineStyle: {
            color,
            width: 1.9,
            type: lap.is_secondary_style ? 'dashed' : 'solid',
          },
          emphasis: { focus: 'series' },
        };

        if (ch.key === 'drs') {
          s.areaStyle = { color, opacity: 0.14 };
        }

        if (ch.zeroLine && lap.lap_id === telemetry?.reference_lap_id) {
          s.markLine = {
            silent: true,
            symbol: 'none',
            data: [{
              yAxis: 0,
              lineStyle: { color: palette.zeroLine, type: 'dashed', width: 1 },
              label: { show: false },
            }],
          };
        }

        return s;
      });

      if (laps.length > 0 && series[0] && sectorMarks.length > 0) {
        const existingData = series[0].markLine?.data || [];
        series[0].markLine = {
          silent: true,
          symbol: 'none',
          data: [...existingData, ...sectorMarks],
        };
      }

      const showXAxis = Boolean(ch.isBottom || ch.key === 'speed');
      const bottomPad = ch.isBottom ? 46 : ch.key === 'speed' ? 28 : 18;

      const hasAnyDrs = ch.key === 'drs' && laps.some((l) => (l.drs || []).some((v) => Number(v) >= 1));
      const graphicItems = [];
      if (laps.length > 0) {
        graphicItems.push({
          type: 'text',
          left: 'center',
          top: 'middle',
          silent: true,
          style: {
            text: 'PITWALL TEMPO',
            fill: palette.muted,
            opacity: 0.14,
            font: '700 18px sans-serif',
          },
        });
        if (ch.key === 'speed' && sectorStatus === 'unavailable') {
          graphicItems.push({
            type: 'text',
            right: 24,
            top: 8,
            silent: true,
            style: {
              text: 'Sector splits unavailable',
              fill: palette.subtext,
              font: '600 10.5px monospace',
            },
          });
        } else if (ch.key === 'speed' && sectorStatus === 'partial') {
          const availTxt = availableCodes.length ? availableCodes.join(', ') : 'reference';
          const missTxt = missingCodes.length ? `; unavailable: ${missingCodes.join(', ')}` : '';
          graphicItems.push({
            type: 'text',
            right: 24,
            top: 8,
            silent: true,
            style: {
              text: `Sector splits: partial (${availTxt}${missTxt})`,
              fill: palette.subtext,
              font: '600 10.5px monospace',
            },
          });
        }
        if (ch.key === 'drs' && !hasAnyDrs) {
          graphicItems.push({
            type: 'text',
            right: 24,
            top: 8,
            silent: true,
            style: {
              text: 'No DRS activation on selected laps (clean air)',
              fill: palette.subtext,
              font: '600 10.5px monospace',
            },
          });
        }
      }

      const option = {
          animation: false,
          graphic: graphicItems,
          grid: { left: 66, right: 18, top: 20, bottom: bottomPad },
          tooltip: {
            trigger: 'axis',
            backgroundColor: palette.tooltipBg,
            borderColor: palette.tooltipBorder,
            textStyle: { color: palette.text, fontSize: 11 },
            axisPointer: {
              type: 'line',
              lineStyle: { color: '#06b6d4', width: 1, type: 'dashed' },
            },
            formatter: (params) => {
              if (!Array.isArray(params) || params.length === 0) return '';
              const pct = Number(params[0].axisValue).toFixed(1);
              const lines = [
                `<div style="font-family:monospace;font-weight:700;margin-bottom:2px;">${ch.label} @ ${pct}%</div>`,
              ];
              for (const p of params) {
                const rawVal = p.data?.[1];
                let formatted = '—';
                if (Number.isFinite(rawVal)) {
                  if (ch.binary) formatted = rawVal >= 1 ? 'ON' : 'OFF';
                  else if (ch.key === 'delta') formatted = formatSignedDelta(rawVal, 3);
                  else formatted = `${rawVal.toFixed(ch.decimals ?? 0)}${ch.unit ? ` ${ch.unit}` : ''}`;
                }
                lines.push(
                  `<div style="display:flex;justify-content:space-between;gap:12px;font-family:monospace;">` +
                    `<span>${p.marker}${escapeHtml(p.seriesName)}</span><strong>${formatted}</strong></div>`
                );
              }
              return lines.join('');
            },
          },
          xAxis: {
            type: 'value',
            min: 0,
            max: 100,
            interval: showXAxis ? 25 : undefined,
            name: ch.isBottom ? 'Lap Distance (%)' : '',
            nameLocation: 'middle',
            nameGap: 20,
            axisLabel: {
              show: showXAxis,
              color: palette.subtext,
              fontFamily: 'monospace',
              fontSize: 10.5,
              formatter: (v) => `${v}%`,
            },
            nameTextStyle: { color: palette.muted, fontSize: 10.5 },
            axisTick: { show: showXAxis },
            axisLine: { lineStyle: { color: palette.gridBorder } },
            splitLine: { lineStyle: { color: palette.splitLine } },
          },
          yAxis: {
            type: 'value',
            name: '',
            scale: Boolean(ch.scale),
            min: ch.min,
            max: ch.max,
            interval: ch.interval,
            splitNumber: ch.binary ? 1 : undefined,
            axisLabel: {
              color: palette.subtext,
              fontFamily: 'monospace',
              fontSize: 10.5,
              formatter: (v) => {
                if (ch.binary) return v === 1 ? 'ON' : v === 0 ? 'OFF' : '';
                if (ch.key === 'delta') return `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}s`;
                return String(Math.round(v * 100) / 100);
              },
            },
            axisLine: { lineStyle: { color: palette.gridBorder } },
            splitLine: { lineStyle: { color: palette.splitLine } },
          },
          dataZoom: ch.isBottom
            ? [
                { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
                {
                  type: 'slider',
                  xAxisIndex: 0,
                  filterMode: 'none',
                  height: 15,
                  bottom: 3,
                  borderColor: palette.gridBorder,
                  fillerColor: palette.zoomFill,
                  textStyle: { color: palette.muted, fontSize: 9.5 },
                },
              ]
            : [{ type: 'inside', xAxisIndex: 0, filterMode: 'none' }],
          series,
      };
      inst.setOption(option, true);
      if (ch.key === 'speed' && this.easySpeedChart) {
        const easyOption = {
          ...option,
          grid: { ...option.grid, bottom: 38 },
          xAxis: { ...option.xAxis, name: 'Lap Distance (%)', nameGap: 22, nameTextStyle: { color: palette.subtext, fontSize: 11 } },
        };
        this.easySpeedChart.setOption(easyOption, true);
      }
    }
  }
}
