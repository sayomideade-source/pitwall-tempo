/**
 * PitWall Tempo — Sim View Controller (3D Chase-Cam Edition)
 * Three.js 3D night-circuit chase camera with procedural F1 cars, ghost comparison, and live telemetry.
 */
import { store } from './state.js';
import { odometerUpdate } from './microInteractions.js';

const DEFAULT_CAR1 = { code: 'ALO', lapTime: 96.331, color: '#22d3ee' };
const DEFAULT_CAR2 = { code: 'SAI', lapTime: 97.130, color: '#da291c' };
const WORLD_SPAN = 1400;
const TRACK_HALF_W = 4.2; // 8.4-unit wide asphalt ribbon
const CURVE_SAMPLES = 720;
const CHASE_FOV = 50;
const CHASE_CAM_BACK = 8.8;
const CHASE_CAM_HEIGHT = 2.2;
const CHASE_LOOK_AHEAD = 16.0;
const CHASE_LOOK_HEIGHT = 0.55;
const CAR_SCALE = 1.0;

function formatLapTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}

function interpScalar(arr, pct01) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  if (arr.length === 1) {
    const v = Number(arr[0]);
    return Number.isFinite(v) ? v : null;
  }
  const clamped = Math.max(0, Math.min(1, Number(pct01) || 0));
  const pos = clamped * (arr.length - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  const frac = pos - i0;
  const v0 = Number(arr[i0]);
  const v1 = Number(arr[i1]);
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return null;
  return v0 + (v1 - v0) * frac;
}

