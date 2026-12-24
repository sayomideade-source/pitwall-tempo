/**
 * PitWall Tempo — Sim View Controller (Overhead Replay Edition)
 * Three.js overhead angled comparison replay for Lap-by-Lap and Fastest-Clean modes.
 * Follows DESIGN.md Ferrari tokens (#181818, #da291c) and Iris Xe caps (pixelRatio <= 1.5, no shadows).
 */
import { store, getCompoundMeta } from './state.js';
import { odometerUpdate } from './microInteractions.js';
import {
  fetchLapReplay,
  buildLapReplaySession,
  buildFastestCleanSession,
  computeRaceClockOffsets,
  sampleDriverAtTime,
} from './simReplay.js';

const WORLD_SPAN = 1400;
const TRACK_HALF_W = 4.6;
const RUNOFF_HALF_W = 15.5;
const CURVE_SAMPLES = 720;
const CAM_FOV = 48;
const MAX_BOTH_FRAME_SPAN = 340;
const TRAIL_WINDOW_SEC = 7.5;
const TRAIL_SEGMENTS = 72;

function formatLapTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

function createF1CarMesh(THREE, hexColor, isSecondCar) {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshPhongMaterial({
    color: hexColor,
    emissive: hexColor,
    emissiveIntensity: 0.18,
    shininess: 46,
    specular: 0x444444,
  });
  const carbonMat = new THREE.MeshPhongMaterial({
    color: 0x121418,
    shininess: 22,
    specular: 0x222222,
  });
  const tyreMat = new THREE.MeshLambertMaterial({ color: 0x090a0d });
  const rimMat = new THREE.MeshPhongMaterial({ color: 0xd1d5db, shininess: 60 });
  const helmetMat = new THREE.MeshPhongMaterial({
    color: 0xf8fafc,
    emissive: 0x94a3b8,
    emissiveIntensity: 0.15,
  });
  const tCamMat = new THREE.MeshBasicMaterial({
    color: isSecondCar ? 0xfacc15 : 0x18181b,
  });
  const rainLightMat = new THREE.MeshBasicMaterial({ color: 0xff1e1e });

  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    group.add(m);
    return m;
  };

  // Soft blob shadow under the car (no shadow maps)
  const shadowGeo = new THREE.CircleGeometry(1, 16);
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });
  const shadow = add(shadowGeo, shadowMat, 0, -0.01, 0, -Math.PI / 2, 0, 0);
  shadow.scale.set(1.25, 2.8, 1);

  // Floor / plank
  add(new THREE.BoxGeometry(1.58, 0.07, 4.10), carbonMat, 0, 0.14, -0.05);

  // Main monocoque & tapered nose (+Z is forward)
  add(new THREE.BoxGeometry(0.68, 0.36, 1.85), bodyMat, 0, 0.36, 0.15);
  add(new THREE.CylinderGeometry(0.11, 0.32, 1.85, 8), bodyMat, 0, 0.29, 1.75, Math.PI / 2, 0, 0);

  // Sidepods
  add(new THREE.BoxGeometry(0.42, 0.30, 0.50), bodyMat, -0.47, 0.33, 0.34, 0, 0.05, 0);
  add(new THREE.BoxGeometry(0.42, 0.30, 0.50), bodyMat, 0.47, 0.33, 0.34, 0, -0.05, 0);
  add(new THREE.CylinderGeometry(0.13, 0.25, 1.55, 8), bodyMat, -0.40, 0.31, -0.58, Math.PI / 2, 0.14, 0);
  add(new THREE.CylinderGeometry(0.13, 0.25, 1.55, 8), bodyMat, 0.40, 0.31, -0.58, Math.PI / 2, -0.14, 0);

  // Engine cover, shark fin & F1 T-cam identifier
  add(new THREE.CylinderGeometry(0.11, 0.27, 1.65, 8), bodyMat, 0, 0.49, -1.15, Math.PI / 2, 0, 0);
  add(new THREE.BoxGeometry(0.05, 0.36, 1.15), bodyMat, 0, 0.70, -1.25);
  add(new THREE.BoxGeometry(0.36, 0.07, 0.10), tCamMat, 0, 0.86, -0.35);

  // Airbox intake & cockpit
  add(new THREE.BoxGeometry(0.28, 0.22, 0.36), carbonMat, 0, 0.67, -0.35);
  add(new THREE.BoxGeometry(0.46, 0.12, 0.72), carbonMat, 0, 0.50, 0.22);

  // Helmet & halo
  add(new THREE.SphereGeometry(0.17, 10, 8), helmetMat, 0, 0.60, 0.12);
  add(new THREE.TorusGeometry(0.25, 0.038, 6, 14, Math.PI), carbonMat, 0, 0.64, 0.22, Math.PI / 2, 0, 0);
  add(new THREE.BoxGeometry(0.055, 0.055, 0.42), carbonMat, 0, 0.64, 0.46);

  // Front wing & endplates
  add(new THREE.BoxGeometry(2.20, 0.06, 0.54), bodyMat, 0, 0.16, 2.48);
  add(new THREE.BoxGeometry(0.06, 0.24, 0.62), carbonMat, -1.08, 0.24, 2.45);
  add(new THREE.BoxGeometry(0.06, 0.24, 0.62), carbonMat, 1.08, 0.24, 2.45);

  // Rear wing
  add(new THREE.BoxGeometry(1.38, 0.06, 0.36), bodyMat, 0, 0.94, -2.24, -0.14, 0, 0);
  add(new THREE.BoxGeometry(1.34, 0.045, 0.20), carbonMat, 0, 1.02, -2.36, -0.32, 0, 0);
  add(new THREE.BoxGeometry(0.045, 0.38, 0.14), carbonMat, -0.18, 0.74, -2.18);
  add(new THREE.BoxGeometry(0.045, 0.38, 0.14), carbonMat, 0.18, 0.74, -2.18);
  add(new THREE.BoxGeometry(0.045, 0.60, 0.48), bodyMat, -0.68, 0.72, -2.28);
  add(new THREE.BoxGeometry(0.045, 0.60, 0.48), bodyMat, 0.68, 0.72, -2.28);
  add(new THREE.BoxGeometry(0.09, 0.10, 0.07), rainLightMat, 0, 0.37, -2.42);

  // Tyres
  const addWheel = (x, z, radius, width) => {
    add(new THREE.CylinderGeometry(radius, radius, width, 16), tyreMat, x, radius, z, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(radius * 0.52, radius * 0.52, width + 0.025, 12), rimMat, x, radius, z, 0, 0, Math.PI / 2);
  };
  addWheel(-0.92, 1.55, 0.36, 0.32);
  addWheel(0.92, 1.55, 0.36, 0.32);
  addWheel(-0.96, -1.55, 0.40, 0.46);
  addWheel(0.96, -1.55, 0.40, 0.46);

  return group;
}