function createF1CarMesh(THREE, hexColor, isGhost) {
  const group = new THREE.Group();
  const opacity = isGhost ? 0.48 : 1.0;

  const bodyMat = new THREE.MeshPhongMaterial({
    color: hexColor,
    emissive: hexColor,
    emissiveIntensity: isGhost ? 0.28 : 0.16,
    shininess: 42,
    specular: 0x444444,
    transparent: isGhost,
    opacity,
    depthWrite: !isGhost,
  });
  const carbonMat = new THREE.MeshPhongMaterial({
    color: 0x121418,
    shininess: 20,
    specular: 0x222222,
    transparent: isGhost,
    opacity,
    depthWrite: !isGhost,
  });
  const tyreMat = new THREE.MeshLambertMaterial({
    color: 0x090a0d,
    transparent: isGhost,
    opacity,
    depthWrite: !isGhost,
  });
  const rimMat = new THREE.MeshPhongMaterial({
    color: 0xd1d5db,
    shininess: 60,
    transparent: isGhost,
    opacity,
    depthWrite: !isGhost,
  });
  const helmetMat = new THREE.MeshPhongMaterial({
    color: 0xf8fafc,
    emissive: 0x94a3b8,
    emissiveIntensity: 0.15,
    transparent: isGhost,
    opacity,
    depthWrite: !isGhost,
  });
  const rainLightMat = new THREE.MeshBasicMaterial({
    color: 0xff1e1e,
    transparent: isGhost,
    opacity,
    depthWrite: !isGhost,
  });

  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    group.add(m);
    return m;
  };

  // Soft blob shadow under the car (no shadow maps)
  const shadowGeo = new THREE.CircleGeometry(1, 18);
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: isGhost ? 0.14 : 0.45,
    depthWrite: false,
  });
  const shadow = add(shadowGeo, shadowMat, 0, 0.045, 0, -Math.PI / 2, 0, 0);
  shadow.scale.set(1.22, 2.75, 1);

  // Floor / plank
  add(new THREE.BoxGeometry(1.56, 0.07, 4.10), carbonMat, 0, 0.14, -0.05);

  // Main monocoque & tapered nose (+Z is forward)
  add(new THREE.BoxGeometry(0.66, 0.36, 1.85), bodyMat, 0, 0.36, 0.15);
  add(new THREE.CylinderGeometry(0.11, 0.31, 1.85, 8), bodyMat, 0, 0.29, 1.75, Math.PI / 2, 0, 0);

  // Sidepods (tapered coke-bottle profile)
  add(new THREE.BoxGeometry(0.40, 0.30, 0.48), bodyMat, -0.46, 0.33, 0.34, 0, 0.05, 0);
  add(new THREE.BoxGeometry(0.40, 0.30, 0.48), bodyMat, 0.46, 0.33, 0.34, 0, -0.05, 0);
  add(new THREE.CylinderGeometry(0.13, 0.24, 1.55, 8), bodyMat, -0.40, 0.31, -0.58, Math.PI / 2, 0.14, 0);
  add(new THREE.CylinderGeometry(0.13, 0.24, 1.55, 8), bodyMat, 0.40, 0.31, -0.58, Math.PI / 2, -0.14, 0);

  // Engine cover & shark fin
  add(new THREE.CylinderGeometry(0.11, 0.27, 1.65, 8), bodyMat, 0, 0.49, -1.15, Math.PI / 2, 0, 0);
  add(new THREE.BoxGeometry(0.05, 0.36, 1.15), bodyMat, 0, 0.70, -1.25);

  // Airbox intake & cockpit
  add(new THREE.BoxGeometry(0.28, 0.22, 0.36), carbonMat, 0, 0.67, -0.35);
  add(new THREE.BoxGeometry(0.46, 0.12, 0.72), carbonMat, 0, 0.50, 0.22);

  // Helmet & prominent halo hoop
  add(new THREE.SphereGeometry(0.17, 10, 8), helmetMat, 0, 0.60, 0.12);
  add(new THREE.TorusGeometry(0.25, 0.038, 6, 14, Math.PI), carbonMat, 0, 0.64, 0.22, Math.PI / 2, 0, 0);
  add(new THREE.BoxGeometry(0.055, 0.055, 0.42), carbonMat, 0, 0.64, 0.46);

  // Front wing & endplates
  add(new THREE.BoxGeometry(2.18, 0.06, 0.52), bodyMat, 0, 0.16, 2.48);
  add(new THREE.BoxGeometry(0.06, 0.24, 0.62), carbonMat, -1.08, 0.24, 2.45);
  add(new THREE.BoxGeometry(0.06, 0.24, 0.62), carbonMat, 1.08, 0.24, 2.45);

  // Rear wing: cambered mainplane, DRS flap, twin swan-neck pylons, sculpted endplates, beam wing, diffuser strakes & rain light
  add(new THREE.BoxGeometry(1.36, 0.055, 0.34), bodyMat, 0, 0.94, -2.24, -0.14, 0, 0);
  add(new THREE.BoxGeometry(1.34, 0.045, 0.20), carbonMat, 0, 1.02, -2.36, -0.32, 0, 0);
  add(new THREE.BoxGeometry(0.045, 0.38, 0.14), carbonMat, -0.18, 0.74, -2.18);
  add(new THREE.BoxGeometry(0.045, 0.38, 0.14), carbonMat, 0.18, 0.74, -2.18);
  add(new THREE.BoxGeometry(0.045, 0.60, 0.48), bodyMat, -0.68, 0.72, -2.28);
  add(new THREE.BoxGeometry(0.045, 0.60, 0.48), bodyMat, 0.68, 0.72, -2.28);
  add(new THREE.BoxGeometry(0.92, 0.045, 0.18), carbonMat, 0, 0.54, -2.30, -0.22, 0, 0);
  add(new THREE.BoxGeometry(0.92, 0.14, 0.32), carbonMat, 0, 0.20, -2.24);
  add(new THREE.BoxGeometry(0.025, 0.18, 0.26), carbonMat, -0.28, 0.21, -2.28);
  add(new THREE.BoxGeometry(0.025, 0.18, 0.26), carbonMat, 0, 0.21, -2.28);
  add(new THREE.BoxGeometry(0.025, 0.18, 0.26), carbonMat, 0.28, 0.21, -2.28);
  add(new THREE.BoxGeometry(0.09, 0.10, 0.07), rainLightMat, 0, 0.37, -2.42);

  // Four cylinder tyres with visible metallic rims (fronts narrower than rears)
  const addWheel = (x, z, radius, width) => {
    add(new THREE.CylinderGeometry(radius, radius, width, 18), tyreMat, x, radius, z, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(radius * 0.52, radius * 0.52, width + 0.025, 14), rimMat, x, radius, z, 0, 0, Math.PI / 2);
  };
  addWheel(-0.92, 1.55, 0.36, 0.32);
  addWheel(0.92, 1.55, 0.36, 0.32);
  addWheel(-0.96, -1.55, 0.40, 0.46);
  addWheel(0.96, -1.55, 0.40, 0.46);

  group.scale.setScalar(CAR_SCALE);
  return group;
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
  const kerbWidth = 0.46;
  const subStripes = 4;

  let vCount = 0;
  for (let i = 0; i < n; i += 1) {
    const iPrev = (i - 4 + n) % n;
    const iNext = (i + 4) % n;
    const t0 = tangents[iPrev];
    const t1 = tangents[iNext];
    const crossY = t0.x * t1.z - t0.z * t1.x;
    if (Math.abs(crossY) < 0.042) continue;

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
        ax + anx * innerOff, 0.065, az + anz * innerOff,
        ax + anx * outerOff, 0.065, az + anz * outerOff,
        bx + bnx * innerOff, 0.065, bz + bnz * innerOff,
        bx + bnx * outerOff, 0.065, bz + bnz * outerOff,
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
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildStartFinishMesh(THREE, p0, t0, halfWidth) {
  const nx = -t0.z;
  const nz = t0.x;
  const cols = 10;
  const rows = 2;
  const stripLen = 1.4;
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
      const pts = [
        [w0, z0], [w1, z0], [w0, z1], [w1, z1],
      ];
      for (const [w, f] of pts) {
        posList.push(
          p0.x + nx * w + t0.x * f,
          0.075,
          p0.z + nz * w + t0.z * f,
        );
      }
      const isWhite = (r + c) % 2 === 0;
      const val = isWhite ? 0.96 : 0.08;
      for (let k = 0; k < 4; k += 1) colList.push(val, val, val);
      idxList.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      v += 4;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colList, 3));
  geo.setIndex(idxList);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  );
  mesh.frustumCulled = false;
  return mesh;
}