function createTrailRibbon(THREE, hexColor) {
  const vertCount = TRAIL_SEGMENTS * 2;
  const positions = new Float32Array(vertCount * 3);
  const alphas = new Float32Array(vertCount);
  const indices = [];
  for (let i = 0; i < TRAIL_SEGMENTS - 1; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  geo.setIndex(indices);

  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(hexColor) } },
    vertexShader: `
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4(uColor, vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

function buildRibbonGeometry(THREE, points, tangents, halfWidth, yOffset, centerShift = 0) {
  const n = points.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const indices = [];

  for (let i = 0; i <= n; i += 1) {
    const idx = i % n;
    const p = points[idx];
    const t = tangents[idx];
    const nx = -t.z;
    const nz = t.x;
    const cx = p.x + nx * centerShift;
    const cz = p.z + nz * centerShift;

    const base = i * 6;
    positions[base] = cx - nx * halfWidth;
    positions[base + 1] = yOffset;
    positions[base + 2] = cz - nz * halfWidth;
    positions[base + 3] = cx + nx * halfWidth;
    positions[base + 4] = yOffset;
    positions[base + 5] = cz + nz * halfWidth;

    if (i < n) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildKerbGeometry(THREE, points, tangents, halfWidth) {
  const n = points.length;
  const posList = [];
  const colList = [];
  const idxList = [];
  const kerbWidth = 0.42;
  const subStripes = 4;

  let vCount = 0;
  for (let i = 0; i < n; i += 1) {
    const iPrev = (i - 4 + n) % n;
    const iNext = (i + 4) % n;
    const t0 = tangents[iPrev];
    const t1 = tangents[iNext];
    const crossY = t0.x * t1.z - t0.z * t1.x;
    if (Math.abs(crossY) < 0.075) continue;

    const side = crossY > 0 ? 1 : -1;
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    const tn0 = tangents[i];
    const tn1 = tangents[(i + 1) % n];

    const nx0 = -tn0.z * side;
    const nz0 = tn0.x * side;
    const nx1 = -tn1.z * side;
    const nz1 = tn1.x * side;

    const innerOff = halfWidth - 0.04;
    const outerOff = halfWidth + kerbWidth;

    for (let s = 0; s < subStripes; s += 1) {
      const f0 = s / subStripes;
      const f1 = (s + 1) / subStripes;

      const ax = p0.x + (p1.x - p0.x) * f0;
      const az = p0.z + (p1.z - p0.z) * f0;
      const bx = p0.x + (p1.x - p0.x) * f1;
      const bz = p0.z + (p1.z - p0.z) * f1;

      const anx = nx0 + (nx1 - nx0) * f0;
      const anz = nz0 + (nz1 - nz0) * f0;
      const bnx = nx0 + (nx1 - nx0) * f1;
      const bnz = nz0 + (nz1 - nz0) * f1;

      posList.push(
        ax + anx * innerOff, 0.03, az + anz * innerOff,
        ax + anx * outerOff, 0.03, az + anz * outerOff,
        bx + bnx * innerOff, 0.03, bz + bnz * innerOff,
        bx + bnx * outerOff, 0.03, bz + bnz * outerOff,
      );

      const isRed = (i * subStripes + s) % 2 === 0;
      const r = isRed ? 0.855 : 0.97;
      const g = isRed ? 0.161 : 0.98;
      const b = isRed ? 0.110 : 0.99;
      for (let k = 0; k < 4; k += 1) colList.push(r, g, b);

      idxList.push(vCount, vCount + 1, vCount + 2, vCount + 1, vCount + 3, vCount + 2);
      vCount += 4;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colList, 3));
  geo.setIndex(idxList);
  geo.computeVertexNormals();
  return geo;
}

function buildStartFinishMesh(THREE, p0, t0, halfWidth) {
  const nx = -t0.z;
  const nz = t0.x;
  const cols = 10;
  const rows = 2;
  const stripLen = 1.6;
  const posList = [];
  const colList = [];
  const idxList = [];
  let v = 0;

  for (let r = 0; r < rows; r += 1) {
    const z0 = (r / rows - 0.5) * stripLen;
    const z1 = ((r + 1) / rows - 0.5) * stripLen;
    for (let c = 0; c < cols; c += 1) {
      const w0 = -halfWidth + (c / cols) * (halfWidth * 2);
      const w1 = -halfWidth + ((c + 1) / cols) * (halfWidth * 2);
      for (const [w, f] of [[w0, z0], [w1, z0], [w0, z1], [w1, z1]]) {
        posList.push(p0.x + nx * w + t0.x * f, 0.035, p0.z + nz * w + t0.z * f);
      }
      const val = (r + c) % 2 === 0 ? 0.96 : 0.08;
      for (let k = 0; k < 4; k += 1) colList.push(val, val, val);
      idxList.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      v += 4;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colList, 3));
  geo.setIndex(idxList);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  );
  mesh.frustumCulled = false;
  return mesh;
}

export class SimViewController {
  constructor() {
    this.workspace = document.getElementById('sim-workspace');
    this.canvas = document.getElementById('sim-track-canvas');
    this.canvasWrap = document.getElementById('sim-canvas-wrap');
    this.fallbackEl = document.getElementById('sim-webgl-fallback');
    this.emptyOverlayEl = document.getElementById('sim-empty-overlay');
    this.subtitleEl = document.getElementById('sim-subtitle');
    this.lapReadout = document.getElementById('sim-lap-readout');
    this.gapReadout = document.getElementById('sim-gap-readout');
    this.tagEls = [
      document.getElementById('sim-tag-car1'),
      document.getElementById('sim-tag-car2'),
    ];
    this.carEls = [1, 2].map((idx) => ({
      card: document.getElementById(`sim-car${idx}-card`),
      dot: document.getElementById(`sim-car${idx}-dot`),
      name: document.getElementById(`sim-car${idx}-name`),
      sector: document.getElementById(`sim-car${idx}-sector`),
      speed: document.getElementById(`sim-car${idx}-speed`),
      gear: document.getElementById(`sim-car${idx}-gear`),
      rpm: document.getElementById(`sim-car${idx}-rpm`),
      throttleVal: document.getElementById(`sim-car${idx}-throttle-val`),
      throttleBar: document.getElementById(`sim-car${idx}-throttle-bar`),
      brake: document.getElementById(`sim-car${idx}-brake`),
      drs: document.getElementById(`sim-car${idx}-drs`),
    }));

    this.replayMode = 'lap'; // 'lap' | 'fastest'
    this.syncMode = 'race'; // 'race' | 'ghost'
    this.selectedLap = 1;
    this.totalLaps = 1;
    this.cameraMode = 'both'; // 'both' | 'car1' | 'car2' | 'overview'
    this.speed = 1;
    this.playing = false;
    this.elapsedSec = 0;

    this._session = null;
    this._fetchAbort = null;
    this._loadingLap = false;
    this._fetchError = null;
    this._lastDriversKey = '';
    this._worldTransform = null;
    this._trackKey = '';
    this._carKey = '';
    this._carMeshes = [null, null];
    this._trailMeshes = [null, null];
    this._camLookTarget = null;
    this._camDirSmooth = null;
    this._camSnapNext = true;
    this._rafId = null;
    this._lastTs = null;
    this._webglReady = false;

    this._injectStylesAndDom();
    this._initThree();
    this._bindEvents();
    store.subscribe((s, prev) => {
      if (
        s.selectedDrivers !== prev?.selectedDrivers ||
        s.sessionKey !== prev?.sessionKey ||
        s.analysis !== prev?.analysis
      ) {
        this.syncFromStore();
      }
    });
    this.syncFromStore();
  }

  _injectStylesAndDom() {
    if (!this.workspace) return;
    if (!document.getElementById('sim-rework-styles')) {
      const style = document.createElement('style');
      style.id = 'sim-rework-styles';
      style.textContent = `
        #sim-workspace .sim-panel { background: #181818; border-color: #303030; }
        #sim-workspace .panel-header { flex-wrap: wrap; gap: 10px; }
        #sim-workspace .sim-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        #sim-workspace .sim-seg-group { display: inline-flex; gap: 2px; background: #181818; border: 1px solid #303030; border-radius: 3px; padding: 2px; }
        #sim-workspace .sim-seg-btn { background: transparent; border: 1px solid transparent; color: #b0b0b0; border-radius: 2px; padding: 4px 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; cursor: pointer; }
        #sim-workspace .sim-seg-btn.active { background: #da291c; border-color: #da291c; color: #ffffff; }
        #sim-workspace .sim-lap-wrap { display: inline-flex; align-items: center; gap: 4px; background: #222222; border: 1px solid #303030; border-radius: 3px; padding: 2px 4px; }
        #sim-workspace .sim-lap-select { background: #181818; color: #ffffff; border: 1px solid #303030; border-radius: 2px; font-family: var(--font-mono); font-size: 11px; font-weight: 700; padding: 3px 6px; }
        #sim-workspace button:disabled,
        #sim-workspace button.active:disabled,
        #sim-workspace select:disabled,
        #sim-workspace input:disabled {
          background: #262626 !important;
          border-color: #383838 !important;
          color: #767676 !important;
          opacity: 0.65 !important;
          cursor: not-allowed !important;
          pointer-events: none !important;
        }
        #sim-workspace .sim-scrubber-bar { display: flex; align-items: center; gap: 10px; margin-top: 8px; padding: 8px 10px; background: #222222; border: 1px solid #303030; border-radius: 4px; }
        #sim-workspace .sim-scrubber-input { flex: 1; accent-color: #da291c; cursor: pointer; height: 5px; }
        #sim-workspace .sim-scrubber-time { font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: #b0b0b0; min-width: 92px; text-align: right; font-variant-numeric: tabular-nums; }
        #sim-workspace .sim-flags-banner { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; min-height: 22px; }
        #sim-workspace .sim-status-pill { font-family: var(--font-mono); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; padding: 2px 7px; border-radius: 2px; border: 1px solid #444444; background: #222222; color: #b0b0b0; }
        #sim-workspace .sim-status-pill.flag-pit { border-color: #38bdf8; color: #7dd3fc; background: rgba(56, 189, 248, 0.14); }
        #sim-workspace .sim-status-pill.flag-sc { border-color: #eab308; color: #fde047; background: rgba(234, 179, 8, 0.16); }
        #sim-workspace .sim-status-pill.flag-vsc { border-color: #f97316; color: #fdba74; background: rgba(249, 115, 22, 0.16); }
        #sim-workspace .sim-status-pill.flag-del { border-color: #da291c; color: #fca5a5; background: rgba(218, 41, 28, 0.18); }
        #sim-workspace .sim-status-pill.flag-miss { border-color: #da291c; color: #ffffff; background: #da291c; }
        #sim-workspace .sim-offscreen-pill { position: absolute; z-index: 6; pointer-events: none; font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: #ffffff; background: rgba(24, 24, 24, 0.92); border: 1.5px solid var(--tag-color, #22d3ee); border-radius: 3px; padding: 3px 8px; white-space: nowrap; }
        #sim-workspace .sim-offscreen-pill.hidden { display: none; }
        #sim-workspace .sim-tyre-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-family: var(--font-mono); font-size: 11px; color: #b0b0b0; padding-top: 2px; border-top: 1px solid #303030; }
        #sim-workspace .sim-driver-card { border-radius: 4px; }
        #sim-workspace .sim-stat-card { border-radius: 4px; }
        #sim-workspace .sim-canvas-wrap { border-radius: 4px; background: #121316; }
      `;
      this.workspace.prepend(style);
    }

    const controlsEl = this.workspace.querySelector('.sim-controls');
    if (controlsEl) {
      controlsEl.innerHTML = `
        <div class="sim-seg-group" role="group" aria-label="Replay Mode">
          <button type="button" class="sim-seg-btn active" data-sim-mode="lap">Lap-by-Lap</button>
          <button type="button" class="sim-seg-btn" data-sim-mode="fastest">Fastest Clean</button>
        </div>
        <div class="sim-lap-wrap" id="sim-lap-wrap">
          <button type="button" class="btn btn-ghost btn-sm" id="sim-lap-prev" aria-label="Previous Lap">◀</button>
          <select class="sim-lap-select" id="sim-lap-select" aria-label="Select Lap"></select>
          <button type="button" class="btn btn-ghost btn-sm" id="sim-lap-next" aria-label="Next Lap">▶</button>
        </div>
        <div class="sim-seg-group" role="group" aria-label="Sync Mode">
          <button type="button" class="sim-seg-btn active" data-sim-sync="race">Race Clock</button>
          <button type="button" class="sim-seg-btn" data-sim-sync="ghost">Ghost Start</button>
        </div>
        <div class="sim-cam-group" role="group" aria-label="Camera Mode" style="flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm sim-cam-btn active" id="sim-cam-both" data-sim-cam="both">Follow Both</button>
          <button type="button" class="btn btn-secondary btn-sm sim-cam-btn" id="sim-cam-car1" data-sim-cam="car1">Car 1</button>
          <button type="button" class="btn btn-secondary btn-sm sim-cam-btn" id="sim-cam-car2" data-sim-cam="car2">Car 2</button>
          <button type="button" class="btn btn-secondary btn-sm sim-cam-btn" id="sim-cam-overview" data-sim-cam="overview">Overview</button>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="sim-play-btn">Play</button>
        <div class="sim-speed-group" role="group" aria-label="Simulation Speed">
          <button type="button" class="btn btn-secondary btn-sm sim-speed-btn active" data-sim-speed="1">1x</button>
          <button type="button" class="btn btn-secondary btn-sm sim-speed-btn" data-sim-speed="4">4x</button>
          <button type="button" class="btn btn-secondary btn-sm sim-speed-btn" data-sim-speed="8">8x</button>
          <button type="button" class="btn btn-secondary btn-sm sim-speed-btn" data-sim-speed="16">16x</button>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="sim-reset-btn">Restart</button>
        <button type="button" class="btn btn-secondary btn-sm" id="sim-theatre-btn" title="Expand simulation to theatre mode">Theatre</button>
      `;
    }

    this.playBtn = document.getElementById('sim-play-btn');
    this.resetBtn = document.getElementById('sim-reset-btn');
    this.speedBtns = Array.from(this.workspace.querySelectorAll('.sim-speed-btn'));
    this.camBtns = Array.from(this.workspace.querySelectorAll('.sim-cam-btn'));
    this.modeBtns = Array.from(this.workspace.querySelectorAll('[data-sim-mode]'));
    this.syncBtns = Array.from(this.workspace.querySelectorAll('[data-sim-sync]'));
    this.camCar1Btn = document.getElementById('sim-cam-car1');
    this.camCar2Btn = document.getElementById('sim-cam-car2');
    this.lapWrap = document.getElementById('sim-lap-wrap');
    this.lapSelect = document.getElementById('sim-lap-select');
    this.lapPrevBtn = document.getElementById('sim-lap-prev');
    this.lapNextBtn = document.getElementById('sim-lap-next');

    // Add flags banner + scrubber bar inside sim-panel
    const layoutEl = this.workspace.querySelector('.sim-layout');
    if (layoutEl && !document.getElementById('sim-flags-banner')) {
      this.flagsBannerEl = document.createElement('div');
      this.flagsBannerEl.id = 'sim-flags-banner';
      this.flagsBannerEl.className = 'sim-flags-banner';
      layoutEl.parentNode.insertBefore(this.flagsBannerEl, layoutEl);
    } else {
      this.flagsBannerEl = document.getElementById('sim-flags-banner');
    }

    if (this.canvasWrap && !document.getElementById('sim-scrubber-bar')) {
      const colWrap = document.createElement('div');
      colWrap.style.cssText = 'display:flex;flex-direction:column;min-width:0;';
      this.canvasWrap.parentNode.insertBefore(colWrap, this.canvasWrap);
      colWrap.appendChild(this.canvasWrap);

      const scrubBar = document.createElement('div');
      scrubBar.id = 'sim-scrubber-bar';
      scrubBar.className = 'sim-scrubber-bar';
      scrubBar.innerHTML = `
        <input type="range" class="sim-scrubber-input" id="sim-scrubber" min="0" max="1000" value="0" aria-label="Replay Timeline Scrubber" />
        <span class="sim-scrubber-time" id="sim-scrubber-time">0:00.0 / 0:00.0</span>
      `;
      colWrap.appendChild(scrubBar);
    }
    this.scrubberEl = document.getElementById('sim-scrubber');
    this.scrubberTimeEl = document.getElementById('sim-scrubber-time');
    this.theatreBtn = document.getElementById('sim-theatre-btn');

    if (this.canvasWrap && !document.getElementById('sim-theatre-hud')) {
      const hud = document.createElement('div');
      hud.id = 'sim-theatre-hud';
      hud.className = 'sim-theatre-hud hidden';
      hud.innerHTML = `
        <div class="sim-theatre-left">
          <span class="sim-theatre-lap" id="sim-theatre-lap">LAP —</span>
          <span class="sim-theatre-drivers" id="sim-theatre-drivers">— vs —</span>
          <span class="sim-theatre-gap" id="sim-theatre-gap">+0.000s</span>
        </div>
        <div class="sim-theatre-actions">
          <button type="button" class="btn btn-primary btn-sm" id="sim-th-play">Play</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sim-th-speed">1x</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sim-th-sync">Race Clock</button>
          <button type="button" class="btn btn-ghost btn-sm" id="sim-th-exit" aria-label="Exit theatre mode">Exit</button>
        </div>
      `;
      this.canvasWrap.appendChild(hud);
      const thStyle = document.createElement('style');
      thStyle.textContent = `
        #sim-canvas-wrap.is-theatre, #sim-canvas-wrap:fullscreen {
          position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 9999;
          border-radius: 0; margin: 0; max-width: none; max-height: none;
        }
        .sim-theatre-hud {
          position: absolute; top: 12px; left: 12px; right: 12px; z-index: 25;
          display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
          padding: 8px 12px; border-radius: 8px;
          background: rgba(24, 24, 24, 0.88); border: 1px solid #303030; color: #fff;
          backdrop-filter: blur(6px);
        }
        .sim-theatre-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-family: var(--font-mono); font-size: 12px; }
        .sim-theatre-lap { font-weight: 800; color: #da291c; }
        .sim-theatre-gap { font-weight: 700; color: #22d3ee; }
        .sim-theatre-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      `;
      this.workspace.appendChild(thStyle);
    }
    this.theatreHudEl = document.getElementById('sim-theatre-hud');
    this.thLapEl = document.getElementById('sim-theatre-lap');
    this.thDriversEl = document.getElementById('sim-theatre-drivers');
    this.thGapEl = document.getElementById('sim-theatre-gap');
    this.thPlayBtn = document.getElementById('sim-th-play');
    this.thSpeedBtn = document.getElementById('sim-th-speed');
    this.thSyncBtn = document.getElementById('sim-th-sync');
    this.thExitBtn = document.getElementById('sim-th-exit');
    this.isTheatre = false;

    // Off-screen indicators inside canvasWrap
    if (this.canvasWrap && !document.getElementById('sim-offscreen-1')) {
      this.offscreenEls = [0, 1].map((i) => {
        const el = document.createElement('div');
        el.id = `sim-offscreen-${i + 1}`;
        el.className = 'sim-offscreen-pill hidden';
        this.canvasWrap.appendChild(el);
        return el;
      });
    } else {
      this.offscreenEls = [
        document.getElementById('sim-offscreen-1'),
        document.getElementById('sim-offscreen-2'),
      ];
    }

    // Add compound/tyre age + lap time row to each driver card
    this.carEls.forEach((els, idx) => {
      if (!els?.card || document.getElementById(`sim-car${idx + 1}-tyre-row`)) return;
      const row = document.createElement('div');
      row.id = `sim-car${idx + 1}-tyre-row`;
      row.className = 'sim-tyre-row';
      row.innerHTML = `
        <span id="sim-car${idx + 1}-compound">—</span>
        <span id="sim-car${idx + 1}-laptime">—</span>
      `;
      els.card.appendChild(row);
      els.compound = document.getElementById(`sim-car${idx + 1}-compound`);
      els.lapTimeEl = document.getElementById(`sim-car${idx + 1}-laptime`);
    });
  }

  _initThree() {
    const THREE = window.THREE;
    if (!THREE || !this.canvas) {
      this._showFallback();
      return;
    }
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch {
      this._showFallback();
      return;
    }
    if (!this.renderer?.getContext()) {
      this._showFallback();
      return;
    }

    this._webglReady = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x161b22);
    this.scene.fog = null;

    this.camera = new THREE.PerspectiveCamera(CAM_FOV, 16 / 9, 2.0, 4500);
    this._camLookTarget = new THREE.Vector3();
    this._camDirSmooth = new THREE.Vector3(0, 0, 1);
    this._camDistSmooth = 64;

    this.scene.add(new THREE.HemisphereLight(0xe2e8f0, 0x18181b, 0.85));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
    keyLight.position.set(160, 320, 140);
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.4);
    fillLight.position.set(-140, 180, -140);
    this.scene.add(fillLight);

    // Ground plane well below track/runoff to prevent any Z-fighting
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(12000, 12000),
      new THREE.MeshLambertMaterial({ color: 0x161b22 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.35;
    this.scene.add(ground);

    this._trackGroup = new THREE.Group();
    this.scene.add(this._trackGroup);
    this._trailsGroup = new THREE.Group();
    this.scene.add(this._trailsGroup);
    this._carsGroup = new THREE.Group();
    this.scene.add(this._carsGroup);
  }

  _showFallback() {
    this._webglReady = false;
    this.fallbackEl?.classList.remove('hidden');
  }

  _bindEvents() {
    this.playBtn?.addEventListener('click', () => {
      if (this.playing) this.pause();
      else this.play();
    });
    this.resetBtn?.addEventListener('click', () => this.reset());

    for (const btn of this.speedBtns) {
      btn.addEventListener('click', () => this.setSpeed(Number(btn.dataset.simSpeed)));
    }
    for (const btn of this.camBtns) {
      btn.addEventListener('click', () => this.setCameraMode(btn.dataset.simCam));
    }
    for (const btn of this.modeBtns) {
      btn.addEventListener('click', () => this.setReplayMode(btn.dataset.simMode));
    }
    for (const btn of this.syncBtns) {
      btn.addEventListener('click', () => this.setSyncMode(btn.dataset.simSync));
    }

    this.lapSelect?.addEventListener('change', () => {
      this.setLap(Number(this.lapSelect.value));
    });
    this.lapPrevBtn?.addEventListener('click', () => this.setLap(this.selectedLap - 1));
    this.lapNextBtn?.addEventListener('click', () => this.setLap(this.selectedLap + 1));

    this.scrubberEl?.addEventListener('input', () => {
      if (!this._session) return;
      this.pause();
      const frac = Number(this.scrubberEl.value) / 1000;
      const maxTime = this._getSimDuration();
      this.elapsedSec = frac * maxTime;
      this.draw(0);
    });

    this.theatreBtn?.addEventListener('click', () => this.toggleTheatreMode());
    this.thExitBtn?.addEventListener('click', () => this.toggleTheatreMode(false));
    this.thPlayBtn?.addEventListener('click', () => {
      if (this.playing) this.pause();
      else this.play();
    });
    this.thSpeedBtn?.addEventListener('click', () => {
      const order = [1, 4, 8, 16];
      const next = order[(order.indexOf(this.speed) + 1) % order.length];
      this.setSpeed(next);
      if (this.thSpeedBtn) this.thSpeedBtn.textContent = `${next}x`;
    });
    this.thSyncBtn?.addEventListener('click', () => {
      const next = this.syncMode === 'race' ? 'ghost' : 'race';
      this.setSyncMode(next);
      if (this.thSyncBtn) this.thSyncBtn.textContent = next === 'race' ? 'Race Clock' : 'Ghost Start';
    });
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this.isTheatre) {
        this._applyTheatreState(false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isTheatre) {
        this.toggleTheatreMode(false);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.playing) this.pause();
    });
    window.addEventListener('resize', () => {
      if (store.state.viewMode === 'sim') this.draw(0);
    });
    if (typeof window.ResizeObserver === 'function' && this.canvasWrap) {
      this._resizeObserver = new window.ResizeObserver(() => {
        if (store.state.viewMode === 'sim') this.draw(0);
      });
      this._resizeObserver.observe(this.canvasWrap);
    }
  }

  setSpeed(s) {
    if (![1, 4, 8, 16].includes(s)) return;
    this.speed = s;
    for (const b of this.speedBtns) {
      b.classList.toggle('active', Number(b.dataset.simSpeed) === s);
    }
  }

  setCameraMode(mode) {
    if (!['both', 'car1', 'car2', 'overview'].includes(mode)) return;
    this.cameraMode = mode;
    for (const b of this.camBtns) {
      b.classList.toggle('active', b.dataset.simCam === mode);
    }
    this._camSnapNext = true;
    this.draw(0);
  }

  setReplayMode(mode) {
    if (!['lap', 'fastest'].includes(mode) || this.replayMode === mode) return;
    this.replayMode = mode;
    for (const b of this.modeBtns) {
      b.classList.toggle('active', b.dataset.simMode === mode);
    }
    this.elapsedSec = 0;
    this.pause();
    this._camSnapNext = true;
    this._refreshSessionData();
  }

  setSyncMode(mode) {
    if (!['race', 'ghost'].includes(mode) || this.syncMode === mode) return;
    this.syncMode = mode;
    for (const b of this.syncBtns) {
      b.classList.toggle('active', b.dataset.simSync === mode);
    }
    this.elapsedSec = 0;
    this.pause();
    this._camSnapNext = true;
    this.draw(0);
  }

  setLap(lapNum) {
    const clamped = Math.max(1, Math.min(this.totalLaps || 1, Math.round(lapNum)));
    if (clamped === this.selectedLap && this._session?.mode === 'lap') return;
    this.selectedLap = clamped;
    if (this.lapSelect) this.lapSelect.value = String(clamped);
    this.elapsedSec = 0;
    this.pause();
    this._camSnapNext = true;
    if (this.replayMode === 'lap') {
      this._loadLapReplay();
    }
  }

  _hasTwoDrivers() {
    return (store.state.selectedDrivers || []).length >= 2;
  }

  _updateLapDropdown() {
    if (!this.lapSelect) return;
    const total = Math.max(1, this.totalLaps || 1);
    if (this.lapSelect.options.length !== total) {
      this.lapSelect.innerHTML = Array.from({ length: total }, (_, i) => {
        const l = i + 1;
        return `<option value="${l}">Lap ${l}</option>`;
      }).join('');
    }
    this.selectedLap = Math.max(1, Math.min(total, this.selectedLap));
    this.lapSelect.value = String(this.selectedLap);
    if (this.lapWrap) {
      this.lapWrap.style.display = this.replayMode === 'lap' ? 'inline-flex' : 'none';
    }
  }

  _setControlsEnabled(enabled) {
    const isLap = this.replayMode === 'lap';
    const hasSamples = Boolean(
      this._session && this._session.drivers.some((d) => d.samples.length >= 2),
    );
    const playEnabled = enabled && hasSamples && !this._loadingLap;
    const controls = [
      this.playBtn,
      this.resetBtn,
      this.scrubberEl,
      ...this.camBtns,
      ...this.speedBtns,
    ];
    for (const el of controls) {
      if (el) el.disabled = !playEnabled;
    }
    for (const b of [...this.modeBtns, ...this.syncBtns]) {
      b.disabled = !enabled;
    }
    if (this.lapSelect) this.lapSelect.disabled = !enabled || !isLap;
    if (this.lapPrevBtn) this.lapPrevBtn.disabled = !enabled || !isLap || this.selectedLap <= 1;
    if (this.lapNextBtn) this.lapNextBtn.disabled = !enabled || !isLap || this.selectedLap >= this.totalLaps;
  }

  syncFromStore() {
    const { selectedDrivers, sessionKey, analysis } = store.state;
    if (!this._hasTwoDrivers()) {
      this._lastDriversKey = '';
      this._session = null;
      this._renderEmptyState('Select two drivers in the left panel to compare laps in 3D');
      return;
    }

    const totalFromAnalysis = Number(analysis?.total_laps);
    if (Number.isFinite(totalFromAnalysis) && totalFromAnalysis > 0) {
      this.totalLaps = totalFromAnalysis;
    }
    const driversKey = `${sessionKey}:${selectedDrivers.slice(0, 2).join(',')}`;
    if (driversKey !== this._lastDriversKey) {
      this._lastDriversKey = driversKey;
      this._trackKey = '';
      this._worldTransform = null;
      this.elapsedSec = 0;
      this.pause();
      const refLapNum = Number(store.state.telemetry?.laps?.[0]?.lap_number);
      this.selectedLap = Number.isFinite(refLapNum) && refLapNum >= 1
        ? Math.min(this.totalLaps, refLapNum)
        : 1;
    }
    this._updateLapDropdown();
    this._refreshSessionData();
  }

  _applyTheatreState(on) {
    this.isTheatre = Boolean(on);
    this.canvasWrap?.classList.toggle('is-theatre', this.isTheatre);
    this.theatreHudEl?.classList.toggle('hidden', !this.isTheatre);
    if (this.theatreBtn) this.theatreBtn.setAttribute('aria-pressed', this.isTheatre ? 'true' : 'false');
    window.requestAnimationFrame(() => this.draw());
  }

  async toggleTheatreMode(force) {
    const next = typeof force === 'boolean' ? force : !this.isTheatre;
    if (next) {
      this._applyTheatreState(true);
      try {
        if (this.canvasWrap?.requestFullscreen && !document.fullscreenElement) {
          await this.canvasWrap.requestFullscreen();
        }
      } catch (_) {
        // CSS .is-theatre fallback remains active
      }
      this.thExitBtn?.focus();
    } else {
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch (_) {
        // ignore
      }
      this._applyTheatreState(false);
      this.theatreBtn?.focus();
    }
  }

  onViewActivated() {
    this.syncFromStore();
    this._camSnapNext = true;
    this.draw(0);
    window.requestAnimationFrame(() => {
      if (store.state.viewMode === 'sim') {
        this._camSnapNext = true;
        this.draw(0);
      }
    });
  }

  _refreshSessionData() {
    if (!this._hasTwoDrivers()) return;
    if (this.replayMode === 'fastest') {
      this._fetchAbort?.abort();
      this._loadingLap = false;
      this._fetchError = null;
      this._session = buildFastestCleanSession(store.state.telemetry, store.state.analysis);
      this._applySession();
    } else if (store.state.viewMode === 'sim') {
      this._loadLapReplay();
    } else {
      this._applySession();
    }
  }

  async _loadLapReplay() {
    if (!this._hasTwoDrivers() || this.replayMode !== 'lap') return;
    const { sessionKey, selectedDrivers } = store.state;
    this._fetchAbort?.abort();
    const ctrl = new AbortController();
    this._fetchAbort = ctrl;
    this._loadingLap = true;
    this._fetchError = null;
    this._setControlsEnabled(true);
    this._updateFlagsBanner();

    try {
      const data = await fetchLapReplay(
        sessionKey,
        selectedDrivers.slice(0, 2),
        this.selectedLap,
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      this._loadingLap = false;
      this._session = buildLapReplaySession(data);
      if (this._session.totalLaps > 0) {
        this.totalLaps = this._session.totalLaps;
        this._updateLapDropdown();
      }
      this._camSnapNext = true;
      this._applySession();
    } catch (err) {
      if (err?.name === 'AbortError') return;
      this._loadingLap = false;
      this._fetchError = err?.message || 'Failed to load lap replay';
      this._session = null;
      this._applySession();
    }
  }

  _applySession() {
    if (!this._hasTwoDrivers()) {
      this._renderEmptyState('Select two drivers in the left panel to compare laps in 3D');
      return;
    }

    if (this._fetchError) {
      this._renderEmptyState(`Lap ${this.selectedLap} unavailable: ${this._fetchError}`);
      return;
    }

    if (!this._session) {
      const msg = this.replayMode === 'fastest'
        ? 'Fastest-clean telemetry unavailable — select two drivers or switch to Lap-by-Lap'
        : 'Loading lap replay…';
      this._renderEmptyState(msg);
      return;
    }

    const [d1, d2] = this._session.drivers;
    const hasSamples = d1.samples.length >= 2 || d2.samples.length >= 2;
    if (!hasSamples) {
      this._renderEmptyState(`Missing telemetry for Lap ${this.selectedLap} — try another lap or Fastest Clean`);
      this._updateFlagsBanner();
      return;
    }

    this.emptyOverlayEl?.classList.add('hidden');
    if (this._carsGroup) this._carsGroup.visible = true;
    if (this._trackGroup) this._trackGroup.visible = true;
    if (this._trailsGroup) this._trailsGroup.visible = true;

    const banner = document.getElementById('active-session-banner')?.textContent || 'Session';
    const modeLabel = this.replayMode === 'lap' ? `Lap ${this._session.lap}` : 'Fastest Clean';
    if (this.subtitleEl) {
      this.subtitleEl.textContent = `${banner} · ${modeLabel} · ${d1.code} (${formatLapTime(d1.lapTime)}) vs ${d2.code} (${formatLapTime(d2.lapTime)})`;
    }
    if (this.camCar1Btn) this.camCar1Btn.textContent = `Follow ${d1.code}`;
    if (this.camCar2Btn) this.camCar2Btn.textContent = `Follow ${d2.code}`;

    [d1, d2].forEach((drv, i) => {
      const els = this.carEls[i];
      if (els?.card) els.card.style.setProperty('--car-accent', drv.color);
      if (els?.dot) els.dot.style.background = drv.color;
      if (els?.name) els.name.textContent = drv.number ? `${drv.code} #${drv.number}` : drv.code;
      if (els?.compound) {
        const comp = getCompoundMeta(drv.compound);
        const ageTxt = drv.tyreAge !== null ? ` · ${drv.tyreAge}L` : '';
        els.compound.textContent = drv.compound ? `${comp.label.toUpperCase()}${ageTxt}` : 'TYRE —';
      }
      if (els?.lapTimeEl) {
        els.lapTimeEl.textContent = `Lap: ${formatLapTime(drv.lapTime)}`;
      }
      const tag = this.tagEls[i];
      if (tag) {
        tag.textContent = drv.code;
        tag.style.setProperty('--tag-color', drv.color);
      }
    });

    this._setControlsEnabled(true);
    this._updateFlagsBanner();
    this._rebuildTrackIfNeeded();
    this._rebuildCarsAndTrailsIfNeeded(d1, d2);
    this.draw(0);
  }

  _renderEmptyState(message) {
    this.pause();
    this._setControlsEnabled(this._hasTwoDrivers());
    if (this.emptyOverlayEl) {
      this.emptyOverlayEl.textContent = message;
      this.emptyOverlayEl.classList.remove('hidden');
    }
    for (const tag of this.tagEls) tag?.classList.add('hidden');
    for (const off of this.offscreenEls) off?.classList.add('hidden');
    if (this._carsGroup) this._carsGroup.visible = false;
    if (this._trailsGroup) this._trailsGroup.visible = false;
    if (this._trackGroup) this._trackGroup.visible = false;
    this._updateFlagsBanner();

    if (this._webglReady && this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _updateFlagsBanner() {
    if (!this.flagsBannerEl) return;
    const pills = [];
    if (this._loadingLap) {
      pills.push(`<span class="sim-status-pill">Loading Lap ${this.selectedLap}…</span>`);
    }
    const f = this._session?.flags;
    if (f) {
      if (f.pit) pills.push('<span class="sim-status-pill flag-pit">Pit Lap</span>');
      if (f.safety_car) pills.push('<span class="sim-status-pill flag-sc">Safety Car</span>');
      if (f.vsc) pills.push('<span class="sim-status-pill flag-vsc">VSC</span>');
      if (f.deleted) pills.push('<span class="sim-status-pill flag-del">Deleted Lap</span>');
      if (f.missing_telemetry) pills.push('<span class="sim-status-pill flag-miss">Missing Telemetry</span>');
    }
    if (this.syncMode === 'race' && this.replayMode === 'lap' && this._session) {
      const rc = computeRaceClockOffsets(
        store.state.analysis,
        store.state.selectedDrivers,
        this._session.lap,
      );
      if (!rc.supported) {
        pills.push('<span class="sim-status-pill">Race Clock: Start-Aligned (No Cumulative Gap)</span>');
      }
    }
    this.flagsBannerEl.innerHTML = pills.join('');
  }

  _getStartOffsets() {
    if (!this._session || this.syncMode === 'ghost' || this.replayMode !== 'lap') {
      return { offsets: [0, 0], rawGapSec: 0 };
    }
    return computeRaceClockOffsets(
      store.state.analysis,
      store.state.selectedDrivers,
      this._session.lap,
    );
  }

  _getSimDuration() {
    if (!this._session) return 1;
    const [d1, d2] = this._session.drivers;
    const { offsets } = this._getStartOffsets();
    const rem1 = Math.max(0, (d1.maxT || d1.lapTime || 0) - offsets[0]);
    const rem2 = Math.max(0, (d2.maxT || d2.lapTime || 0) - offsets[1]);
    return Math.max(1, rem1, rem2);
  }

  _getDriverTimes(clampedElapsed) {
    const [d1, d2] = this._session.drivers;
    const { offsets } = this._getStartOffsets();
    return [
      Math.min(d1.maxT || d1.lapTime || 0, offsets[0] + clampedElapsed),
      Math.min(d2.maxT || d2.lapTime || 0, offsets[1] + clampedElapsed),
    ];
  }

  _toWorld(x, y) {
    if (!this._worldTransform) return { x: 0, z: 0 };
    const { cx, cy, scale } = this._worldTransform;
    return { x: (x - cx) * scale, z: -(y - cy) * scale };
  }

  _rebuildTrackIfNeeded() {
    const THREE = window.THREE;
    if (!this._webglReady || !THREE || !this._session) return;

    const telRef = store.state.telemetry?.laps?.[0];
    let xs = Array.isArray(telRef?.x) && telRef.x.length >= 20 ? telRef.x : null;
    let ys = Array.isArray(telRef?.y) && telRef.y.length >= 20 ? telRef.y : null;
    let keySrc = telRef?.lap_id ? `tel:${telRef.lap_id}` : null;

    if (!xs || !ys) {
      const refDrv = this._session.drivers.find((d) => d.samples.length >= 20);
      if (!refDrv) return;
      xs = refDrv.samples.map((s) => s.x);
      ys = refDrv.samples.map((s) => s.y);
      keySrc = `rep:${this._session.lap}:${refDrv.code}:${xs.length}`;
    }

    if (keySrc === this._trackKey) return;
    this._trackKey = keySrc;

    while (this._trackGroup.children.length > 0) {
      const child = this._trackGroup.children.pop();
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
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
    if (!Number.isFinite(minX)) return;

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const span = Math.max(1, maxX - minX, maxY - minY);
    const scale = WORLD_SPAN / span;
    this._worldTransform = { cx, cy, scale };
    this._trackHalfSpanX = ((maxX - minX) * scale) / 2;
    this._trackHalfSpanZ = ((maxY - minY) * scale) / 2;

    const rawPts = [];
    for (let i = 0; i < n; i += 1) {
      const x = Number(xs[i]);
      const y = Number(ys[i]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const pt = new THREE.Vector3((x - cx) * scale, 0, -(y - cy) * scale);
      if (rawPts.length > 0 && pt.distanceTo(rawPts[rawPts.length - 1]) < 0.8) continue;
      rawPts.push(pt);
    }
    const d01 = rawPts.length >= 2 ? rawPts[1].clone().sub(rawPts[0]).normalize() : null;
    while (rawPts.length > 20) {
      const last = rawPts[rawPts.length - 1];
      const dist = last.distanceTo(rawPts[0]);
      const toStart = rawPts[0].clone().sub(last).normalize();
      if (dist < 6.0 || (d01 && toStart.dot(d01) < 0.35)) rawPts.pop();
      else break;
    }
    if (rawPts.length < 10) return;

    const curve = new THREE.CatmullRomCurve3(rawPts, true, 'centripetal');
    const sampledPts = [];
    const sampledTangents = [];
    for (let i = 0; i < CURVE_SAMPLES; i += 1) {
      const u = i / CURVE_SAMPLES;
      sampledPts.push(curve.getPointAt(u));
      sampledTangents.push(curve.getTangentAt(u).normalize());
    }

    // Runoff context apron
    const runoffGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, RUNOFF_HALF_W, -0.04);
    const runoffMesh = new THREE.Mesh(
      runoffGeo,
      new THREE.MeshLambertMaterial({ color: 0x124642, side: THREE.DoubleSide }),
    );
    runoffMesh.frustumCulled = false;
    this._trackGroup.add(runoffMesh);

    // Dark asphalt ribbon
    const asphaltGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, TRACK_HALF_W, 0.0);
    const asphaltMesh = new THREE.Mesh(
      asphaltGeo,
      new THREE.MeshLambertMaterial({ color: 0x2c2f36, side: THREE.DoubleSide }),
    );
    asphaltMesh.frustumCulled = false;
    this._trackGroup.add(asphaltMesh);

    // Crisp white edge lines
    const edgeMat = new THREE.MeshBasicMaterial({ color: 0xe5e7eb, side: THREE.DoubleSide });
    const leftEdge = new THREE.Mesh(
      buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.16, 0.02, -(TRACK_HALF_W - 0.32)),
      edgeMat,
    );
    const rightEdge = new THREE.Mesh(
      buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.16, 0.02, TRACK_HALF_W - 0.32),
      edgeMat,
    );
    leftEdge.frustumCulled = false;
    rightEdge.frustumCulled = false;
    this._trackGroup.add(leftEdge);
    this._trackGroup.add(rightEdge);

    // Red/white kerbs
    const kerbMesh = new THREE.Mesh(
      buildKerbGeometry(THREE, sampledPts, sampledTangents, TRACK_HALF_W),
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    );
    kerbMesh.frustumCulled = false;
    this._trackGroup.add(kerbMesh);

    // Start / Finish chequered line
    this._trackGroup.add(buildStartFinishMesh(THREE, sampledPts[0], sampledTangents[0], TRACK_HALF_W));
    this._camSnapNext = true;
  }

  _rebuildCarsAndTrailsIfNeeded(d1, d2) {
    const THREE = window.THREE;
    if (!this._webglReady || !THREE) return;
    const key = `${d1.color}:${d2.color}`;
    if (key === this._carKey) return;
    this._carKey = key;

    while (this._carsGroup.children.length > 0) this._carsGroup.children.pop();
    while (this._trailsGroup.children.length > 0) {
      const m = this._trailsGroup.children.pop();
      m.geometry?.dispose?.();
      m.material?.dispose?.();
    }

    this._carMeshes = [
      createF1CarMesh(THREE, d1.color, false),
      createF1CarMesh(THREE, d2.color, true),
    ];
    this._carsGroup.add(this._carMeshes[0], this._carMeshes[1]);

    this._trailMeshes = [
      createTrailRibbon(THREE, d1.color),
      createTrailRibbon(THREE, d2.color),
    ];
    this._trailsGroup.add(this._trailMeshes[0], this._trailMeshes[1]);
  }

  play() {
    if (this.playing || !this._session) return;
    const maxTime = this._getSimDuration();
    if (this.elapsedSec >= maxTime) this.elapsedSec = 0;

    this.playing = true;
    if (this.playBtn) this.playBtn.textContent = 'Pause';
    this._lastTs = null;

    const tick = (ts) => {
      if (!this.playing || document.hidden || store.state.viewMode !== 'sim') {
        this.pause();
        return;
      }
      const dur = this._getSimDuration();
      let dt = 0;
      if (this._lastTs !== null) {
        dt = Math.min(0.1, (ts - this._lastTs) / 1000);
        this.elapsedSec = Math.min(dur, this.elapsedSec + dt * this.speed);
      }
      this._lastTs = ts;
      this.draw(dt);
      if (this.elapsedSec >= dur) {
        this.pause();
        return;
      }
      this._rafId = window.requestAnimationFrame(tick);
    };
    this._rafId = window.requestAnimationFrame(tick);
  }

  pause() {
    this.playing = false;
    const maxTime = this._getSimDuration();
    const label = this.elapsedSec >= maxTime && this._session ? 'Replay' : 'Play';
    if (this.playBtn) this.playBtn.textContent = label;
    if (this.thPlayBtn) this.thPlayBtn.textContent = label;
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._lastTs = null;
    // Ensure track & cars render cleanly on pause frame
    if (store.state.viewMode === 'sim' && this._session) {
      this.draw(0);
    }
  }

  reset() {
    this.elapsedSec = 0;
    this.pause();
    this.setSpeed(1);
    this._camSnapNext = true;
    this.draw(0);
  }

  _updateTrail(idx, driver, tNow, offset) {
    const mesh = this._trailMeshes[idx];
    if (!mesh || !driver.samples.length) return;
    const posAttr = mesh.geometry.attributes.position;
    const alphaAttr = mesh.geometry.attributes.aAlpha;
    const halfW = 0.36;

    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      const frac = i / (TRAIL_SEGMENTS - 1); // 0 = oldest tail, 1 = car rear
      const tSample = Math.max(0, tNow - (1 - frac) * TRAIL_WINDOW_SEC);
      const s = sampleDriverAtTime(driver.samples, tSample);
      const sNext = sampleDriverAtTime(driver.samples, Math.min(driver.maxT, tSample + 0.15));
      const w = s ? this._toWorld(s.x, s.y) : { x: 0, z: 0 };
      const wN = sNext ? this._toWorld(sNext.x, sNext.y) : w;
      let tx = wN.x - w.x;
      let tz = wN.z - w.z;
      const len = Math.hypot(tx, tz);
      if (len > 1e-4) {
        tx /= len;
        tz /= len;
      } else {
        tx = 0;
        tz = 1;
      }
      const nx = -tz;
      const nz = tx;
      const cx = w.x + (frac > 0.8 ? offset.x * ((frac - 0.8) / 0.2) : 0);
      const cz = w.z + (frac > 0.8 ? offset.z * ((frac - 0.8) / 0.2) : 0);

      const v0 = i * 2;
      posAttr.setXYZ(v0, cx - nx * halfW, 0.06, cz - nz * halfW);
      posAttr.setXYZ(v0 + 1, cx + nx * halfW, 0.06, cz + nz * halfW);
      const alpha = Math.pow(frac, 1.8) * 0.85;
      alphaAttr.setX(v0, alpha);
      alphaAttr.setX(v0 + 1, alpha);
    }
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  _updateReadouts(d1, d2, s1, s2, t1, t2, maxTime) {
    if (this.lapReadout) {
      if (this.replayMode === 'lap') {
        this.lapReadout.textContent = `${d1.code} vs ${d2.code} · Lap ${this._session.lap}`;
      } else {
        this.lapReadout.textContent = `${d1.code} L${d1.lapNumber || '—'} vs ${d2.code} L${d2.lapNumber || '—'}`;
      }
    }

    let gapVal = 0;
    if (this.replayMode === 'fastest' && this.elapsedSec >= maxTime) {
      gapVal = Math.abs((d1.lapTime || 0) - (d2.lapTime || 0));
    } else if (this.syncMode === 'race' && this.replayMode === 'lap') {
      gapVal = Math.abs(t1 - t2);
    } else {
      const f1 = s1?.distProgress ?? s1?.progress ?? 0;
      const f2 = s2?.distProgress ?? s2?.progress ?? 0;
      gapVal = Math.abs(f1 - f2) * Math.max(d1.lapTime || 0, d2.lapTime || 0);
    }
    odometerUpdate(this.gapReadout, `+${gapVal.toFixed(3)}s`, { animate: false });
    if (this.thLapEl && this._session) {
      const lapNum = this.replayMode === 'lap' ? this._session.lap : (d1.lapNumber || '—');
      const tot = this._session.totalLaps || '—';
      this.thLapEl.textContent = `LAP ${lapNum}/${tot}`;
    }
    if (this.thDriversEl) this.thDriversEl.textContent = `${d1.code} vs ${d2.code}`;
    if (this.thGapEl) this.thGapEl.textContent = `+${gapVal.toFixed(3)}s`;
    if (this.thPlayBtn) this.thPlayBtn.textContent = this.playing ? 'Pause' : (this.elapsedSec >= maxTime ? 'Replay' : 'Play');
    if (this.thSpeedBtn) this.thSpeedBtn.textContent = `${this.speed}x`;
    if (this.thSyncBtn) this.thSyncBtn.textContent = this.syncMode === 'race' ? 'Race Clock' : 'Ghost Start';

    if (this.scrubberEl) {
      this.scrubberEl.value = String(Math.round((this.elapsedSec / Math.max(1e-3, maxTime)) * 1000));
    }
    if (this.scrubberTimeEl) {
      this.scrubberTimeEl.textContent = `${formatClock(this.elapsedSec)} / ${formatClock(maxTime)}`;
    }

    [
      [d1, s1, this.carEls[0]],
      [d2, s2, this.carEls[1]],
    ].forEach(([drv, samp, els]) => {
      if (!els) return;
      const pct = samp?.progress ?? 0;
      const secNum = pct < 0.3333 ? 1 : pct < 0.6667 ? 2 : 3;
      if (els.sector) els.sector.textContent = samp ? `Sector ${secNum}` : 'No Data';
      if (els.speed) els.speed.textContent = samp?.speed !== null && samp?.speed !== undefined ? String(Math.round(samp.speed)) : '—';
      if (els.gear) els.gear.textContent = samp?.gear !== null && samp?.gear !== undefined ? String(Math.max(0, Math.min(8, Math.round(samp.gear)))) : '—';
      if (els.rpm) els.rpm.closest('.sim-metric-row, .sim-stat-row, div')?.classList.add('hidden');
      if (els.throttleVal || els.throttleBar) {
        const tv = samp?.throttle;
        if (tv !== null && tv !== undefined) {
          const clamped = Math.max(0, Math.min(100, Math.round(tv)));
          if (els.throttleVal) els.throttleVal.textContent = `${clamped}%`;
          if (els.throttleBar) els.throttleBar.style.width = `${clamped}%`;
        } else {
          if (els.throttleVal) els.throttleVal.textContent = '—';
          if (els.throttleBar) els.throttleBar.style.width = '0%';
        }
      }
      if (els.brake) {
        if (samp?.brake === null || samp?.brake === undefined) {
          els.brake.textContent = 'BRAKE —';
          els.brake.classList.remove('brake-on');
        } else {
          const on = samp.brake >= 0.5;
          els.brake.textContent = on ? 'BRAKE ON' : 'BRAKE OFF';
          els.brake.classList.toggle('brake-on', on);
        }
      }
      if (els.drs) {
        if (samp?.drs === null || samp?.drs === undefined) {
          els.drs.textContent = 'DRS —';
          els.drs.classList.remove('drs-on');
        } else {
          const on = samp.drs >= 10 || samp.drs === 1;
          els.drs.textContent = on ? 'DRS ON' : 'DRS OFF';
          els.drs.classList.toggle('drs-on', on);
        }
      }
    });
    return gapVal;
  }

  _updateTagsAndOffscreen(poses, drivers, width, height, gapSec) {
    const THREE = window.THREE;
    for (let i = 0; i < 2; i += 1) {
      const pose = poses[i];
      const tagEl = this.tagEls[i];
      const offEl = this.offscreenEls[i];
      if (!pose) {
        tagEl?.classList.add('hidden');
        offEl?.classList.add('hidden');
        continue;
      }

      const v = new THREE.Vector3(pose.pos.x, pose.pos.y + 2.2, pose.pos.z);
      v.project(this.camera);
      const sx = (v.x * 0.5 + 0.5) * width;
      const sy = (-v.y * 0.5 + 0.5) * height;
      const inBounds = v.z <= 1 && v.z >= -1 && sx >= 16 && sx <= width - 16 && sy >= 16 && sy <= height - 16;

      if (inBounds) {
        offEl?.classList.add('hidden');
        if (tagEl) {
          tagEl.classList.remove('hidden');
          const yNudge = i === 1 ? -10 : -26;
          tagEl.style.fontSize = '9.5px';
          tagEl.style.padding = '1px 5px';
          tagEl.style.left = `${Math.max(32, Math.min(width - 32, sx + 22))}px`;
          tagEl.style.top = `${Math.max(18, Math.min(height - 10, sy + yNudge))}px`;
        }
      } else {
        tagEl?.classList.add('hidden');
        if (offEl) {
          const cx = width / 2;
          const cy = height / 2;
          let dx = sx - cx;
          let dy = sy - cy;
          if (v.z > 1) {
            dx = -dx;
            dy = -dy;
          }
          const angle = Math.atan2(dy, dx);
          const padX = 56;
          const padY = 22;
          const scaleX = Math.abs(Math.cos(angle)) > 1e-4 ? (cx - padX) / Math.abs(Math.cos(angle)) : Infinity;
          const scaleY = Math.abs(Math.sin(angle)) > 1e-4 ? (cy - padY) / Math.abs(Math.sin(angle)) : Infinity;
          const r = Math.min(scaleX, scaleY);
          const ox = cx + Math.cos(angle) * r;
          const oy = cy + Math.sin(angle) * r;
          const arrow = dx < -20 ? '◀ ' : dx > 20 ? '▶ ' : dy < 0 ? '▲ ' : '▼ ';
          offEl.textContent = `${arrow}${drivers[i].code} · +${gapSec.toFixed(1)}s`;
          offEl.style.setProperty('--tag-color', drivers[i].color);
          offEl.style.left = `${ox}px`;
          offEl.style.top = `${oy}px`;
          offEl.style.transform = 'translate(-50%, -50%)';
          offEl.classList.remove('hidden');
        }
      }
    }
  }

  draw(dt = 0) {
    if (!this._hasTwoDrivers() || !this._session) return;
    const [d1, d2] = this._session.drivers;
    const maxTime = this._getSimDuration();
    const clampedElapsed = Math.max(0, Math.min(this.elapsedSec, maxTime));
    const [t1, t2] = this._getDriverTimes(clampedElapsed);
    const s1 = sampleDriverAtTime(d1.samples, t1);
    const s2 = sampleDriverAtTime(d2.samples, t2);

    const gapVal = this._updateReadouts(d1, d2, s1, s2, t1, t2, maxTime);

    if (!this._webglReady || !this.canvasWrap || !this.renderer) return;
    const rect = this.canvasWrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);

    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this._rebuildTrackIfNeeded();
    if (!this._worldTransform) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this._rebuildCarsAndTrailsIfNeeded(d1, d2);

    const THREE = window.THREE;
    const rawPoses = [
      { drv: d1, samp: s1, t: t1 },
      { drv: d2, samp: s2, t: t2 },
    ].map(({ drv, samp, t }) => {
      if (!samp) return null;
      const w = this._toWorld(samp.x, samp.y);
      const sPrev = sampleDriverAtTime(drv.samples, Math.max(0, t - 0.35));
      const sNext = sampleDriverAtTime(drv.samples, Math.min(drv.maxT, t + 0.35));
      const wP = sPrev ? this._toWorld(sPrev.x, sPrev.y) : w;
      const wN = sNext ? this._toWorld(sNext.x, sNext.y) : w;
      const tan = new THREE.Vector3(wN.x - wP.x, 0, wN.z - wP.z);
      if (tan.lengthSq() < 1e-6) tan.set(0, 0, 1);
      else tan.normalize();
      return { pos: new THREE.Vector3(w.x, 0.05, w.z), tan };
    });

    // Prevent solid cars from visually colliding when within proximity
    const offsets = [new THREE.Vector3(), new THREE.Vector3()];
    if (rawPoses[0] && rawPoses[1]) {
      const dist = rawPoses[0].pos.distanceTo(rawPoses[1].pos);
      if (dist < 5.2) {
        const sep = (5.2 - dist) / 5.2;
        const tAvg = rawPoses[0].tan;
        const nx = -tAvg.z;
        const nz = tAvg.x;
        offsets[0].set(-nx * 1.85 * sep, 0, -nz * 1.85 * sep);
        offsets[1].set(nx * 1.85 * sep, 0, nz * 1.85 * sep);
        if (clampedElapsed === 0) {
          offsets[1].x -= tAvg.x * 1.1;
          offsets[1].z -= tAvg.z * 1.1;
        }
      }
    }

    const poses = rawPoses.map((p, i) => {
      if (!p) return null;
      const pos = p.pos.clone().add(offsets[i]);
      return { pos, tan: p.tan };
    });

    // Camera framing: overhead, slightly angled follow camera
    let desiredPos;
    let desiredLook;
    let camDist = 70;

    if (this.cameraMode === 'overview') {
      const halfX = Math.max(this._trackHalfSpanX || 350, 150);
      const halfZ = Math.max(this._trackHalfSpanZ || 350, 150);
      const fovRad = THREE.MathUtils.degToRad(CAM_FOV);
      const tanHalfFov = Math.tan(fovRad / 2);
      const distZ = halfZ / tanHalfFov;
      const distX = halfX / (tanHalfFov * Math.max(0.5, this.camera.aspect));
      const fitDist = Math.max(distX, distZ) * 1.16;
      desiredLook = new THREE.Vector3(0, 0, 0);
      desiredPos = new THREE.Vector3(0, fitDist * 0.92, fitDist * 0.36);
      camDist = fitDist;
    } else if (this.cameraMode === 'both' && poses[0] && poses[1]) {
      const sep = poses[0].pos.distanceTo(poses[1].pos);
      const targetTan = poses[0].tan;
      if (this._camSnapNext || dt <= 0) this._camDirSmooth.copy(targetTan);
      else this._camDirSmooth.lerp(targetTan, 1 - Math.exp(-2.2 * dt)).normalize();

      const backDir = new THREE.Vector3(-this._camDirSmooth.x * 0.52, 0.92, -this._camDirSmooth.z * 0.52).normalize();
      const worldUp = new THREE.Vector3(0, 1, 0);
      const camRight = new THREE.Vector3().crossVectors(worldUp, backDir).normalize();
      const camUp = new THREE.Vector3().crossVectors(backDir, camRight).normalize();

      const halfVec = poses[1].pos.clone().sub(poses[0].pos).multiplyScalar(0.5);
      const carMargin = 14;
      const dx = Math.abs(halfVec.dot(camRight)) + carMargin;
      const dy = Math.abs(halfVec.dot(camUp)) + carMargin;
      const dz = Math.abs(halfVec.dot(backDir));
      const tanV = Math.tan(THREE.MathUtils.degToRad(CAM_FOV) * 0.5);
      const tanH = tanV * Math.max(0.5, this.camera.aspect);
      const fitMargin = 0.78;
      const requiredDist = Math.max(52, dy / (tanV * fitMargin) + dz, dx / (tanH * fitMargin) + dz);

      if (sep <= MAX_BOTH_FRAME_SPAN && requiredDist <= 420) {
        desiredLook = poses[0].pos.clone().add(poses[1].pos).multiplyScalar(0.5);
        if (this._camSnapNext || dt <= 0) {
          this._camDistSmooth = requiredDist;
        } else {
          this._camDistSmooth += (requiredDist - this._camDistSmooth) * (1 - Math.exp(-5 * dt));
          // Guarantee smoothing never lags tighter than the required fit
          if (this._camDistSmooth < requiredDist) this._camDistSmooth = requiredDist;
        }
        camDist = this._camDistSmooth;
      } else {
        // Large real gap beyond framing cap: focus on leading car honestly
        const leadIdx = t1 >= t2 ? 0 : 1;
        desiredLook = poses[leadIdx].pos.clone();
        camDist = 76;
        this._camDistSmooth = camDist;
      }
      desiredPos = desiredLook.clone().addScaledVector(backDir, camDist);
    } else {
      const idx = this.cameraMode === 'car2' && poses[1] ? 1 : (poses[0] ? 0 : 1);
      const focus = poses[idx] || { pos: new THREE.Vector3(0, 0, 0), tan: new THREE.Vector3(0, 0, 1) };
      desiredLook = focus.pos.clone();
      camDist = 64;
      if (this._camSnapNext || dt <= 0) this._camDirSmooth.copy(focus.tan);
      else this._camDirSmooth.lerp(focus.tan, 1 - Math.exp(-3.0 * dt)).normalize();
      desiredPos = new THREE.Vector3(
        desiredLook.x - this._camDirSmooth.x * camDist * 0.56,
        camDist * 1.12,
        desiredLook.z - this._camDirSmooth.z * camDist * 0.56,
      );
    }

    if (this._camSnapNext || dt <= 0) {
      this.camera.position.copy(desiredPos);
      this._camLookTarget.copy(desiredLook);
      this._camSnapNext = false;
    } else {
      const alpha = 1 - Math.exp(-7 * dt);
      this.camera.position.lerp(desiredPos, alpha);
      this._camLookTarget.lerp(desiredLook, alpha);
    }
    this.camera.lookAt(this._camLookTarget);

    // Readable car scale proportional to camera distance
    const rawScale = this.cameraMode === 'overview'
      ? Math.max(3.5, camDist * 0.008)
      : Math.max(2.2, Math.min(4.6, 2.2 + (camDist - 40) * 0.014));
    const carScale = this.isTheatre ? Math.min(rawScale, 2.35) : rawScale;

    for (let i = 0; i < 2; i += 1) {
      const mesh = this._carMeshes[i];
      const pose = poses[i];
      if (mesh) {
        mesh.visible = Boolean(pose);
        if (pose) {
          mesh.scale.setScalar(carScale);
          mesh.position.copy(pose.pos);
          mesh.lookAt(pose.pos.x + pose.tan.x, pose.pos.y, pose.pos.z + pose.tan.z);
        }
      }
      this._updateTrail(i, i === 0 ? d1 : d2, i === 0 ? t1 : t2, offsets[i]);
    }

    this.renderer.render(this.scene, this.camera);
    this._updateTagsAndOffscreen(poses, [d1, d2], width, height, gapVal);
  }
}