export class SimViewController {
  constructor() {
    this.canvas = document.getElementById('sim-track-canvas');
    this.canvasWrap = document.getElementById('sim-canvas-wrap');
    this.fallbackEl = document.getElementById('sim-webgl-fallback');
    this.emptyOverlayEl = document.getElementById('sim-empty-overlay');
    this.subtitleEl = document.getElementById('sim-subtitle');
    this.playBtn = document.getElementById('sim-play-btn');
    this.resetBtn = document.getElementById('sim-reset-btn');
    this.speedBtns = Array.from(document.querySelectorAll('.sim-speed-btn'));
    this.camBtns = Array.from(document.querySelectorAll('.sim-cam-btn'));
    this.camCar1Btn = document.getElementById('sim-cam-car1');
    this.camCar2Btn = document.getElementById('sim-cam-car2');
    this.tagEls = [
      document.getElementById('sim-tag-car1'),
      document.getElementById('sim-tag-car2'),
    ];

    this.lapReadout = document.getElementById('sim-lap-readout');
    this.gapReadout = document.getElementById('sim-gap-readout');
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

    this.playing = false;
    this.speed = 1;
    this.elapsedSec = 0;
    this.cameraMode = 'car1';
    this.fps = 0;
    this._fpsFrames = 0;
    this._fpsLastTs = 0;

    this._rafId = null;
    this._lastTs = null;
    this._webglReady = false;
    this._trackKey = '';
    this._curve = null;
    this._carMeshes = [null, null];
    this._carKey = '';
    this._camLookTarget = null;
    this._smoothTan = null;
    this._camSnapNext = true;

    this._initThree();
    this._bindEvents();
    this.syncFromStore();
    this.draw();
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
    this.scene.background = new THREE.Color(0x0b0c10);
    this._chaseFog = new THREE.FogExp2(0x0b0c10, 0.0032);
    this._overviewFog = new THREE.FogExp2(0x0b0c10, 0.00012);
    this.scene.fog = this._chaseFog;

    this.camera = new THREE.PerspectiveCamera(CHASE_FOV, 16 / 9, 0.5, 5000);
    this._camLookTarget = new THREE.Vector3();
    this._smoothTan = new THREE.Vector3(0, 0, 1);

    // Night circuit lighting with clear rear-car contrast
    this.scene.add(new THREE.HemisphereLight(0xdbeafe, 0x18181b, 0.78));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.95);
    keyLight.position.set(140, 240, 110);
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.45);
    fillLight.position.set(-100, 130, -120);
    this.scene.add(fillLight);

    // Dark night ground plane
    const groundGeo = new THREE.PlaneGeometry(14000, 14000);
    const groundMat = new THREE.MeshLambertMaterial({ color: 0x111318 });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    this.scene.add(ground);

    // 1-draw-call procedural night-sky dome (horizon glow -> zenith)
    const skyGeo = new THREE.SphereGeometry(2600, 16, 12);
    const skyPos = skyGeo.attributes.position;
    const skyColors = new Float32Array(skyPos.count * 3);
    const cHorizon = new THREE.Color(0x1b2436);
    const cMid = new THREE.Color(0x0e121c);
    const cZenith = new THREE.Color(0x07080c);
    const tmpCol = new THREE.Color();
    for (let i = 0; i < skyPos.count; i++) {
      const ny = Math.max(0, Math.min(1, skyPos.getY(i) / 2600));
      if (ny < 0.25) {
        tmpCol.copy(cHorizon).lerp(cMid, ny / 0.25);
      } else {
        tmpCol.copy(cMid).lerp(cZenith, (ny - 0.25) / 0.75);
      }
      skyColors[i * 3] = tmpCol.r;
      skyColors[i * 3 + 1] = tmpCol.g;
      skyColors[i * 3 + 2] = tmpCol.b;
    }
    skyGeo.setAttribute('color', new THREE.BufferAttribute(skyColors, 3));
    const skyMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));

    this._trackGroup = new THREE.Group();
    this.scene.add(this._trackGroup);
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

    this.resetBtn?.addEventListener('click', () => {
      this.reset();
    });

    for (const btn of this.speedBtns) {
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.simSpeed);
        this.setSpeed(s);
      });
    }

    for (const btn of this.camBtns) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.simCam;
        if (!['car1', 'car2', 'overview'].includes(mode)) return;
        this.setCameraMode(mode);
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.playing) this.pause();
    });

    window.addEventListener('resize', () => {
      if (store.state.viewMode === 'sim') this.draw();
    });

    if (typeof window.ResizeObserver === 'function' && this.canvasWrap) {
      this._resizeObserver = new window.ResizeObserver(() => {
        if (store.state.viewMode === 'sim' && !this.playing) {
          this.draw();
        }
      });
      this._resizeObserver.observe(this.canvasWrap);
    }
  }

  setSpeed(s) {
    if (![1, 4, 16].includes(s)) return;
    this.speed = s;
    for (const b of this.speedBtns) {
      b.classList.toggle('active', Number(b.dataset.simSpeed) === s);
    }
  }

  setCameraMode(mode) {
    this.cameraMode = mode;
    for (const b of this.camBtns) {
      b.classList.toggle('active', b.dataset.simCam === mode);
    }
    if (this._webglReady) {
      this.scene.fog = mode === 'overview' ? this._overviewFog : this._chaseFog;
    }
    this._camSnapNext = true;
    this.draw();
  }

  _getCars() {
    const laps = store.state.telemetry?.laps || [];
    if (laps.length >= 2) {
      const l1 = laps[0];
      const l2 = laps[1];
      const t1 = Number(l1.lap_duration_s ?? l1.lap_duration);
      const t2 = Number(l2.lap_duration_s ?? l2.lap_duration);
      return [
        {
          code: l1.driver_code || DEFAULT_CAR1.code,
          lapTime: Number.isFinite(t1) && t1 > 0 ? t1 : DEFAULT_CAR1.lapTime,
          color: l1.team_colour ? `#${String(l1.team_colour).replace('#', '')}` : DEFAULT_CAR1.color,
          lapId: l1.lap_id,
          lap: l1,
        },
        {
          code: l2.driver_code || DEFAULT_CAR2.code,
          lapTime: Number.isFinite(t2) && t2 > 0 ? t2 : DEFAULT_CAR2.lapTime,
          color: l2.team_colour ? `#${String(l2.team_colour).replace('#', '')}` : DEFAULT_CAR2.color,
          lapId: l2.lap_id,
          lap: l2,
        },
      ];
    }
    return [
      { ...DEFAULT_CAR1, lap: laps[0] || null },
      { ...DEFAULT_CAR2, lap: laps[1] || null },
    ];
  }

  _rebuildTrackIfNeeded() {
    const THREE = window.THREE;
    if (!this._webglReady || !THREE) return;
    const telemetry = store.state.telemetry;
    const laps = telemetry?.laps || [];
    const refLap = laps.find((l) => l.lap_id === telemetry?.reference_lap_id) || laps[0];
    const xs = refLap?.x;
    const ys = refLap?.y;
    if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length < 10) return;

    const key = `${refLap.lap_id || 'ref'}:${xs.length}:${xs[0]}:${ys[0]}`;
    if (key === this._trackKey) return;
    this._trackKey = key;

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
    // Prevent start/end overlap or backtracking twist in closed CatmullRomCurve3
    const d01 = rawPts.length >= 2 ? rawPts[1].clone().sub(rawPts[0]).normalize() : null;
    while (rawPts.length > 20) {
      const last = rawPts[rawPts.length - 1];
      const dist = last.distanceTo(rawPts[0]);
      const toStart = rawPts[0].clone().sub(last).normalize();
      if (dist < 6.0 || (d01 && toStart.dot(d01) < 0.35)) {
        rawPts.pop();
      } else {
        break;
      }
    }
    if (rawPts.length < 10) return;

    this._curve = new THREE.CatmullRomCurve3(rawPts, true, 'centripetal');
    const sampledPts = [];
    const sampledTangents = [];
    for (let i = 0; i < CURVE_SAMPLES; i += 1) {
      const u = i / CURVE_SAMPLES;
      sampledPts.push(this._curve.getPointAt(u));
      sampledTangents.push(this._curve.getTangentAt(u).normalize());
    }

    // Asphalt ribbon
    const asphaltGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, TRACK_HALF_W, 0.04);
    const asphaltMat = new THREE.MeshLambertMaterial({
      color: 0x34373f,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
    asphaltMesh.frustumCulled = false;
    this._trackGroup.add(asphaltMesh);

    // White edge lines
    const edgeMat = new THREE.MeshBasicMaterial({
      color: 0xe5e7eb,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const leftEdgeGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.16, 0.06, -(TRACK_HALF_W - 0.35));
    const rightEdgeGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.16, 0.06, TRACK_HALF_W - 0.35);
    const leftEdgeMesh = new THREE.Mesh(leftEdgeGeo, edgeMat);
    const rightEdgeMesh = new THREE.Mesh(rightEdgeGeo, edgeMat);
    leftEdgeMesh.frustumCulled = false;
    rightEdgeMesh.frustumCulled = false;
    this._trackGroup.add(leftEdgeMesh);
    this._trackGroup.add(rightEdgeMesh);

    // Thin red/white corner kerbs
    const kerbGeo = buildKerbGeometry(THREE, sampledPts, sampledTangents, TRACK_HALF_W);
    const kerbMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const kerbMesh = new THREE.Mesh(kerbGeo, kerbMat);
    kerbMesh.frustumCulled = false;
    this._trackGroup.add(kerbMesh);

    // Start / Finish chequered line
    this._trackGroup.add(buildStartFinishMesh(THREE, sampledPts[0], sampledTangents[0], TRACK_HALF_W));
    this._camSnapNext = true;
  }

  _rebuildCarsIfNeeded(c1, c2) {
    const THREE = window.THREE;
    if (!this._webglReady || !THREE) return;
    const leaderIsCar1 = c1.lapTime <= c2.lapTime;
    const key = `${c1.color}:${c2.color}:${leaderIsCar1}`;
    if (key === this._carKey) return;
    this._carKey = key;

    while (this._carsGroup.children.length > 0) {
      this._carsGroup.children.pop();
    }

    this._carMeshes = [
      createF1CarMesh(THREE, c1.color, !leaderIsCar1),
      createF1CarMesh(THREE, c2.color, leaderIsCar1),
    ];
    this._carsGroup.add(this._carMeshes[0]);
    this._carsGroup.add(this._carMeshes[1]);
  }

  _getLeaderTime(c1, c2) {
    if (!c1 || !c2) {
      const [a, b] = this._getCars();
      return Math.min(a.lapTime, b.lapTime);
    }
    return Math.min(c1.lapTime, c2.lapTime);
  }

  _hasComparison() {
    return (store.state.telemetry?.laps || []).length >= 2;
  }

  _setControlsEnabled(enabled) {
    const controls = [this.playBtn, this.resetBtn, ...this.camBtns, ...this.speedBtns];
    for (const btn of controls) {
      if (btn) btn.disabled = !enabled;
    }
  }

  _renderEmptyState() {
    this.elapsedSec = 0;
    this.pause();
    this._setControlsEnabled(false);
    if (this.subtitleEl) {
      this.subtitleEl.textContent = 'Select two drivers in the left panel to compare laps in 3D';
    }
    if (this.camCar1Btn) this.camCar1Btn.textContent = 'Follow Car 1';
    if (this.camCar2Btn) this.camCar2Btn.textContent = 'Follow Car 2';
    if (this.lapReadout) this.lapReadout.textContent = '—';
    odometerUpdate(this.gapReadout, '—', { animate: false });
    this.emptyOverlayEl?.classList.remove('hidden');
    for (const tag of this.tagEls) tag?.classList.add('hidden');
    if (this._carsGroup) this._carsGroup.visible = false;
    if (this._trackGroup) this._trackGroup.visible = false;

    this.carEls.forEach((els, idx) => {
      if (!els) return;
      if (els.card) els.card.style.setProperty('--car-accent', '#475569');
      if (els.dot) els.dot.style.background = '#64748b';
      if (els.name) els.name.textContent = `Driver ${idx + 1}`;
      if (els.sector) els.sector.textContent = '—';
      if (els.speed) els.speed.textContent = '—';
      if (els.gear) els.gear.textContent = '—';
      if (els.rpm) els.rpm.textContent = '—';
      if (els.throttleVal) els.throttleVal.textContent = '—';
      if (els.throttleBar) els.throttleBar.style.width = '0%';
      if (els.brake) {
        els.brake.textContent = 'BRAKE —';
        els.brake.classList.remove('brake-on');
      }
      if (els.drs) {
        els.drs.textContent = 'DRS —';
        els.drs.classList.remove('drs-on');
      }
    });

    if (this._webglReady && this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  syncFromStore() {
    if (!this._hasComparison()) {
      this._simKey = null;
      this._renderEmptyState();
      return;
    }
    this.emptyOverlayEl?.classList.add('hidden');
    this._setControlsEnabled(true);
    if (this._carsGroup) this._carsGroup.visible = true;
    if (this._trackGroup) this._trackGroup.visible = true;

    const [c1, c2] = this._getCars();
    const simKey = `${c1.code}:${c1.lapTime}:${c1.lapId || ''}:${c2.code}:${c2.lapTime}:${c2.lapId || ''}`;
    if (this._simKey !== simKey) {
      this.elapsedSec = 0;
      this.pause();
      this._camSnapNext = true;
      this.setSpeed(1);
      this.cameraMode = c1.lapTime <= c2.lapTime ? 'car1' : 'car2';
      for (const b of this.camBtns) {
        b.classList.toggle('active', b.dataset.simCam === this.cameraMode);
      }
      if (this._webglReady) {
        this.scene.fog = this.cameraMode === 'overview' ? this._overviewFog : this._chaseFog;
      }
    }
    this._simKey = simKey;
    if (this.subtitleEl) {
      const banner = document.getElementById('active-session-banner')?.textContent || '2023 Bahrain GP';
      this.subtitleEl.textContent = `${banner} · ${c1.code} (${formatLapTime(c1.lapTime)}) vs ${c2.code} (${formatLapTime(c2.lapTime)})`;
    }
    if (this.camCar1Btn) this.camCar1Btn.textContent = `Follow ${c1.code}`;
    if (this.camCar2Btn) this.camCar2Btn.textContent = `Follow ${c2.code}`;

    [c1, c2].forEach((car, i) => {
      const els = this.carEls[i];
      if (els?.card) els.card.style.setProperty('--car-accent', car.color);
      if (els?.dot) els.dot.style.background = car.color;
      if (els?.name) els.name.textContent = car.code;
      const tag = this.tagEls[i];
      if (tag) {
        tag.textContent = car.code;
        tag.style.setProperty('--tag-color', car.color);
      }
    });

    this._rebuildTrackIfNeeded();
    this._rebuildCarsIfNeeded(c1, c2);
    this._updateReadouts(c1, c2);
    this.draw();
  }

  play() {
    if (this.playing || !this._hasComparison()) return;
    const [c1, c2] = this._getCars();
    const leaderTime = this._getLeaderTime(c1, c2);
    if (this.elapsedSec >= leaderTime) {
      this.elapsedSec = 0;
    }
    this.playing = true;
    if (this.playBtn) this.playBtn.textContent = 'Pause';
    this._lastTs = null;
    this._fpsFrames = 0;
    this._fpsLastTs = performance.now();

    const tick = (ts) => {
      if (!this.playing || document.hidden || store.state.viewMode !== 'sim') {
        this.pause();
        return;
      }
      const [car1, car2] = this._getCars();
      const maxTime = this._getLeaderTime(car1, car2);
      let dt = 0;
      if (this._lastTs !== null) {
        dt = Math.min(0.1, (ts - this._lastTs) / 1000);
        this.elapsedSec = Math.min(maxTime, this.elapsedSec + dt * this.speed);
      }
      this._lastTs = ts;

      this._fpsFrames += 1;
      if (ts - this._fpsLastTs >= 500) {
        this.fps = Math.round((this._fpsFrames * 1000) / (ts - this._fpsLastTs));
        this._fpsFrames = 0;
        this._fpsLastTs = ts;
      }

      this.draw(dt);
      if (this.elapsedSec >= maxTime) {
        this.pause();
        return;
      }
      this._rafId = window.requestAnimationFrame(tick);
    };
    this._rafId = window.requestAnimationFrame(tick);
  }

  pause() {
    this.playing = false;
    const leaderTime = this._getLeaderTime();
    if (this.playBtn) {
      this.playBtn.textContent = this.elapsedSec >= leaderTime ? 'Replay' : 'Play';
    }
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._lastTs = null;
  }

  reset() {
    this.elapsedSec = 0;
    this.pause();
    this.setSpeed(1);
    const [c1, c2] = this._getCars();
    this.setCameraMode(c1.lapTime <= c2.lapTime ? 'car1' : 'car2');
  }

  onViewActivated() {
    this.syncFromStore();
    this._camSnapNext = true;
    this.draw();
    window.requestAnimationFrame(() => {
      if (store.state.viewMode === 'sim') {
        this._camSnapNext = true;
        this.draw();
      }
    });
  }

  _updateCarTelemetry(car, pct, els) {
    if (!els) return;
    const secNum = pct < 0.3333 ? 1 : pct < 0.6667 ? 2 : 3;
    if (els.sector) els.sector.textContent = `Sector ${secNum}`;

    const lap = car.lap;
    const speedVal = interpScalar(lap?.speed, pct);
    const gearVal = interpScalar(lap?.gear, pct);
    const rpmVal = interpScalar(lap?.rpm, pct);
    const throttleVal = interpScalar(lap?.throttle, pct);
    const brakeVal = interpScalar(lap?.brake, pct);
    const drsVal = interpScalar(lap?.drs, pct);

    if (els.speed) {
      els.speed.textContent = speedVal !== null ? String(Math.round(speedVal)) : '—';
    }
    if (els.gear) {
      els.gear.textContent = gearVal !== null ? String(Math.max(1, Math.min(8, Math.round(gearVal)))) : '—';
    }
    if (els.rpm) {
      els.rpm.textContent = rpmVal !== null ? Math.round(rpmVal).toLocaleString('en-US') : '—';
    }
    if (els.throttleVal || els.throttleBar) {
      if (throttleVal !== null) {
        const clamped = Math.max(0, Math.min(100, Math.round(throttleVal)));
        if (els.throttleVal) els.throttleVal.textContent = `${clamped}%`;
        if (els.throttleBar) els.throttleBar.style.width = `${clamped}%`;
      } else {
        if (els.throttleVal) els.throttleVal.textContent = '—';
        if (els.throttleBar) els.throttleBar.style.width = '0%';
      }
    }
    if (els.brake) {
      if (brakeVal === null) {
        els.brake.textContent = 'BRAKE —';
        els.brake.classList.remove('brake-on');
      } else {
        const on = brakeVal >= 0.5;
        els.brake.textContent = on ? 'BRAKE ON' : 'BRAKE OFF';
        els.brake.classList.toggle('brake-on', on);
      }
    }
    if (els.drs) {
      if (drsVal === null) {
        els.drs.textContent = 'DRS —';
        els.drs.classList.remove('drs-on');
      } else {
        const on = drsVal >= 0.5;
        els.drs.textContent = on ? 'DRS ON' : 'DRS OFF';
        els.drs.classList.toggle('drs-on', on);
      }
    }
  }

  _updateReadouts(c1, c2) {
    const leaderTime = Math.min(c1.lapTime, c2.lapTime);
    const slowerTime = Math.max(c1.lapTime, c2.lapTime);
    const clampedElapsed = Math.max(0, Math.min(this.elapsedSec, leaderTime));
    const pct1 = Math.max(0, Math.min(1, clampedElapsed / c1.lapTime));
    const pct2 = Math.max(0, Math.min(1, clampedElapsed / c2.lapTime));
    const maxGap = Math.max(0, slowerTime - leaderTime);
    const gapSec = Math.min(maxGap, Math.abs(clampedElapsed / c1.lapTime - clampedElapsed / c2.lapTime) * slowerTime);

    const l1 = c1.lap?.lap_number;
    const l2 = c2.lap?.lap_number;
    if (this.lapReadout) {
      this.lapReadout.textContent = l1 && l2 ? `${c1.code} L${l1} vs ${c2.code} L${l2}` : `${c1.code} vs ${c2.code}`;
    }
    const isDiscrete = !this.playing && (this.elapsedSec === 0 || this.elapsedSec >= leaderTime);
    odometerUpdate(this.gapReadout, `+${gapSec.toFixed(3)}s`, { animate: isDiscrete });

    this._updateCarTelemetry(c1, pct1, this.carEls[0]);
    this._updateCarTelemetry(c2, pct2, this.carEls[1]);
  }

  _projectTag(worldPos, width, height) {
    if (!worldPos) return null;
    const THREE = window.THREE;
    const yOff = this.cameraMode === 'overview' ? 3.5 : 1.05;
    const v = new THREE.Vector3(worldPos.x, worldPos.y + yOff, worldPos.z);
    v.project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    const sx = (v.x * 0.5 + 0.5) * width;
    const sy = (-v.y * 0.5 + 0.5) * height;
    if (sx < -30 || sx > width + 30 || sy < -20 || sy > height + 20) return null;
    return {
      x: Math.max(28, Math.min(width - 28, sx)),
      y: Math.max(26, Math.min(height - 8, sy)),
    };
  }

  _updateProjectedTags(poses, width, height) {
    const p1 = this._projectTag(poses[0]?.pos, width, height);
    const p2 = this._projectTag(poses[1]?.pos, width, height);
    if (p1 && p2 && Math.abs(p1.x - p2.x) < 42 && Math.abs(p1.y - p2.y) < 18) {
      p2.y = Math.max(22, p1.y - 24);
    }
    [p1, p2].forEach((pt, idx) => {
      const el = this.tagEls[idx];
      if (!el) return;
      if (!pt) {
        el.classList.add('hidden');
      } else {
        el.classList.remove('hidden');
        el.style.left = `${pt.x}px`;
        el.style.top = `${pt.y}px`;
      }
    });
  }

  draw(dt = 0) {
    if (!this._hasComparison()) {
      this._renderEmptyState();
      return;
    }
    const [c1, c2] = this._getCars();
    this._updateReadouts(c1, c2);

    if (!this._webglReady || !this.canvasWrap || !this.renderer) return;
    const rect = this.canvasWrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);

    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    if (!this._curve) {
      this._rebuildTrackIfNeeded();
      if (!this._curve) {
        this.renderer.render(this.scene, this.camera);
        return;
      }
    }

    this._rebuildCarsIfNeeded(c1, c2);

    const leaderTime = this._getLeaderTime(c1, c2);
    const clampedElapsed = Math.max(0, Math.min(this.elapsedSec, leaderTime));
    const pct1 = Math.max(0, Math.min(1, clampedElapsed / c1.lapTime));
    const pct2 = Math.max(0, Math.min(1, clampedElapsed / c2.lapTime));
    const pcts = [pct1, pct2];
    const poses = [];

    const leaderIsCar1 = c1.lapTime <= c2.lapTime;
    for (let i = 0; i < 2; i += 1) {
      const u = pcts[i] >= 1 ? 0 : pcts[i];
      const pos = this._curve.getPointAt(u);
      const tan = this._curve.getTangentAt(u).normalize();
      // At start line before Play, stagger the ghost car slightly so it doesn't tint the leader pink
      if (this.elapsedSec === 0 && ((i === 1 && leaderIsCar1) || (i === 0 && !leaderIsCar1))) {
        const nx = -tan.z;
        const nz = tan.x;
        pos.x += nx * 1.65 - tan.x * 2.2;
        pos.z += nz * 1.65 - tan.z * 2.2;
      }
      const mesh = this._carMeshes[i];
      if (mesh) {
        mesh.scale.setScalar(this.cameraMode === 'overview' ? CAR_SCALE * 5.0 : CAR_SCALE);
        mesh.position.copy(pos);
        mesh.lookAt(pos.x + tan.x, pos.y, pos.z + tan.z);
      }
      poses.push({ pos, tan });
    }

    const THREE = window.THREE;
    if (this.cameraMode === 'overview') {
      const halfSpan = Math.max(this._trackHalfSpanX || 400, this._trackHalfSpanZ || 400, 300);
      const desiredPos = new THREE.Vector3(0, halfSpan * 2.45, halfSpan * 0.65);
      const desiredLook = new THREE.Vector3(0, 0, 0);
      if (this._camSnapNext || dt <= 0) {
        this.camera.position.copy(desiredPos);
        this._camLookTarget.copy(desiredLook);
        this._camSnapNext = false;
      } else {
        const alpha = 1 - Math.exp(-6 * dt);
        this.camera.position.lerp(desiredPos, alpha);
        this._camLookTarget.lerp(desiredLook, alpha);
      }
      this.camera.lookAt(this._camLookTarget);
    } else {
      const targetIdx = this.cameraMode === 'car2' ? 1 : 0;
      const { pos, tan } = poses[targetIdx];
      if (this._camSnapNext || dt <= 0) {
        this._smoothTan.copy(tan);
        this._camSnapNext = false;
      } else {
        const alpha = 1 - Math.exp(-10 * dt);
        this._smoothTan.lerp(tan, alpha).normalize();
      }
      this.camera.position.set(
        pos.x - this._smoothTan.x * CHASE_CAM_BACK,
        CHASE_CAM_HEIGHT,
        pos.z - this._smoothTan.z * CHASE_CAM_BACK,
      );
      this._camLookTarget.set(
        pos.x + this._smoothTan.x * CHASE_LOOK_AHEAD,
        CHASE_LOOK_HEIGHT,
        pos.z + this._smoothTan.z * CHASE_LOOK_AHEAD,
      );
      this.camera.lookAt(this._camLookTarget);
    }

    this.renderer.render(this.scene, this.camera);
    this._updateProjectedTags(poses, width, height);
  }
}
