/**
 * PitWall Tempo — Sim View Controller (Overhead Replay Edition)
 * Three.js overhead angled comparison replay for Lap-by-Lap and Fastest-Clean modes.
 * Follows DESIGN.md Ferrari tokens (#181818, #da291c) and Iris Xe caps (pixelRatio <= 1.5, no shadows).
 */
import { store, getCompoundMeta, getSessionKind, normalizeHexColor } from './state.js';
import { odometerUpdate } from './microInteractions.js';
import {
  fetchLapReplay,
  fetchLapIndex,
  buildLapReplaySession,
  buildFastestCleanSession,
  buildLapIndexTimeline,
  computeRaceClockOffsets,
  computeDistanceGapSec,
  computeSampleHeadingTangent,
  formatSimGapLabel,
  gridCorrectionBlendWeight,
  resolveStandingGridStartCorrection,
  sampleDriverAtTime,
} from './simReplay.js';

const WORLD_SPAN = 1400;
const TRACK_HALF_W = 4.6;
const RUNOFF_HALF_W = 15.5;
const CURVE_SAMPLES = 720;
const CAM_FOV = 48;
const MAX_BOTH_FRAME_SPAN = 1600;
const MAX_LAP_CACHE_SIZE = 8;
const TRAIL_WINDOW_SEC = 7.5;
const TRAIL_SEGMENTS = 72;

const RED_BULL_NAVY_BODY = '#16224A';
const RED_BULL_NAVY_TRAIL = '#2B59C3';

function _hexToRgb(hex) {
  const norm = normalizeHexColor(hex, '#38BDF8').slice(1);
  return [
    Number.parseInt(norm.slice(0, 2), 16),
    Number.parseInt(norm.slice(2, 4), 16),
    Number.parseInt(norm.slice(4, 6), 16),
  ];
}

function _colorDist(hexA, hexB) {
  const [r1, g1, b1] = _hexToRgb(hexA);
  const [r2, g2, b2] = _hexToRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function _isRedBullDriver(drv, rawHex) {
  const code = String(drv?.code || '').toUpperCase();
  const num = Number(drv?.number);
  const hex = normalizeHexColor(rawHex, '').toUpperCase();
  if (code === 'VER' || code === 'PER' || code === 'LAW' || code === 'TSU') {
    if (hex === '#3671C6' || hex === '#1E41FF' || hex === '#0600EF' || hex === '#1E5BC6') return true;
  }
  if (code === 'VER' && (num === 1 || num === 33 || !num)) return true;
  return hex === '#3671C6' || hex === '#1E41FF' || hex === '#0600EF';
}

function _resolveDriverVisuals(d1, d2) {
  const raw1 = normalizeHexColor(d1?.color, '#22D3EE');
  const raw2 = normalizeHexColor(d2?.color, '#F97316');
  const rb1 = _isRedBullDriver(d1, raw1);
  const rb2 = _isRedBullDriver(d2, raw2);

  const body1 = rb1 ? RED_BULL_NAVY_BODY : raw1;
  const trail1 = rb1 ? RED_BULL_NAVY_TRAIL : raw1;
  const body2 = rb2 ? RED_BULL_NAVY_BODY : raw2;
  let trail2 = rb2 ? RED_BULL_NAVY_TRAIL : raw2;

  const isTeammate = _colorDist(raw1, raw2) < 42 || (rb1 && rb2);
  let accent2 = null;
  if (isTeammate) {
    // Give 2nd car a crisp high-contrast trail/badge/T-cam accent so teammates read apart
    const isWarm = _colorDist(trail1, '#F59E0B') < 110 || _colorDist(trail1, '#EF4444') < 110;
    trail2 = isWarm ? '#38BDF8' : '#FACC15';
    accent2 = trail2;
  }

  return [
    { bodyColor: body1, trailColor: trail1, accentColor: rb1 ? '#FACC15' : null, isTeammate },
    { bodyColor: body2, trailColor: trail2, accentColor: accent2 || (rb2 ? '#FACC15' : null), isTeammate },
  ];
}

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

let _contactShadowTex = null;
function getContactShadowTexture(THREE) {
  if (_contactShadowTex) return _contactShadowTex;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0, 0, 0, 0.85)');
    g.addColorStop(0.55, 'rgba(0, 0, 0, 0.45)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  _contactShadowTex = new THREE.CanvasTexture(canvas);
  return _contactShadowTex;
}

function createF1CarMesh(THREE, hexColor, isSecondCar, accentColor = null) {
  const group = new THREE.Group();

  // True team colours without emissive/specular washout
  const bodyMat = new THREE.MeshPhongMaterial({
    color: hexColor,
    shininess: 18,
    specular: 0x111111,
  });
  const carbonMat = new THREE.MeshPhongMaterial({
    color: 0x16181e,
    emissive: 0x050608,
    emissiveIntensity: 0.22,
    shininess: 26,
    specular: 0x242830,
  });
  const cockpitMat = new THREE.MeshBasicMaterial({ color: 0x07080b });
  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x040507,
    side: THREE.BackSide,
  });
  const tyreMat = new THREE.MeshPhongMaterial({
    color: 0x090a0d,
    shininess: 14,
    specular: 0x1a1d24,
  });
  const rimMat = new THREE.MeshPhongMaterial({
    color: 0xe2e8f0,
    emissive: 0x475569,
    emissiveIntensity: 0.12,
    shininess: 70,
  });
  const helmetMat = new THREE.MeshPhongMaterial({
    color: 0xf8fafc,
    emissive: 0x94a3b8,
    emissiveIntensity: 0.18,
  });
  const tCamMat = new THREE.MeshBasicMaterial({
    color: isSecondCar ? (accentColor || 0xfacc15) : 0x18181b,
  });
  const accentMat = accentColor
    ? new THREE.MeshBasicMaterial({ color: accentColor })
    : null;
  const rainLightMat = new THREE.MeshBasicMaterial({ color: 0xff1e1e });

  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, withOutline = false) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    group.add(m);
    if (withOutline) {
      const o = new THREE.Mesh(geo, outlineMat);
      o.position.copy(m.position);
      o.rotation.copy(m.rotation);
      o.scale.set(1.06, 1.06, 1.03);
      group.add(o);
    }
    return m;
  };

  // Grounded radial contact shadow (no shadow maps)
  const shadowGeo = new THREE.PlaneGeometry(2.65, 5.5);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: getContactShadowTexture(THREE),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  add(shadowGeo, shadowMat, 0, 0.012, 0.02, -Math.PI / 2, 0, 0);

  // Floor / plank
  add(new THREE.BoxGeometry(1.58, 0.07, 4.10), carbonMat, 0, 0.14, -0.05, 0, 0, 0, true);

  // Main monocoque & tapered nose (+Z is forward)
  add(new THREE.BoxGeometry(0.68, 0.36, 1.85), bodyMat, 0, 0.36, 0.15, 0, 0, 0, true);
  add(new THREE.CylinderGeometry(0.11, 0.32, 1.85, 8), bodyMat, 0, 0.29, 1.75, Math.PI / 2, 0, 0, true);

  // Sidepods
  add(new THREE.BoxGeometry(0.42, 0.30, 0.50), bodyMat, -0.47, 0.33, 0.34, 0, 0.05, 0, true);
  add(new THREE.BoxGeometry(0.42, 0.30, 0.50), bodyMat, 0.47, 0.33, 0.34, 0, -0.05, 0, true);
  add(new THREE.CylinderGeometry(0.13, 0.25, 1.55, 8), bodyMat, -0.40, 0.31, -0.58, Math.PI / 2, 0.14, 0, true);
  add(new THREE.CylinderGeometry(0.13, 0.25, 1.55, 8), bodyMat, 0.40, 0.31, -0.58, Math.PI / 2, -0.14, 0, true);

  // Engine cover, shark fin & F1 T-cam identifier
  add(new THREE.CylinderGeometry(0.11, 0.27, 1.65, 8), bodyMat, 0, 0.49, -1.15, Math.PI / 2, 0, 0);
  add(new THREE.BoxGeometry(0.05, 0.36, 1.15), bodyMat, 0, 0.70, -1.25);
  add(new THREE.BoxGeometry(isSecondCar ? 0.52 : 0.42, 0.09, 0.14), tCamMat, 0, 0.87, -0.35);
  if (accentMat) {
    add(new THREE.BoxGeometry(0.14, 0.04, 0.75), accentMat, 0, 0.48, 1.85);
    add(new THREE.BoxGeometry(1.38, 0.05, 0.10), accentMat, 0, 0.99, -2.24, -0.14, 0, 0);
  }

  // Airbox intake & crisp cockpit recess
  add(new THREE.BoxGeometry(0.28, 0.22, 0.36), carbonMat, 0, 0.67, -0.35);
  add(new THREE.BoxGeometry(0.46, 0.12, 0.72), cockpitMat, 0, 0.50, 0.22);

  // Helmet & halo
  add(new THREE.SphereGeometry(0.17, 10, 8), helmetMat, 0, 0.60, 0.12);
  add(new THREE.TorusGeometry(0.25, 0.038, 6, 14, Math.PI), carbonMat, 0, 0.64, 0.22, Math.PI / 2, 0, 0);
  add(new THREE.BoxGeometry(0.055, 0.055, 0.42), carbonMat, 0, 0.64, 0.46);

  // Front wing & endplates
  add(new THREE.BoxGeometry(2.20, 0.06, 0.54), bodyMat, 0, 0.16, 2.48, 0, 0, 0, true);
  add(new THREE.BoxGeometry(0.06, 0.24, 0.62), carbonMat, -1.08, 0.24, 2.45);
  add(new THREE.BoxGeometry(0.06, 0.24, 0.62), carbonMat, 1.08, 0.24, 2.45);

  // Rear wing
  add(new THREE.BoxGeometry(1.38, 0.06, 0.36), bodyMat, 0, 0.94, -2.24, -0.14, 0, 0, true);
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
        vec3 glow = min(vec3(1.0), uColor * 1.45 + vec3(0.08));
        gl_FragColor = vec4(glow, vAlpha);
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
  const normals = new Float32Array((n + 1) * 2 * 3);
  const indices = [];

  const nxArr = new Float64Array(n);
  const nzArr = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = tangents[i];
    const len = Math.hypot(t.x, t.z) || 1;
    nxArr[i] = -t.z / len;
    nzArr[i] = t.x / len;
  }

  // Per-vertex signed lateral offsets from centerline: left (offL) <= right (offR)
  const offL = new Float64Array(n);
  const offR = new Float64Array(n);
  const targetL = centerShift - halfWidth;
  const targetR = centerShift + halfWidth;
  for (let i = 0; i < n; i += 1) {
    offL[i] = targetL;
    offR[i] = targetR;
  }

  // Iterative curvature-safe offset clamping: prevents inner-edge foldover,
  // crossed quads, and inverted triangles when corner radius < |offset|.
  const clampEdge = (offArr, passes = 10) => {
    for (let pass = 0; pass < passes; pass += 1) {
      let changed = false;
      for (let i = 0; i < n; i += 1) {
        const j = (i + 1) % n;
        const p0 = points[i];
        const p1 = points[j];
        const dx = p1.x - p0.x;
        const dz = p1.z - p0.z;
        const ds = Math.hypot(dx, dz);
        if (ds < 1e-6) continue;
        const ux = dx / ds;
        const uz = dz / ds;

        const q0x = p0.x + nxArr[i] * offArr[i];
        const q0z = p0.z + nzArr[i] * offArr[i];
        const q1x = p1.x + nxArr[j] * offArr[j];
        const q1z = p1.z + nzArr[j] * offArr[j];
        const proj = (q1x - q0x) * ux + (q1z - q0z) * uz;
        const minProj = ds * 0.15;
        if (proj < minProj) {
          // Pull both endpoints toward centerline proportionally to clear the fold
          const scale = Math.max(0.0, (ds - minProj) / Math.max(1e-6, ds - proj)) * 0.9;
          const nextI = offArr[i] * scale;
          const nextJ = offArr[j] * scale;
          if (Math.abs(nextI - offArr[i]) > 1e-4 || Math.abs(nextJ - offArr[j]) > 1e-4) {
            offArr[i] = nextI;
            offArr[j] = nextJ;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  };

  // Compute safe non-folding offsets, smooth dips for clean visual transitions,
  // then re-clamp strictly so smoothing never re-introduces a foldover.
  clampEdge(offL, 8);
  clampEdge(offR, 8);
  const smooth = (offArr) => {
    const tmp = new Float64Array(n);
    for (let s = 0; s < 2; s += 1) {
      for (let i = 0; i < n; i += 1) {
        const iP = (i - 1 + n) % n;
        const iN = (i + 1) % n;
        tmp[i] = 0.25 * offArr[iP] + 0.5 * offArr[i] + 0.25 * offArr[iN];
      }
      offArr.set(tmp);
    }
  };
  smooth(offL);
  smooth(offR);

  // Preserve positive ribbon width by expanding toward the centerline (away from clamped edge)
  const minW = Math.min(halfWidth * 0.4, 0.2);
  for (let i = 0; i < n; i += 1) {
    if (offR[i] - offL[i] < minW) {
      if (Math.abs(offR[i]) >= Math.abs(offL[i])) {
        offL[i] = offR[i] - minW;
      } else {
        offR[i] = offL[i] + minW;
      }
    }
  }

  // Final strict pass guarantees zero crossed quads and zero flipped triangles
  clampEdge(offL, 12);
  clampEdge(offR, 12);
  // Guarantee left <= right everywhere without pushing past clamped limits
  for (let i = 0; i < n; i += 1) {
    if (offL[i] > offR[i]) {
      const mid = 0.5 * (offL[i] + offR[i]);
      offL[i] = mid;
      offR[i] = mid;
    }
  }

  for (let i = 0; i <= n; i += 1) {
    const idx = i % n;
    const p = points[idx];
    const nx = nxArr[idx];
    const nz = nzArr[idx];

    const base = i * 6;
    positions[base] = p.x + nx * offL[idx];
    positions[base + 1] = yOffset;
    positions[base + 2] = p.z + nz * offL[idx];
    positions[base + 3] = p.x + nx * offR[idx];
    positions[base + 4] = yOffset;
    positions[base + 5] = p.z + nz * offR[idx];

    // Flat horizontal track ribbons always face straight up (+Y) to avoid inverted Lambert shading
    normals[base] = 0;
    normals[base + 1] = 1;
    normals[base + 2] = 0;
    normals[base + 3] = 0;
    normals[base + 4] = 1;
    normals[base + 5] = 0;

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
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);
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
        ax + anx * innerOff, 0.08, az + anz * innerOff,
        ax + anx * outerOff, 0.08, az + anz * outerOff,
        bx + bnx * innerOff, 0.08, bz + bnz * innerOff,
        bx + bnx * outerOff, 0.08, bz + bnz * outerOff,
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
        posList.push(p0.x + nx * w + t0.x * f, 0.09, p0.z + nz * w + t0.z * f);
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
    this.explainerEl = this.workspace?.querySelector('.sim-explainer') || null;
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

    this.replayMode = store.state.simMode === 'fastest' ? 'fastest' : 'lap'; // 'lap' | 'fastest'
    this.syncMode = store.state.simSync === 'ghost' ? 'ghost' : 'race'; // 'race' | 'ghost'
    this._preferredRaceSyncMode = 'race';
    this._sessionLoadError = null;
    let savedCont = null;
    try {
      savedCont = window.localStorage?.getItem('pitwall_sim_continuous');
    } catch (_) {
      // ignore storage failure
    }
    this.continuous = savedCont === null ? true : savedCont === '1';
    this.selectedLap = Number.isFinite(Number(store.state.simLap)) && Number(store.state.simLap) >= 1
      ? Math.round(Number(store.state.simLap))
      : 1;
    this.totalLaps = 1;
    this.sessionTotalLaps = null;
    this.totalLapsSource = null;
    this.cameraMode = 'both'; // 'both' | 'car1' | 'car2' | 'overview'
    this.speed = 1;
    this.playing = false;
    this.elapsedSec = 0;

    this._session = null;
    this._fetchAbort = null;
    this._prefetchAbort = null;
    this._lapIndexAbort = null;
    this._loadingLap = false;
    this._loadingLapKey = null;
    this._lapIndexInFlightKey = null;
    this._hasSyncedInitialUrl = false;
    this._advancingLap = false;
    this._fetchError = null;
    this._lapTimeline = null;
    this._lapEvents = [];
    this._lapIndexError = null;
    this._lastLowerThirdKey = '';
    this._lapCache = new Map();
    this._inflightLaps = new Map();
    this._isScrubbing = false;
    this._lastDriversKey = '';
    this._lastNonRaceKey = '';
    this._driverVisuals = null;
    this._worldTransform = null;
    this._trackCurve = null;
    this._trackLengthWorld = 0;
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
    this._syncToggleButtons();
    this._initThree();
    this._bindEvents();
    store.subscribe((s) => {
      if (
        s.selectedDrivers !== this._subDrivers ||
        s.sessionKey !== this._subSessionKey ||
        s.analysis !== this._subAnalysis ||
        s.driversRoster !== this._subRoster
      ) {
        this._subDrivers = s.selectedDrivers;
        this._subSessionKey = s.sessionKey;
        this._subAnalysis = s.analysis;
        this._subRoster = s.driversRoster;
        this.syncFromStore();
      }
    });
    this._syncToggleButtons();
  }

  _injectStylesAndDom() {
    if (!this.workspace) return;
    if (!document.getElementById('sim-rework-styles')) {
      const style = document.createElement('style');
      style.id = 'sim-rework-styles';
      style.textContent = `
        #sim-workspace .sim-panel { background: var(--bg-surface, #181818); border-color: var(--border-subtle, #303030); }
        #sim-workspace .panel-header { flex-wrap: wrap; gap: 10px; }
        #sim-workspace .sim-controls { display: flex; align-items: flex-end; gap: 10px 14px; flex-wrap: wrap; }
        #sim-workspace .sim-ctrl-group { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-right: 12px; border-right: 1px solid var(--border-subtle, #303030); }
        #sim-workspace .sim-ctrl-group:last-of-type { border-right: none; padding-right: 0; }
        #sim-workspace .sim-ctrl-label { font-family: var(--font-mono); font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-secondary, #b0b0b0); margin-right: 2px; }
        #sim-workspace .sim-theatre-trigger { border-color: #da291c; color: var(--text-primary, #f8fafc); margin-left: auto; }
        @media (max-width: 720px) {
          #sim-workspace .sim-ctrl-group { border-right: none; padding-right: 0; }
          #sim-workspace .sim-theatre-trigger { margin-left: 0; }
        }
        #sim-workspace .sim-seg-group { display: inline-flex; gap: 2px; background: var(--bg-canvas, #181818); border: 1px solid var(--border-subtle, #303030); border-radius: 3px; padding: 2px; }
        #sim-workspace .sim-seg-btn { background: transparent; border: 1px solid transparent; color: var(--text-secondary, #b0b0b0); border-radius: 2px; padding: 4px 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; cursor: pointer; }
        #sim-workspace .sim-seg-btn.active { background: #da291c; border-color: #da291c; color: #ffffff; }
        #sim-workspace .sim-lap-wrap { display: inline-flex; align-items: center; gap: 4px; background: var(--bg-surface, #222222); border: 1px solid var(--border-subtle, #303030); border-radius: 3px; padding: 2px 4px; }
        #sim-workspace .sim-lap-select { background: var(--bg-canvas, #181818); color: var(--text-primary, #ffffff); border: 1px solid var(--border-subtle, #303030); border-radius: 2px; font-family: var(--font-mono); font-size: 11px; font-weight: 700; padding: 3px 6px; }
        #sim-workspace button:disabled,
        #sim-workspace button.active:disabled,
        #sim-workspace select:disabled,
        #sim-workspace input:disabled {
          background: var(--bg-elevated, #262626) !important;
          border-color: var(--border-strong, #383838) !important;
          color: var(--text-muted, #767676) !important;
          opacity: 0.72 !important;
          cursor: not-allowed !important;
          pointer-events: none !important;
        }
        #sim-workspace .sim-scrubber-bar { position: relative; display: flex; align-items: center; gap: 10px; margin-top: 8px; padding: 8px 10px; background: var(--bg-surface, #222222); border: 1px solid var(--border-subtle, #303030); border-radius: 4px; }
        #sim-workspace .sim-scrubber-track-wrap { position: relative; flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 3px; min-width: 0; }
        #sim-workspace .sim-scrubber-marker-strip { position: relative; height: 32px; margin: 0 7px; pointer-events: auto; z-index: 4; }
        #sim-workspace .sim-scrubber-marker-strip:empty { display: none; }
        #sim-workspace .sim-scrubber-rail-wrap { position: relative; height: 18px; width: 100%; display: flex; align-items: center; }
        #sim-workspace .sim-scrubber-input { position: relative; z-index: 3; width: 100%; margin: 0; accent-color: #da291c; cursor: pointer; height: 6px; background: transparent; }
        #sim-workspace .sim-scrubber-input:focus-visible { outline: 2px solid #da291c; outline-offset: 4px; border-radius: 3px; }
        #sim-workspace .sim-scrubber-bands-layer { position: absolute; left: 7px; right: 7px; top: 50%; height: 14px; transform: translateY(-50%); pointer-events: none; z-index: 2; }
        #sim-workspace .sim-scrubber-band { position: absolute; top: 1px; height: 12px; border-radius: 2px; pointer-events: none; }
        #sim-workspace .sim-scrubber-band.is-sc { background: rgba(234, 179, 8, 0.28); border-top: 2px solid rgba(234, 179, 8, 0.85); border-bottom: 2px solid rgba(234, 179, 8, 0.85); }
        #sim-workspace .sim-scrubber-band.is-vsc { background: rgba(249, 115, 22, 0.24); border-top: 2px dashed rgba(249, 115, 22, 0.85); border-bottom: 2px dashed rgba(249, 115, 22, 0.85); }
        #sim-workspace .sim-scrubber-span-btn { position: absolute; bottom: 0; height: 8px; border-radius: 2px; border: 1px solid rgba(234, 179, 8, 0.75); background: rgba(234, 179, 8, 0.32); padding: 0; cursor: pointer; pointer-events: auto; z-index: 4; transition: filter 180ms ease; }
        #sim-workspace .sim-scrubber-span-btn.is-vsc { border-color: rgba(249, 115, 22, 0.8); background: rgba(249, 115, 22, 0.28); }
        #sim-workspace .sim-scrubber-span-btn:hover,
        #sim-workspace .sim-scrubber-span-btn:focus-visible { filter: brightness(1.25); outline: 2px solid #fde047; outline-offset: 1px; z-index: 6; }
        #sim-workspace .sim-scrubber-marker { position: absolute; top: 1px; transform: translateX(-50%); pointer-events: auto; z-index: 5; width: 20px; height: 20px; padding: 0; border-radius: 4px; border: 1px solid #444444; background: #181818; color: #f8fafc; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.65); transition: transform 180ms ease, border-color 180ms ease, box-shadow 180ms ease; }
        #sim-workspace .sim-scrubber-marker.is-cluster { width: auto; min-width: 22px; padding: 0 5px; font-family: var(--font-mono); font-size: 10px; font-weight: 700; gap: 3px; border-color: #f59e0b; color: #fde68a; }
        @media (max-width: 640px) {
          #sim-workspace .sim-scrubber-marker-strip { height: 36px; }
          #sim-workspace .sim-scrubber-marker { width: 24px; height: 24px; }
          #sim-workspace .sim-scrubber-marker.is-cluster { min-width: 26px; height: 24px; }
        }
        #sim-workspace .sim-scrubber-marker.is-pit { border-color: #38bdf8; color: #7dd3fc; }
        #sim-workspace .sim-scrubber-marker.is-flag { border-color: #da291c; color: #fca5a5; }
        #sim-workspace .sim-scrubber-marker:hover,
        #sim-workspace .sim-scrubber-marker:focus-visible { transform: translateX(-50%) scale(1.14); border-color: #ffffff; outline: 2px solid #da291c; outline-offset: 2px; z-index: 7; }
        #sim-workspace .sim-scrubber-tooltip { position: absolute; top: calc(100% + 8px); bottom: auto; left: 50%; transform: translateX(-50%) translateY(-4px); opacity: 0; pointer-events: none; z-index: 40; min-width: 190px; max-width: 280px; padding: 8px 10px; border-radius: 4px; background: rgba(24, 24, 24, 0.96); border: 1px solid #383838; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6); transition: opacity 160ms ease, transform 160ms ease; }
        #sim-workspace .sim-th-scrubber-bar .sim-scrubber-tooltip { top: auto; bottom: calc(100% + 8px); transform: translateX(-50%) translateY(4px); }
        #sim-workspace .sim-scrubber-tooltip.is-visible { opacity: 1; transform: translateX(-50%) translateY(0); }
        #sim-workspace .sim-tt-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 4px; font-family: var(--font-mono); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; }
        #sim-workspace .sim-tt-badge { padding: 1px 5px; border-radius: 2px; background: #262626; border: 1px solid #444; color: #f8fafc; }
        #sim-workspace .sim-tt-badge.type-pit { border-color: #38bdf8; color: #7dd3fc; background: rgba(56, 189, 248, 0.14); }
        #sim-workspace .sim-tt-badge.type-sc { border-color: #eab308; color: #fde047; background: rgba(234, 179, 8, 0.16); }
        #sim-workspace .sim-tt-badge.type-vsc { border-color: #f97316; color: #fdba74; background: rgba(249, 115, 22, 0.16); }
        #sim-workspace .sim-tt-badge.type-flag { border-color: #da291c; color: #fca5a5; background: rgba(218, 41, 28, 0.18); }
        #sim-workspace .sim-tt-lap { color: #b0b0b0; font-variant-numeric: tabular-nums; }
        #sim-workspace .sim-tt-drv { color: #ffffff; background: #303030; padding: 1px 5px; border-radius: 2px; }
        #sim-workspace .sim-tt-detail { font-size: 11.5px; line-height: 1.35; color: #e5e7eb; }
        #sim-workspace .sim-scrubber-time { font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: var(--text-secondary, #b0b0b0); min-width: 108px; text-align: right; font-variant-numeric: tabular-nums; }
        #sim-workspace .sim-th-scrubber-bar { display: none; position: absolute; bottom: 12px; left: 12px; right: 12px; z-index: 25; align-items: center; gap: 10px; padding: 8px 12px; background: rgba(24, 24, 24, 0.90); border: 1px solid #303030; border-radius: 8px; backdrop-filter: blur(6px); }
        #sim-canvas-wrap.is-theatre .sim-th-scrubber-bar,
        #sim-canvas-wrap:fullscreen .sim-th-scrubber-bar { display: flex; }
        #sim-workspace .sim-event-lower-third { position: absolute; bottom: 14px; left: 14px; z-index: 22; pointer-events: none; max-width: min(390px, calc(100% - 28px)); display: flex; align-items: stretch; background: rgba(24, 24, 24, 0.92); border: 1px solid #303030; border-radius: 4px; overflow: hidden; backdrop-filter: blur(8px); box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55); opacity: 0; transform: translateY(10px); transition: opacity 200ms ease, transform 200ms ease; }
        #sim-canvas-wrap.is-theatre .sim-event-lower-third,
        #sim-canvas-wrap:fullscreen .sim-event-lower-third { bottom: 92px; left: 16px; }
        #sim-canvas-wrap.has-th-tooltip .sim-event-lower-third { opacity: 0 !important; }
        #sim-workspace .sim-event-lower-third.is-visible { opacity: 1; transform: translateY(0); }
        #sim-workspace .sim-lt-accent { width: 4px; flex-shrink: 0; background: #da291c; }
        #sim-workspace .sim-lt-accent.type-pit { background: #38bdf8; }
        #sim-workspace .sim-lt-accent.type-sc { background: #eab308; }
        #sim-workspace .sim-lt-accent.type-vsc { background: #f97316; }
        #sim-workspace .sim-lt-accent.type-flag { background: #da291c; }
        #sim-workspace .sim-lt-body { padding: 8px 12px; min-width: 0; }
        #sim-workspace .sim-lt-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 3px; font-family: var(--font-mono); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; }
        #sim-workspace .sim-lt-lap { color: #ffffff; font-variant-numeric: tabular-nums; }
        #sim-workspace .sim-lt-detail { font-size: 12px; font-weight: 600; color: #f8fafc; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        @media (prefers-reduced-motion: reduce) {
          #sim-workspace .sim-scrubber-band,
          #sim-workspace .sim-scrubber-marker,
          #sim-workspace .sim-scrubber-tooltip,
          #sim-workspace .sim-event-lower-third {
            transition: none !important;
          }
          #sim-workspace .sim-scrubber-tooltip,
          #sim-workspace .sim-event-lower-third {
            transform: none !important;
          }
        }
        #sim-workspace .sim-flags-banner { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; min-height: 22px; }
        #sim-workspace .sim-status-pill { font-family: var(--font-mono); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; padding: 2px 7px; border-radius: 2px; border: 1px solid var(--border-strong, #444444); background: var(--bg-surface, #222222); color: var(--text-secondary, #b0b0b0); }
        #sim-workspace .sim-status-pill.flag-pit { border-color: #38bdf8; color: #7dd3fc; background: rgba(56, 189, 248, 0.14); }
        #sim-workspace .sim-status-pill.flag-sc { border-color: #eab308; color: #fde047; background: rgba(234, 179, 8, 0.16); }
        #sim-workspace .sim-status-pill.flag-vsc { border-color: #f97316; color: #fdba74; background: rgba(249, 115, 22, 0.16); }
        #sim-workspace .sim-status-pill.flag-del { border-color: #da291c; color: #fca5a5; background: rgba(218, 41, 28, 0.18); }
        #sim-workspace .sim-status-pill.flag-miss { border-color: #da291c; color: #ffffff; background: #da291c; }
        #sim-workspace .sim-pit-start-pill { display: inline-block; margin-left: 6px; padding: 1px 6px; font-size: 9px; vertical-align: middle; }
        #sim-workspace .sim-pit-start-pill.hidden { display: none; }
        [data-theme="light"] #sim-workspace .sim-status-pill.flag-pit { color: #0369a1; border-color: #0284c7; background: rgba(2, 132, 199, 0.12); }
        [data-theme="light"] #sim-workspace .sim-status-pill.flag-sc { color: #854d0e; border-color: #ca8a04; background: rgba(202, 138, 4, 0.14); }
        [data-theme="light"] #sim-workspace .sim-status-pill.flag-vsc { color: #9a3412; border-color: #ea580c; background: rgba(234, 88, 12, 0.14); }
        [data-theme="light"] #sim-workspace .sim-status-pill.flag-del { color: #991b1b; border-color: #dc2626; background: rgba(220, 38, 38, 0.12); }
        #sim-workspace .sim-offscreen-pill { position: absolute; z-index: 6; pointer-events: none; font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: #ffffff; background: rgba(24, 24, 24, 0.92); border: 1.5px solid var(--tag-color, #22d3ee); border-radius: 3px; padding: 3px 8px; white-space: nowrap; }
        #sim-workspace .sim-offscreen-pill.hidden { display: none; }
        #sim-workspace .sim-tyre-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-family: var(--font-mono); font-size: 11px; color: var(--text-secondary, #b0b0b0); padding-top: 2px; border-top: 1px solid var(--border-subtle, #303030); }
        #sim-workspace .sim-driver-card { border-radius: 4px; }
        #sim-workspace .sim-stat-card { border-radius: 4px; }
        #sim-workspace .sim-canvas-wrap { border-radius: 4px; background: #121316; }
      `;
      this.workspace.prepend(style);
    }

    const controlsEl = this.workspace.querySelector('.sim-controls');
    if (controlsEl) {
      controlsEl.innerHTML = `
        <div class="sim-ctrl-group" role="group" aria-label="Playback Controls">
          <span class="sim-ctrl-label">Playback</span>
          <button type="button" class="btn btn-primary btn-sm" id="sim-play-btn">Play</button>
          <button type="button" class="btn btn-ghost btn-sm" id="sim-reset-btn">Restart</button>
        </div>
        <div class="sim-ctrl-group" role="group" aria-label="Replay Mode">
          <span class="sim-ctrl-label">Mode</span>
          <div class="sim-seg-group">
            <button type="button" class="sim-seg-btn ${this.replayMode === 'lap' ? 'active' : ''}" data-sim-mode="lap" aria-pressed="${this.replayMode === 'lap' ? 'true' : 'false'}">Lap-by-Lap</button>
            <button type="button" class="sim-seg-btn ${this.replayMode === 'fastest' ? 'active' : ''}" data-sim-mode="fastest" aria-pressed="${this.replayMode === 'fastest' ? 'true' : 'false'}">Fastest Clean</button>
          </div>
          <div class="sim-lap-wrap" id="sim-lap-wrap">
            <button type="button" class="btn btn-ghost btn-sm" id="sim-lap-prev" aria-label="Previous Lap">◀</button>
            <select class="sim-lap-select" id="sim-lap-select" aria-label="Select Lap"></select>
            <button type="button" class="btn btn-ghost btn-sm" id="sim-lap-next" aria-label="Next Lap">▶</button>
          </div>
          <button type="button" class="sim-seg-btn ${this.continuous ? 'active' : ''}" id="sim-continuous-btn" aria-pressed="${this.continuous ? 'true' : 'false'}" title="Auto-advance across laps to finish">Continuous</button>
        </div>
        <div class="sim-ctrl-group" role="group" aria-label="Sync Mode">
          <span class="sim-ctrl-label">Sync</span>
          <div class="sim-seg-group">
            <button type="button" class="sim-seg-btn ${this.syncMode === 'race' ? 'active' : ''}" data-sim-sync="race" aria-pressed="${this.syncMode === 'race' ? 'true' : 'false'}">Race Clock</button>
            <button type="button" class="sim-seg-btn ${this.syncMode === 'ghost' ? 'active' : ''}" data-sim-sync="ghost" aria-pressed="${this.syncMode === 'ghost' ? 'true' : 'false'}">Ghost Start</button>
          </div>
        </div>
        <div class="sim-ctrl-group" role="group" aria-label="Camera Mode">
          <span class="sim-ctrl-label">Camera</span>
          <div class="sim-cam-group" style="flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm sim-cam-btn ${this.cameraMode === 'both' ? 'active' : ''}" id="sim-cam-both" data-sim-cam="both" aria-pressed="${this.cameraMode === 'both' ? 'true' : 'false'}">Follow Both</button>
            <button type="button" class="btn btn-secondary btn-sm sim-cam-btn ${this.cameraMode === 'car1' ? 'active' : ''}" id="sim-cam-car1" data-sim-cam="car1" aria-pressed="${this.cameraMode === 'car1' ? 'true' : 'false'}">Car 1</button>
            <button type="button" class="btn btn-secondary btn-sm sim-cam-btn ${this.cameraMode === 'car2' ? 'active' : ''}" id="sim-cam-car2" data-sim-cam="car2" aria-pressed="${this.cameraMode === 'car2' ? 'true' : 'false'}">Car 2</button>
            <button type="button" class="btn btn-secondary btn-sm sim-cam-btn ${this.cameraMode === 'overview' ? 'active' : ''}" id="sim-cam-overview" data-sim-cam="overview" aria-pressed="${this.cameraMode === 'overview' ? 'true' : 'false'}">Overview</button>
          </div>
        </div>
        <div class="sim-ctrl-group" role="group" aria-label="Simulation Speed">
          <span class="sim-ctrl-label">Speed</span>
          <div class="sim-speed-group">
            <button type="button" class="btn btn-secondary btn-sm sim-speed-btn ${this.speed === 1 ? 'active' : ''}" data-sim-speed="1" aria-pressed="${this.speed === 1 ? 'true' : 'false'}">1x</button>
            <button type="button" class="btn btn-secondary btn-sm sim-speed-btn ${this.speed === 4 ? 'active' : ''}" data-sim-speed="4" aria-pressed="${this.speed === 4 ? 'true' : 'false'}">4x</button>
            <button type="button" class="btn btn-secondary btn-sm sim-speed-btn ${this.speed === 8 ? 'active' : ''}" data-sim-speed="8" aria-pressed="${this.speed === 8 ? 'true' : 'false'}">8x</button>
            <button type="button" class="btn btn-secondary btn-sm sim-speed-btn ${this.speed === 16 ? 'active' : ''}" data-sim-speed="16" aria-pressed="${this.speed === 16 ? 'true' : 'false'}">16x</button>
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm sim-theatre-trigger" id="sim-theatre-btn" aria-pressed="false" title="Expand simulation to theatre mode">Theatre</button>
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
    this.continuousBtn = document.getElementById('sim-continuous-btn');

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
        <div class="sim-scrubber-track-wrap">
          <div class="sim-scrubber-marker-strip" id="sim-scrubber-markers"></div>
          <div class="sim-scrubber-rail-wrap">
            <div class="sim-scrubber-bands-layer" id="sim-scrubber-bands"></div>
            <input type="range" class="sim-scrubber-input" id="sim-scrubber" min="0" max="1000" step="1" value="0" tabindex="0" aria-label="Replay Timeline Scrubber" aria-valuemin="0" aria-valuemax="1000" aria-valuenow="0" aria-valuetext="0:00.0 of 0:00.0" />
          </div>
          <div class="sim-scrubber-tooltip" id="sim-scrubber-tooltip" role="tooltip"></div>
        </div>
        <span class="sim-scrubber-time" id="sim-scrubber-time">0:00.0 / 0:00.0</span>
      `;
      colWrap.appendChild(scrubBar);
    }
    this.scrubberEl = document.getElementById('sim-scrubber');
    this.scrubberMarkersEl = document.getElementById('sim-scrubber-markers');
    this.scrubberBandsEl = document.getElementById('sim-scrubber-bands');
    this.scrubberTooltipEl = document.getElementById('sim-scrubber-tooltip');
    this.scrubberTimeEl = document.getElementById('sim-scrubber-time');
    this.theatreBtn = document.getElementById('sim-theatre-btn');

    if (this.canvasWrap && !document.getElementById('sim-event-lower-third')) {
      const lt = document.createElement('div');
      lt.id = 'sim-event-lower-third';
      lt.className = 'sim-event-lower-third';
      lt.setAttribute('aria-live', 'polite');
      lt.innerHTML = `
        <div class="sim-lt-accent" id="sim-lt-accent"></div>
        <div class="sim-lt-body">
          <div class="sim-lt-meta" id="sim-lt-meta"></div>
          <div class="sim-lt-detail" id="sim-lt-detail"></div>
        </div>
      `;
      this.canvasWrap.appendChild(lt);
    }
    this.lowerThirdEl = document.getElementById('sim-event-lower-third');
    this.ltAccentEl = document.getElementById('sim-lt-accent');
    this.ltMetaEl = document.getElementById('sim-lt-meta');
    this.ltDetailEl = document.getElementById('sim-lt-detail');

    if (this.canvasWrap && !document.getElementById('sim-theatre-hud')) {
      const hud = document.createElement('div');
      hud.id = 'sim-theatre-hud';
      hud.className = 'sim-theatre-hud hidden';
      hud.innerHTML = `
        <div class="sim-theatre-left">
          <span class="sim-theatre-lap" id="sim-theatre-lap">LAP —</span>
          <span class="sim-theatre-drivers" id="sim-theatre-drivers">— vs —</span>
          <span class="sim-theatre-gap" id="sim-theatre-gap">—</span>
          <span class="sim-theatre-note hidden" id="sim-theatre-note"></span>
        </div>
        <div class="sim-theatre-actions">
          <button type="button" class="btn btn-primary btn-sm" id="sim-th-play" aria-label="Play or pause simulation">Play</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sim-th-speed" aria-label="Cycle playback speed">1x</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sim-th-sync" aria-label="Toggle Race Clock or Ghost Start">Race Clock</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sim-th-continuous" aria-pressed="false" aria-label="Toggle continuous multi-lap playback">Continuous</button>
          <button type="button" class="btn btn-ghost btn-sm" id="sim-th-exit" aria-label="Exit theatre mode">Exit</button>
        </div>
      `;
      this.canvasWrap.appendChild(hud);

      const thScrub = document.createElement('div');
      thScrub.id = 'sim-th-scrubber-bar';
      thScrub.className = 'sim-th-scrubber-bar';
      thScrub.innerHTML = `
        <div class="sim-scrubber-track-wrap">
          <div class="sim-scrubber-marker-strip" id="sim-th-scrubber-markers"></div>
          <div class="sim-scrubber-rail-wrap">
            <div class="sim-scrubber-bands-layer" id="sim-th-scrubber-bands"></div>
            <input type="range" class="sim-scrubber-input" id="sim-th-scrubber" min="0" max="1000" step="1" value="0" tabindex="0" aria-label="Theatre Replay Timeline Scrubber" aria-valuemin="0" aria-valuemax="1000" aria-valuenow="0" aria-valuetext="0:00.0 of 0:00.0" />
          </div>
          <div class="sim-scrubber-tooltip" id="sim-th-scrubber-tooltip" role="tooltip"></div>
        </div>
        <span class="sim-scrubber-time" id="sim-th-scrubber-time">0:00.0 / 0:00.0</span>
      `;
      this.canvasWrap.appendChild(thScrub);

      const statusOverlay = document.createElement('div');
      statusOverlay.id = 'sim-theatre-status';
      statusOverlay.className = 'sim-theatre-status hidden';
      statusOverlay.setAttribute('role', 'status');
      statusOverlay.setAttribute('aria-live', 'polite');
      statusOverlay.innerHTML = `
        <span class="sim-th-spinner" id="sim-th-spinner" aria-hidden="true"></span>
        <span class="sim-th-status-msg" id="sim-th-status-msg">Loading lap replay…</span>
        <button type="button" class="btn btn-primary btn-sm hidden" id="sim-retry-btn">Retry</button>
      `;
      this.canvasWrap.appendChild(statusOverlay);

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
        .sim-theatre-note { font-size: 11px; font-weight: 600; color: #fbbf24; padding: 2px 7px; border-radius: 4px; background: rgba(251, 191, 36, 0.14); border: 1px solid rgba(251, 191, 36, 0.35); }
        .sim-theatre-note.is-info { color: #cbd5e1; background: rgba(148, 163, 184, 0.14); border-color: rgba(148, 163, 184, 0.32); }
        .sim-theatre-note.hidden { display: none !important; }
        .sim-theatre-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .sim-theatre-status {
          position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
          z-index: 28; display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap;
          max-width: min(460px, calc(100% - 32px)); padding: 10px 14px; border-radius: 6px;
          background: rgba(24, 24, 24, 0.94); border: 1px solid #383838; color: #f8fafc;
          font-family: var(--font-mono); font-size: 12px; box-shadow: 0 12px 32px rgba(0,0,0,0.65);
          backdrop-filter: blur(8px);
        }
        .sim-theatre-status.hidden { display: none !important; }
        .sim-theatre-status.is-error { border-color: #da291c; }
        .sim-th-spinner {
          width: 14px; height: 14px; border-radius: 50%;
          border: 2px solid rgba(255,255,255,0.22); border-top-color: #da291c;
          animation: simSpin 0.8s linear infinite; flex-shrink: 0;
        }
        .sim-th-spinner.hidden { display: none; }
        @keyframes simSpin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { .sim-th-spinner { animation: none; } }
      `;
      this.workspace.appendChild(thStyle);
    }
    this.theatreHudEl = document.getElementById('sim-theatre-hud');
    this.thLapEl = document.getElementById('sim-theatre-lap');
    this.thDriversEl = document.getElementById('sim-theatre-drivers');
    this.thGapEl = document.getElementById('sim-theatre-gap');
    this.thNoteEl = document.getElementById('sim-theatre-note');
    this.thPlayBtn = document.getElementById('sim-th-play');
    this.thSpeedBtn = document.getElementById('sim-th-speed');
    this.thSyncBtn = document.getElementById('sim-th-sync');
    this.thContinuousBtn = document.getElementById('sim-th-continuous');
    this.thExitBtn = document.getElementById('sim-th-exit');
    this.thScrubberEl = document.getElementById('sim-th-scrubber');
    this.thScrubberMarkersEl = document.getElementById('sim-th-scrubber-markers');
    this.thScrubberBandsEl = document.getElementById('sim-th-scrubber-bands');
    this.thScrubberTooltipEl = document.getElementById('sim-th-scrubber-tooltip');
    this.thScrubberTimeEl = document.getElementById('sim-th-scrubber-time');
    this.thStatusEl = document.getElementById('sim-theatre-status');
    this.thSpinnerEl = document.getElementById('sim-th-spinner');
    this.thStatusMsgEl = document.getElementById('sim-th-status-msg');
    this.thRetryBtn = document.getElementById('sim-retry-btn');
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

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x1a1a1a, 0.5));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.65);
    keyLight.position.set(160, 320, 140);
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xd1d5db, 0.22);
    fillLight.position.set(-140, 180, -140);
    this.scene.add(fillLight);

    // Darker green outer ground well below track/runoff to prevent any Z-fighting
    this.scene.background = new THREE.Color(0x0f1f19);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(12000, 12000),
      new THREE.MeshLambertMaterial({ color: 0x0f1f19 }),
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
    this.continuousBtn?.addEventListener('click', () => this.setContinuous(!this.continuous));

    const bindScrubber = (el) => {
      if (!el) return;
      el.addEventListener('pointerdown', () => { this._isScrubbing = true; });
      el.addEventListener('pointerup', () => { this._isScrubbing = false; });
      el.addEventListener('blur', () => { this._isScrubbing = false; });
      el.addEventListener('input', () => this._onScrubberSeek(Number(el.value) / 1000));
      el.addEventListener('change', () => {
        this._isScrubbing = false;
        this._onScrubberSeek(Number(el.value) / 1000);
      });
      el.addEventListener('keydown', (e) => this._onScrubberKeydown(e));
    };
    bindScrubber(this.scrubberEl);
    bindScrubber(this.thScrubberEl);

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
    this.thContinuousBtn?.addEventListener('click', () => this.setContinuous(!this.continuous));
    this.thRetryBtn?.addEventListener('click', () => this._retryLoad());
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
    const onResize = () => {
      if (store.state.viewMode !== 'sim') return;
      this.draw(0);
      const curW = this.scrubberMarkersEl?.clientWidth || this.thScrubberMarkersEl?.clientWidth || 0;
      if (curW > 0 && curW !== this._lastScrubberWidth) {
        this._renderScrubberEvents();
      }
    };
    window.addEventListener('resize', onResize);
    if (typeof window.ResizeObserver === 'function' && this.canvasWrap) {
      this._resizeObserver = new window.ResizeObserver(onResize);
      this._resizeObserver.observe(this.canvasWrap);
    }
  }

  setSpeed(s) {
    if (![1, 4, 8, 16].includes(s)) return;
    this.speed = s;
    for (const b of this.speedBtns) {
      const on = Number(b.dataset.simSpeed) === s;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  setCameraMode(mode) {
    if (!['both', 'car1', 'car2', 'overview'].includes(mode)) return;
    this.cameraMode = mode;
    for (const b of this.camBtns) {
      const on = b.dataset.simCam === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    this._camSnapNext = true;
    this.draw(0);
  }

  setReplayMode(mode) {
    if (!['lap', 'fastest'].includes(mode) || this.replayMode === mode) return;
    this.replayMode = mode;
    for (const b of this.modeBtns) {
      const on = b.dataset.simMode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (mode === 'fastest' && this.continuous) {
      this.continuous = false;
      this._syncContinuousButtons();
    }
    store.update({ simMode: mode }, { syncUrl: store.state.viewMode === 'sim', notify: false });
    this.elapsedSec = 0;
    this.pause();
    this._camSnapNext = true;
    this._refreshSessionData();
  }

  setSyncMode(mode) {
    if (!['race', 'ghost'].includes(mode)) return;
    if (mode === 'race' && this._isNonRaceSession()) return;
    if (!this._isNonRaceSession()) {
      this._preferredRaceSyncMode = mode;
    }
    if (this.syncMode === mode) return;
    this.syncMode = mode;
    this._syncToggleButtons();
    if (this.thSyncBtn) this.thSyncBtn.textContent = mode === 'race' ? 'Race Clock' : 'Ghost Start';
    store.update({ simSync: mode }, { syncUrl: store.state.viewMode === 'sim', notify: false });
    this.elapsedSec = 0;
    this.pause();
    this._camSnapNext = true;
    this.draw(0);
  }

  _syncToggleButtons() {
    for (const b of this.modeBtns || []) {
      const on = b.dataset.simMode === this.replayMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    for (const b of this.syncBtns || []) {
      const on = b.dataset.simSync === this.syncMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    for (const b of this.camBtns || []) {
      const on = b.dataset.simCam === this.cameraMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    for (const b of this.speedBtns || []) {
      const on = Number(b.dataset.simSpeed) === this.speed;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    this._syncContinuousButtons();
    if (this.theatreBtn) {
      this.theatreBtn.setAttribute('aria-pressed', this.isTheatre ? 'true' : 'false');
    }
  }

  _syncContinuousButtons() {
    for (const btn of [this.continuousBtn, this.thContinuousBtn]) {
      if (!btn) continue;
      btn.classList.toggle('active', this.continuous);
      btn.setAttribute('aria-pressed', this.continuous ? 'true' : 'false');
    }
  }

  setContinuous(on) {
    const isNonRace = this._isNonRaceSession();
    const next = !isNonRace && Boolean(on) && this.replayMode === 'lap' && this._hasTwoDrivers();
    if (this.continuous === next) return;
    this.continuous = next;
    if (!isNonRace) {
      try {
        window.localStorage?.setItem('pitwall_sim_continuous', next ? '1' : '0');
      } catch (_) {
        // ignore storage failure
      }
    }
    this._syncContinuousButtons();
    if (this.continuous) {
      // Race Clock semantics default when entering Continuous mode
      if (this.syncMode !== 'race') {
        this.syncMode = 'race';
        this._syncToggleButtons();
      }
      if (this._hasValidRosterDrivers()) {
        this._loadLapIndex();
        this._prefetchNextLaps();
      }
    }
    this._updateFlagsBanner();
    this._renderScrubberEvents();
    this._updateLowerThirdBanner();
    this.draw(0);
  }

  setLap(lapNum) {
    const clamped = Math.max(1, Math.min(this.totalLaps || 1, Math.round(lapNum)));
    if (clamped === this.selectedLap && this._session?.mode === 'lap') return;
    this.selectedLap = clamped;
    if (this.lapSelect) this.lapSelect.value = String(clamped);
    store.update({ simLap: clamped, simMode: this.replayMode, simSync: this.syncMode }, { syncUrl: store.state.viewMode === 'sim', notify: false });
    this.elapsedSec = 0;
    this.pause();
    this._camSnapNext = true;
    if (this.replayMode === 'lap') {
      this._loadLapReplay();
    }
  }

  _getLapCacheKey(lap) {
    const { sessionKey, selectedDrivers } = store.state;
    return `${sessionKey}:${(selectedDrivers || []).slice(0, 2).join(',')}:L${lap}`;
  }

  _getCachedLap(lap) {
    const key = this._getLapCacheKey(lap);
    if (!this._lapCache.has(key)) return null;
    const val = this._lapCache.get(key);
    // Refresh LRU order
    this._lapCache.delete(key);
    this._lapCache.set(key, val);
    return val;
  }

  _setCachedLap(lap, session) {
    const key = this._getLapCacheKey(lap);
    if (this._lapCache.has(key)) this._lapCache.delete(key);
    while (this._lapCache.size >= MAX_LAP_CACHE_SIZE) {
      const oldest = this._lapCache.keys().next().value;
      this._lapCache.delete(oldest);
    }
    this._lapCache.set(key, session);
  }

  async _fetchOrGetLap(lap, signal) {
    const cached = this._getCachedLap(lap);
    if (cached) return cached;
    const key = this._getLapCacheKey(lap);
    if (this._inflightLaps.has(key)) {
      return this._inflightLaps.get(key);
    }
    const { sessionKey, selectedDrivers } = store.state;
    // Shared promise must not be bound to a single caller's abort signal,
    // otherwise a newer caller calling _fetchAbort.abort() poisons the shared promise.
    const promise = fetchLapReplay(sessionKey, selectedDrivers.slice(0, 2), lap)
      .then((data) => {
        const built = buildLapReplaySession(data);
        const cmpTotal = Number(data?.comparison_total_laps);
        const sessTotal = Number(data?.session_total_laps);
        const src = data?.total_laps_source || null;
        built.comparisonTotalLaps = Number.isFinite(cmpTotal) && cmpTotal > 0 ? cmpTotal : built.totalLaps;
        built.sessionTotalLaps = Number.isFinite(sessTotal) && sessTotal > 0 ? sessTotal : null;
        built.totalLapsSource = src;
        built.totalLaps = built.comparisonTotalLaps || built.totalLaps;
        this._setCachedLap(lap, built);
        return built;
      })
      .finally(() => {
        this._inflightLaps.delete(key);
      });
    this._inflightLaps.set(key, promise);
    return promise;
  }

  _prefetchNextLaps() {
    if (!this.continuous || this.replayMode !== 'lap' || !this._hasTwoDrivers()) return;
    const nextLap = this.selectedLap + 1;
    if (nextLap > (this.totalLaps || 1)) return;
    if (this._getCachedLap(nextLap)) return;
    this._prefetchAbort?.abort();
    const ctrl = new AbortController();
    this._prefetchAbort = ctrl;
    this._fetchOrGetLap(nextLap, ctrl.signal).catch(() => {
      // ignore background prefetch errors
    });
  }

  async _loadLapIndex() {
    if (!this._hasTwoDrivers()) return;
    const { sessionKey, selectedDrivers } = store.state;
    const idxKey = `${sessionKey}:${(selectedDrivers || []).slice(0, 2).join(',')}`;
    if (this._lapIndexInFlightKey === idxKey) return;
    this._lapIndexAbort?.abort();
    const ctrl = new AbortController();
    this._lapIndexAbort = ctrl;
    this._lapIndexInFlightKey = idxKey;
    this._lapIndexError = null;
    try {
      const raw = await fetchLapIndex(sessionKey, selectedDrivers.slice(0, 2), ctrl.signal);
      if (ctrl.signal.aborted) return;
      this._lapIndexError = null;
      this._lapTimeline = buildLapIndexTimeline(raw);
      this._lapEvents = Array.isArray(raw?.events) ? raw.events : [];
      this._syncLapTotalsFromSource(raw);
      if (this._lapTimeline.totalLaps > 0) {
        this.totalLaps = this._lapTimeline.totalLaps;
        this._updateLapDropdown();
      }
      this._renderScrubberEvents();
      this._updateLowerThirdBanner();
      this._updateFlagsBanner();
      this.draw(0);
    } catch (err) {
      if (err?.name === 'AbortError') {
        if (this._lapIndexAbort === ctrl && this._lapIndexInFlightKey === idxKey) {
          this._lapIndexInFlightKey = null;
        }
        return;
      }
      this._lapIndexError = err?.message || 'Lap index unavailable';
      this._updateFlagsBanner();
    } finally {
      if (this._lapIndexInFlightKey === idxKey) this._lapIndexInFlightKey = null;
    }
  }

  _getTimelineWindow() {
    if (this.continuous && this.replayMode === 'lap' && this._lapTimeline?.entries?.length) {
      const entries = this._lapTimeline.entries;
      const curEntry = entries.find((e) => e.lap === this.selectedLap);
      const cumStart = curEntry ? curEntry.cumStart : 0;
      const totalDuration = Math.max(1, this._lapTimeline.totalDuration);
      const globalElapsed = Math.max(0, Math.min(totalDuration, cumStart + this.elapsedSec));
      return { isContinuous: true, globalElapsed, totalDuration, cumStart };
    }
    const maxTime = this._getSimDuration();
    return {
      isContinuous: false,
      globalElapsed: Math.max(0, Math.min(maxTime, this.elapsedSec)),
      totalDuration: maxTime,
      cumStart: 0,
    };
  }

  _onScrubberSeek(rawFrac) {
    if (!this._session) return;
    const frac = Math.max(0, Math.min(1, Number.isFinite(rawFrac) ? rawFrac : 0));
    const wasPlaying = this.playing;

    if (this.continuous && this.replayMode === 'lap' && this._lapTimeline?.entries?.length) {
      const entries = this._lapTimeline.entries;
      const totalDur = Math.max(1, this._lapTimeline.totalDuration);
      const targetGlobal = frac * totalDur;
      let lo = 0;
      let hi = entries.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (entries[mid].cumEnd < targetGlobal) lo = mid + 1;
        else hi = mid;
      }
      const targetEntry = entries[lo];
      const localElapsed = Math.max(0, targetGlobal - targetEntry.cumStart);
      if (wasPlaying) this.pause({ skipDraw: true });
      this.elapsedSec = localElapsed;
      if (targetEntry.lap !== this.selectedLap) {
        this.selectedLap = targetEntry.lap;
        if (this.lapSelect) this.lapSelect.value = String(this.selectedLap);
        this._camSnapNext = true;
        this._loadLapReplay({ preserveElapsed: true });
        return;
      }
      this.draw(0);
      return;
    }

    const maxTime = this._getSimDuration();
    if (wasPlaying) this.pause({ skipDraw: true });
    this.elapsedSec = frac * maxTime;
    this.draw(0);
  }

  _onScrubberKeydown(e) {
    if (!this._session) return;
    const { totalDuration, globalElapsed } = this._getTimelineWindow();
    const step = e.shiftKey ? 5 : 1;
    let nextGlobal = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextGlobal = Math.min(totalDuration, globalElapsed + step);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextGlobal = Math.max(0, globalElapsed - step);
    } else if (e.key === 'PageUp') {
      nextGlobal = Math.min(totalDuration, globalElapsed + 10);
    } else if (e.key === 'PageDown') {
      nextGlobal = Math.max(0, globalElapsed - 10);
    } else if (e.key === 'Home') {
      nextGlobal = 0;
    } else if (e.key === 'End') {
      nextGlobal = totalDuration;
    }
    if (nextGlobal === null) return;
    e.preventDefault();
    this._onScrubberSeek(nextGlobal / Math.max(1e-3, totalDuration));
  }

  _hasTwoDrivers() {
    return (store.state.selectedDrivers || []).length >= 2;
  }

  _hasValidRosterDrivers() {
    const { selectedDrivers, driversRoster } = store.state;
    if (!Array.isArray(selectedDrivers) || selectedDrivers.length < 2) return false;
    if (!Array.isArray(driversRoster) || driversRoster.length === 0) return false;
    const valid = new Set(driversRoster.map((d) => Number(d.driver_number)));
    return selectedDrivers.slice(0, 2).every((n) => valid.has(Number(n)));
  }

  _getCurrentSessionObj() {
    const { catalog, sessionKey } = store.state;
    for (const ev of catalog?.events || []) {
      const s = (ev.sessions || []).find((x) => Number(x.session_key) === Number(sessionKey));
      if (s) return { event: ev, session: s };
    }
    return null;
  }

  _isNonRaceSession() {
    const found = this._getCurrentSessionObj();
    if (found?.session) return getSessionKind(found.session) !== 'race';
    const st = String(this._session?.sessionType || store.state.analysis?.session_type || '').toLowerCase();
    if (!st) return false;
    return st.includes('qualifying') || st.includes('shootout') || st.includes('practice');
  }

  _syncLapTotalsFromSource(src) {
    if (!src) return;
    const cmp = Number(src.comparison_total_laps ?? src.comparisonTotalLaps);
    const sess = Number(src.session_total_laps ?? src.sessionTotalLaps);
    const source = src.total_laps_source ?? src.totalLapsSource ?? null;
    const fallbackTot = Number(src.total_laps ?? src.totalLaps);
    if (Number.isFinite(cmp) && cmp >= 0) {
      this.totalLaps = cmp;
    } else if (Number.isFinite(fallbackTot) && fallbackTot >= 0 && source !== 'session') {
      this.totalLaps = fallbackTot;
    }
    if (source === 'session' && Number.isFinite(sess) && sess > 0) {
      this.sessionTotalLaps = sess;
      this.totalLapsSource = 'session';
    } else if (source === 'comparison' || source === 'comparison_fallback') {
      this.sessionTotalLaps = null;
      this.totalLapsSource = source;
    }
  }

  _getDisplayTotalLaps() {
    const a = store.state.analysis;
    const source = this.totalLapsSource || a?.total_laps_source || null;
    const sess = this.sessionTotalLaps || (Number(a?.session_total_laps) > 0 ? Number(a.session_total_laps) : null);
    const rawCmp = Number(this.totalLaps);
    const analysisCmp = Number(a?.comparison_total_laps);
    const cmp = Number.isFinite(rawCmp) && rawCmp >= 0
      ? rawCmp
      : (Number.isFinite(analysisCmp) && analysisCmp >= 0 ? analysisCmp : null);
    if (source === 'session' && sess && sess > 0) {
      return { displayTotal: sess, comparisonTotal: cmp ?? sess, labelKind: 'session' };
    }
    if (cmp === 0 || Number(a?.total_laps) === 0) {
      return { displayTotal: 0, comparisonTotal: 0, labelKind: 'empty' };
    }
    const safeCmp = cmp && cmp > 0 ? cmp : 1;
    if (source === 'comparison_fallback') {
      return { displayTotal: safeCmp, comparisonTotal: safeCmp, labelKind: 'comparison_fallback' };
    }
    if (this._isNonRaceSession() || source === 'comparison') {
      return { displayTotal: safeCmp, comparisonTotal: safeCmp, labelKind: 'comparison' };
    }
    const tot = Number(a?.total_laps) > 0 ? Number(a.total_laps) : (safeCmp > 1 ? safeCmp : null);
    return { displayTotal: tot, comparisonTotal: safeCmp, labelKind: 'session' };
  }

  _updateTheatreNote() {
    if (!this.thNoteEl) return;
    const { displayTotal, comparisonTotal, labelKind } = this._getDisplayTotalLaps();
    this.thNoteEl.classList.remove('is-info');
    if (labelKind === 'empty') {
      this.thNoteEl.textContent = 'No timed laps available';
      this.thNoteEl.classList.add('is-info');
      this.thNoteEl.classList.remove('hidden');
      return;
    }
    if (labelKind === 'session' && displayTotal > 0 && comparisonTotal > 0 && comparisonTotal < displayTotal) {
      this.thNoteEl.textContent = `Comparison data ends at Lap ${comparisonTotal} (race distance: ${displayTotal} laps)`;
      this.thNoteEl.classList.remove('hidden');
      return;
    }
    if (labelKind === 'comparison_fallback' && comparisonTotal > 0) {
      this.thNoteEl.textContent = 'Comparison Laps (session distance unavailable)';
      this.thNoteEl.classList.remove('hidden');
      return;
    }
    if (labelKind === 'comparison' && comparisonTotal > 0) {
      this.thNoteEl.textContent = `${comparisonTotal} Comparison Laps · Non-Continuous`;
      this.thNoteEl.classList.add('is-info');
      this.thNoteEl.classList.remove('hidden');
      return;
    }
    this.thNoteEl.textContent = '';
    this.thNoteEl.classList.add('hidden');
  }

  _clearSimCardReadouts() {
    if (this.thLapEl) this.thLapEl.textContent = 'LAP —';
    if (this.thDriversEl) this.thDriversEl.textContent = '— vs —';
    if (this.thGapEl) this.thGapEl.textContent = '—';
    if (this.thNoteEl) {
      this.thNoteEl.textContent = '';
      this.thNoteEl.classList.add('hidden');
    }
    if (this.lapReadout) this.lapReadout.textContent = '—';
    if (this.gapReadout) this.gapReadout.textContent = '—';
    if (this.camCar1Btn) this.camCar1Btn.textContent = 'Car 1';
    if (this.camCar2Btn) this.camCar2Btn.textContent = 'Car 2';
    if (this.scrubberEl) this.scrubberEl.value = '0';
    if (this.thScrubberEl) this.thScrubberEl.value = '0';
    if (this.scrubberTimeEl) this.scrubberTimeEl.textContent = '0:00.0 / 0:00.0';
    if (this.thScrubberTimeEl) this.thScrubberTimeEl.textContent = '0:00.0 / 0:00.0';
    this.carEls.forEach((els, idx) => {
      if (!els) return;
      if (els.card) {
        els.card.style.setProperty('--car-accent', '#475569');
        const footer = els.card.querySelectorAll('.sim-car-meta span, .sim-compound, .sim-lap-time');
        footer.forEach((sp) => { sp.textContent = '—'; });
      }
      if (els.compound) els.compound.textContent = '—';
      if (els.lapTimeEl) els.lapTimeEl.textContent = 'Lap: —';
      if (els.dot) els.dot.style.background = '#64748b';
      if (els.name) els.name.textContent = `Driver ${idx + 1}`;
      if (els.pitStartBadge) els.pitStartBadge.classList.add('hidden');
      if (els.sector) els.sector.textContent = '—';
      if (els.speed) els.speed.textContent = '—';
      if (els.gear) els.gear.textContent = '—';
      if (els.throttleVal) els.throttleVal.textContent = '—';
      if (els.throttleBar) els.throttleBar.style.width = '0%';
      if (els.brake) { els.brake.textContent = 'BRAKE —'; els.brake.classList.remove('brake-on'); }
      if (els.drs) { els.drs.textContent = 'DRS —'; els.drs.classList.remove('drs-on'); }
    });
  }

  _buildSessionSubtitle() {
    const found = this._getCurrentSessionObj();
    const { year, sessionKey } = store.state;
    const { displayTotal, comparisonTotal, labelKind } = this._getDisplayTotalLaps();
    let lapsTxt = '';
    if (labelKind === 'empty') {
      lapsTxt = ' • No timed laps available';
    } else if (displayTotal && displayTotal > 0) {
      if (labelKind === 'session') {
        lapsTxt = (comparisonTotal > 0 && comparisonTotal < displayTotal)
          ? ` • ${displayTotal} Laps (comparison ends L${comparisonTotal})`
          : ` • ${displayTotal} Laps`;
      } else if (labelKind === 'comparison_fallback') {
        lapsTxt = ` • ${displayTotal} Comparison Laps (session distance unavailable)`;
      } else {
        lapsTxt = ` • ${displayTotal} Comparison Laps`;
      }
    }
    if (!found) return `${year} Season • Session #${sessionKey || '—'}${lapsTxt}`;
    const { event, session } = found;
    return `${year} ${event.country_name} (${event.circuit_short_name || event.location}) • ${session.session_name}${lapsTxt}`;
  }

  _isTerminalFetchError(msg) {
    const s = String(msg || '');
    return /\bHTTP\s*(400|404|422)\b|exceeds available|unknown driver|invalid\b/i.test(s);
  }

  _updateCanvasStatusOverlay() {
    if (!this.thStatusEl) return;
    if (this._fetchError) {
      const terminal = this._isTerminalFetchError(this._fetchError);
      this.thStatusEl.classList.remove('hidden');
      this.thStatusEl.classList.add('is-error');
      this.thSpinnerEl?.classList.add('hidden');
      this.thRetryBtn?.classList.toggle('hidden', terminal);
      if (this.thStatusMsgEl) {
        this.thStatusMsgEl.textContent = terminal
          ? `Lap ${this.selectedLap} unsupported: ${this._fetchError}`
          : `Lap ${this.selectedLap} unavailable: ${this._fetchError}`;
      }
      return;
    }
    if (this._loadingLap) {
      this.thStatusEl.classList.remove('hidden', 'is-error');
      this.thSpinnerEl?.classList.remove('hidden');
      this.thRetryBtn?.classList.add('hidden');
      if (this.thStatusMsgEl) {
        this.thStatusMsgEl.textContent = `Loading Lap ${this.selectedLap}…`;
      }
      return;
    }
    if (this._session && Array.isArray(this._session.drivers)) {
      const hasAnySamples = this._session.drivers.some((d) => d.samples.length >= 2);
      if (!hasAnySamples) {
        this.thStatusEl.classList.remove('hidden');
        this.thStatusEl.classList.add('is-error');
        this.thSpinnerEl?.classList.add('hidden');
        this.thRetryBtn?.classList.remove('hidden');
        if (this.thStatusMsgEl) {
          const idxEntry = this._lapTimeline?.entries?.find((e) => Number(e.lap) === Number(this.selectedLap));
          const confirmedHole = Boolean(idxEntry?.flags?.missing_telemetry);
          this.thStatusMsgEl.textContent = confirmedHole
            ? `No upstream telemetry recorded for Lap ${this.selectedLap} — try another lap or Fastest Clean`
            : `Telemetry unavailable for Lap ${this.selectedLap} — try another lap, Fastest Clean, or Retry`;
        }
        return;
      }
    }
    this.thStatusEl.classList.add('hidden');
    this.thStatusEl.classList.remove('is-error');
  }

  _retryLoad() {
    if (!this._hasValidRosterDrivers()) return;
    if (this._fetchError && this._isTerminalFetchError(this._fetchError)) return;
    this._fetchError = null;
    if (this.replayMode === 'lap') {
      this._lapCache.delete(this._getLapCacheKey(this.selectedLap));
    }
    this._updateCanvasStatusOverlay();
    if (this.continuous && this._lapIndexError) {
      this._loadLapIndex();
    }
    if (this.replayMode === 'lap') {
      this._loadLapReplay({ preserveElapsed: false });
    } else {
      this._refreshSessionData();
    }
  }

  _escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  _getEventMeta(ev) {
    const t = ev?.type || 'flag';
    if (t === 'pit') return { cls: 'type-pit', markerCls: 'is-pit', badge: 'PIT STOP' };
    if (t === 'sc') return { cls: 'type-sc', markerCls: 'is-sc', badge: 'SAFETY CAR' };
    if (t === 'vsc') return { cls: 'type-vsc', markerCls: 'is-vsc', badge: 'VSC' };
    return { cls: 'type-flag', markerCls: 'is-flag', badge: 'RACE CONTROL' };
  }

  _getEventFracRange(ev) {
    const entries = this._lapTimeline?.entries;
    const totalDur = Math.max(1, this._lapTimeline?.totalDuration || 1);
    if (!entries?.length) return null;
    const startLap = Math.max(1, Number(ev?.lap) || 1);
    const endLap = Math.max(startLap, Number(ev?.end_lap) || startLap);
    const startEntry = entries.find((e) => e.lap >= startLap) || entries[0];
    const endEntry = entries.find((e) => e.lap >= endLap) || entries[entries.length - 1];
    const startFrac = Math.max(0, Math.min(1, startEntry.cumStart / totalDur));
    const endFrac = Math.max(startFrac, Math.min(1, endEntry.cumEnd / totalDur));
    const seekSec = startEntry.cumStart + Math.min(0.05, Math.max(0.001, startEntry.duration * 0.1));
    const seekFrac = Math.max(0, Math.min(1, seekSec / totalDur));
    return { startFrac, endFrac, seekFrac };
  }

  _showScrubberTooltip(tooltipEl, ev, centerFrac) {
    if (!tooltipEl || !ev) return;
    const meta = this._getEventMeta(ev);
    const startL = Number(ev.lap) || 1;
    const endL = Number(ev.end_lap) || startL;
    const lapTxt = endL > startL ? `L${startL}\u2013L${endL}` : `Lap ${startL}`;
    const drvHtml = ev.driver_code
      ? `<span class="sim-tt-drv">${this._escHtml(ev.driver_code)}${ev.driver_number ? ` #${this._escHtml(ev.driver_number)}` : ''}</span>`
      : '';
    tooltipEl.innerHTML = `
      <div class="sim-tt-head">
        <span class="sim-tt-badge ${meta.cls}">${meta.badge}</span>
        <span class="sim-tt-lap">${lapTxt}</span>
        ${drvHtml}
      </div>
      <div class="sim-tt-detail">${this._escHtml(ev.detail || meta.badge)}</div>
    `;
    tooltipEl.classList.add('is-visible');
    const parentEl = tooltipEl.offsetParent || tooltipEl.parentElement;
    if (parentEl && typeof parentEl.getBoundingClientRect === 'function') {
      const parentRect = parentEl.getBoundingClientRect();
      const tipRect = tooltipEl.getBoundingClientRect();
      const tipW = Math.max(tipRect.width || 190, 190);
      const halfW = tipW * 0.5;
      const desiredX = centerFrac * parentRect.width;
      const minX = Math.max(halfW, 8 - parentRect.left + halfW);
      const maxX = Math.min(parentRect.width - halfW, (window.innerWidth || 1280) - 8 - parentRect.left - halfW);
      const clampedX = minX <= maxX ? Math.max(minX, Math.min(maxX, desiredX)) : (minX + maxX) * 0.5;
      tooltipEl.style.left = `${clampedX.toFixed(1)}px`;
    } else {
      const clampedPct = Math.max(14, Math.min(86, centerFrac * 100));
      tooltipEl.style.left = `${clampedPct.toFixed(2)}%`;
    }
    if (tooltipEl === this.thScrubberTooltipEl) {
      this.canvasWrap?.classList.add('has-th-tooltip');
    }
  }

  _hideScrubberTooltip(tooltipEl) {
    tooltipEl?.classList.remove('is-visible');
    if (tooltipEl === this.thScrubberTooltipEl) {
      this.canvasWrap?.classList.remove('has-th-tooltip');
    }
  }

  _renderScrubberEvents() {
    const groups = [
      [this.scrubberMarkersEl, this.scrubberBandsEl, this.scrubberTooltipEl],
      [this.thScrubberMarkersEl, this.thScrubberBandsEl, this.thScrubberTooltipEl],
    ];
    const active = this.continuous
      && this.replayMode === 'lap'
      && Boolean(this._lapTimeline?.entries?.length)
      && Array.isArray(this._lapEvents)
      && this._lapEvents.length > 0;

    for (const [markerStrip, bandsLayer, tooltip] of groups) {
      if (!markerStrip || !bandsLayer) continue;
      this._hideScrubberTooltip(tooltip);
      markerStrip.innerHTML = '';
      bandsLayer.innerHTML = '';
      if (!active) continue;

      const pitSvg = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2"/><path d="M8 2.5v2M8 11.5v2M2.5 8h2M11.5 8h2"/></svg>';
      const flagSvg = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 2.5v11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 3h8.5l-2 2.8 2 2.7H4V3z" fill="currentColor"/></svg>';

      const pointItems = [];
      for (const ev of this._lapEvents) {
        const range = this._getEventFracRange(ev);
        if (!range) continue;
        const meta = this._getEventMeta(ev);
        const label = `${meta.badge} Lap ${ev.lap}${ev.driver_code ? ` ${ev.driver_code}` : ''}: ${ev.detail || ''}`;

        if (ev.type === 'sc' || ev.type === 'vsc') {
          const widthPct = Math.max(1.2, (range.endFrac - range.startFrac) * 100);
          const band = document.createElement('div');
          band.className = `sim-scrubber-band ${meta.markerCls}`;
          band.style.left = `${(range.startFrac * 100).toFixed(2)}%`;
          band.style.width = `${widthPct.toFixed(2)}%`;
          bandsLayer.appendChild(band);

          const spanBtn = document.createElement('button');
          spanBtn.type = 'button';
          spanBtn.className = `sim-scrubber-span-btn ${meta.markerCls}`;
          spanBtn.style.left = `${(range.startFrac * 100).toFixed(2)}%`;
          spanBtn.style.width = `${widthPct.toFixed(2)}%`;
          spanBtn.setAttribute('aria-label', label);
          const centerFrac = (range.startFrac + range.endFrac) / 2;
          spanBtn.addEventListener('mouseenter', () => this._showScrubberTooltip(tooltip, ev, centerFrac));
          spanBtn.addEventListener('focus', () => this._showScrubberTooltip(tooltip, ev, centerFrac));
          spanBtn.addEventListener('mouseleave', () => this._hideScrubberTooltip(tooltip));
          spanBtn.addEventListener('blur', () => this._hideScrubberTooltip(tooltip));
          spanBtn.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') this._hideScrubberTooltip(tooltip);
          });
          spanBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._onScrubberSeek(range.seekFrac);
          });
          markerStrip.appendChild(spanBtn);
          continue;
        }
        pointItems.push({ ev, range, meta, label });
      }

      // Cluster nearby point markers by actual pixel distance so mobile (375px / 390px) and dense races have 0 overlap
      pointItems.sort((a, b) => a.range.startFrac - b.range.startFrac);
      const stripWidth = markerStrip.clientWidth || (window.innerWidth <= 640 ? Math.max(150, window.innerWidth - 185) : 720);
      if (markerStrip.clientWidth > 0) this._lastScrubberWidth = markerStrip.clientWidth;
      const minGapPx = 28;
      const clusters = [];
      for (const item of pointItems) {
        const last = clusters[clusters.length - 1];
        if (last && (item.range.startFrac - last.anchorFrac) * stripWidth < minGapPx) {
          last.items.push(item);
          last.anchorFrac = last.items.reduce((s, x) => s + x.range.startFrac, 0) / last.items.length;
        } else {
          clusters.push({ anchorFrac: item.range.startFrac, items: [item] });
        }
      }
      let merged = true;
      while (merged && clusters.length > 1) {
        merged = false;
        for (let i = 0; i < clusters.length - 1; i += 1) {
          if ((clusters[i + 1].anchorFrac - clusters[i].anchorFrac) * stripWidth < minGapPx) {
            clusters[i].items.push(...clusters[i + 1].items);
            clusters[i].anchorFrac = clusters[i].items.reduce((s, x) => s + x.range.startFrac, 0) / clusters[i].items.length;
            clusters.splice(i + 1, 1);
            merged = true;
            break;
          }
        }
      }

      for (const cluster of clusters) {
        if (cluster.items.length === 1) {
          const { ev, range, meta, label } = cluster.items[0];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `sim-scrubber-marker ${meta.markerCls}`;
          btn.style.left = `${(range.startFrac * 100).toFixed(2)}%`;
          btn.setAttribute('aria-label', label);
          btn.innerHTML = ev.type === 'pit' ? pitSvg : flagSvg;
          btn.addEventListener('mouseenter', () => this._showScrubberTooltip(tooltip, ev, range.startFrac));
          btn.addEventListener('focus', () => this._showScrubberTooltip(tooltip, ev, range.startFrac));
          btn.addEventListener('mouseleave', () => this._hideScrubberTooltip(tooltip));
          btn.addEventListener('blur', () => this._hideScrubberTooltip(tooltip));
          btn.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') this._hideScrubberTooltip(tooltip);
          });
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._onScrubberSeek(range.seekFrac);
          });
          markerStrip.appendChild(btn);
        } else {
          const first = cluster.items[0];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sim-scrubber-marker is-cluster';
          btn.style.left = `${(cluster.anchorFrac * 100).toFixed(2)}%`;
          const summary = cluster.items.map((x) => `L${x.ev.lap} ${x.ev.driver_code || x.meta.badge}`).join(' · ');
          btn.setAttribute('aria-label', `${cluster.items.length} events: ${summary}`);
          btn.innerHTML = `<span>${cluster.items.length}</span>`;
          const clusterEv = {
            lap: first.ev.lap,
            end_lap: cluster.items[cluster.items.length - 1].ev.lap,
            type: first.ev.type,
            driver_code: `${cluster.items.length} EVENTS`,
            detail: cluster.items.map((x) => `L${x.ev.lap}${x.ev.driver_code ? ` ${x.ev.driver_code}` : ''}: ${x.ev.detail || x.meta.badge}`).join(' | '),
          };
          let cycleIdx = 0;
          btn.addEventListener('mouseenter', () => this._showScrubberTooltip(tooltip, clusterEv, cluster.anchorFrac));
          btn.addEventListener('focus', () => this._showScrubberTooltip(tooltip, clusterEv, cluster.anchorFrac));
          btn.addEventListener('mouseleave', () => this._hideScrubberTooltip(tooltip));
          btn.addEventListener('blur', () => this._hideScrubberTooltip(tooltip));
          btn.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') this._hideScrubberTooltip(tooltip);
          });
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const target = cluster.items[cycleIdx % cluster.items.length];
            cycleIdx += 1;
            this._onScrubberSeek(target.range.seekFrac);
            this._showScrubberTooltip(tooltip, target.ev, cluster.anchorFrac);
          });
          markerStrip.appendChild(btn);
        }
      }
    }
  }

  _updateLowerThirdBanner() {
    if (!this.lowerThirdEl) return;
    const showContext = this.continuous
      && this.replayMode === 'lap'
      && this._hasTwoDrivers()
      && Boolean(this._session)
      && Array.isArray(this._lapEvents)
      && this._lapEvents.length > 0;

    if (!showContext) {
      if (this._lastLowerThirdKey !== 'hidden') {
        this._lastLowerThirdKey = 'hidden';
        this.lowerThirdEl.classList.remove('is-visible');
      }
      return;
    }

    const curLap = Number(this._session?.lap || this.selectedLap || 1);
    const matching = this._lapEvents.filter((ev) => {
      const s = Number(ev.lap) || 1;
      const e = Number(ev.end_lap) || s;
      return curLap >= s && curLap <= e;
    });

    if (!matching.length) {
      if (this._lastLowerThirdKey !== 'hidden') {
        this._lastLowerThirdKey = 'hidden';
        this.lowerThirdEl.classList.remove('is-visible');
      }
      return;
    }

    const priority = { sc: 0, vsc: 1, pit: 2, flag: 3 };
    matching.sort((a, b) => (priority[a.type] ?? 9) - (priority[b.type] ?? 9));
    const ev = matching[0];
    const key = `${curLap}:${ev.type}:${ev.driver_number ?? ''}:${ev.detail ?? ''}`;
    if (key === this._lastLowerThirdKey) return;
    this._lastLowerThirdKey = key;

    const meta = this._getEventMeta(ev);
    if (this.ltAccentEl) {
      this.ltAccentEl.className = `sim-lt-accent ${meta.cls}`;
    }
    if (this.ltMetaEl) {
      const drvHtml = ev.driver_code
        ? `<span class="sim-tt-drv">${this._escHtml(ev.driver_code)}</span>`
        : '';
      this.ltMetaEl.innerHTML = `
        <span class="sim-lt-lap">LAP ${curLap}</span>
        <span class="sim-tt-badge ${meta.cls}">${meta.badge}</span>
        ${drvHtml}
      `;
    }
    if (this.ltDetailEl) {
      this.ltDetailEl.textContent = ev.detail || meta.badge;
    }
    this.lowerThirdEl.classList.add('is-visible');
  }

  _updateLapDropdown() {
    const total = Math.max(1, this.totalLaps || 1);
    const hasLoadedTotals = Boolean(
      Number(store.state.analysis?.total_laps) > 0
      || Number(store.state.analysis?.comparison_total_laps) > 0
      || Number(this._lapTimeline?.totalLaps) > 0
      || Number(this._session?.totalLaps) > 0
    );
    if (hasLoadedTotals) {
      const clamped = Math.max(1, Math.min(total, this.selectedLap));
      if (clamped !== this.selectedLap || Number(store.state.simLap) !== clamped) {
        this.selectedLap = clamped;
        store.update({ simLap: clamped }, { syncUrl: store.state.viewMode === 'sim', notify: false });
      }
    }
    if (!this.lapSelect) return;
    if (this.lapSelect.options.length !== total) {
      this.lapSelect.innerHTML = Array.from({ length: total }, (_, i) => {
        const l = i + 1;
        return `<option value="${l}">Lap ${l}</option>`;
      }).join('');
    }
    this.lapSelect.value = String(this.selectedLap);
    if (this.lapWrap) {
      this.lapWrap.style.display = this.replayMode === 'lap' ? 'inline-flex' : 'none';
    }
  }

  _updateExplainer() {
    if (!this.explainerEl) return;
    if (this._isNonRaceSession()) {
      this.explainerEl.innerHTML = 'Compare two drivers side-by-side in 3D: <strong>Ghost Start</strong> aligns both flying laps at the line. <strong>Race Clock</strong> is unavailable in non-race sessions.';
    } else {
      this.explainerEl.innerHTML = 'Compare two drivers side-by-side in 3D: <strong>Ghost Start</strong> aligns both cars at the line, while <strong>Race Clock</strong> shows their true on-track gap.';
    }
  }

  _setControlsEnabled(enabled) {
    const isLap = this.replayMode === 'lap';
    const isNonRace = this._isNonRaceSession();
    this._updateExplainer();
    const hasSamples = Boolean(
      this._session && this._session.drivers.some((d) => d.samples.length >= 2),
    );
    const noTimedLaps = this.totalLaps === 0 || Number(store.state.analysis?.comparison_total_laps) === 0;
    const effectiveEnabled = Boolean(enabled) && !noTimedLaps;
    const playEnabled = effectiveEnabled && hasSamples && !this._loadingLap;
    const controls = [
      this.playBtn,
      this.thPlayBtn,
      this.resetBtn,
      this.scrubberEl,
      this.thScrubberEl,
      ...this.camBtns,
      ...this.speedBtns,
      this.thSpeedBtn,
    ];
    for (const el of controls) {
      if (el) el.disabled = !playEnabled;
    }
    for (const b of this.modeBtns) {
      b.disabled = !effectiveEnabled;
    }
    for (const b of this.syncBtns) {
      if (b.dataset.simSync === 'race' && isNonRace) {
        b.disabled = true;
        b.title = 'Race Clock is unavailable in non-race sessions — use Ghost Start';
      } else {
        b.disabled = !effectiveEnabled;
        b.title = '';
      }
    }
    if (this.thSyncBtn) {
      this.thSyncBtn.disabled = !effectiveEnabled || isNonRace;
      this.thSyncBtn.title = isNonRace ? 'Race Clock is unavailable in non-race sessions — use Ghost Start' : '';
    }
    if (this.continuousBtn) this.continuousBtn.disabled = !effectiveEnabled || !isLap || isNonRace;
    if (this.thContinuousBtn) this.thContinuousBtn.disabled = !effectiveEnabled || !isLap || isNonRace;
    if (this.theatreBtn) this.theatreBtn.disabled = !effectiveEnabled;
    if (this.lapSelect) this.lapSelect.disabled = !effectiveEnabled || !isLap;
    if (this.lapPrevBtn) this.lapPrevBtn.disabled = !effectiveEnabled || !isLap || this.selectedLap <= 1;
    if (this.lapNextBtn) this.lapNextBtn.disabled = !effectiveEnabled || !isLap || this.selectedLap >= this.totalLaps;
  }

  showLoadError(message) {
    const msg = message || 'Failed to load session drivers';
    this._sessionLoadError = msg;
    this._fetchAbort?.abort();
    this._loadingLap = false;
    this._fetchError = null;
    this._session = null;
    this.pause({ skipDraw: true });
    this._clearSimCardReadouts();
    if (this.subtitleEl) this.subtitleEl.textContent = `${this._buildSessionSubtitle()} · Failed to load`;
    if (this.emptyOverlayEl) {
      this.emptyOverlayEl.textContent = `Failed to load — retry`;
      this.emptyOverlayEl.classList.remove('hidden');
    }
    this._setControlsEnabled(false);
    this._updateCanvasStatusOverlay();
  }

  clearLoadError() {
    this._sessionLoadError = null;
  }

  resetForSeasonSwitch(targetYear, statusText = 'Loading…') {
    this._sessionLoadError = null;
    this._fetchAbort?.abort();
    this._prefetchAbort?.abort();
    this._lapIndexAbort?.abort();
    this._lapIndexInFlightKey = null;
    this._loadingLap = false;
    this._loadingLapKey = null;
    this._fetchError = null;
    this._lastDriversKey = '';
    this._lastNonRaceKey = '';
    this._session = null;
    this._lapTimeline = null;
    this._lapEvents = [];
    this._lapCache.clear();
    this._inflightLaps.clear();
    this._trackKey = '';
    this._carKey = '';
    this.pause({ skipDraw: true });
    this._clearSimCardReadouts();
    this._renderScrubberEvents();
    this._updateLowerThirdBanner();
    if (this.flagsBannerEl) this.flagsBannerEl.innerHTML = '';
    if (this.subtitleEl) this.subtitleEl.textContent = `${targetYear} Season • ${statusText}`;
    for (const tag of this.tagEls) tag?.classList.add('hidden');
    for (const off of this.offscreenEls) off?.classList.add('hidden');
    if (this._carsGroup) this._carsGroup.visible = false;
    if (this._trailsGroup) this._trailsGroup.visible = false;
    if (this._trackGroup) this._trackGroup.visible = false;
    this._setControlsEnabled(false);
    if (this.emptyOverlayEl) {
      this.emptyOverlayEl.textContent = `${targetYear} Season • ${statusText}`;
      this.emptyOverlayEl.classList.remove('hidden');
    }
    if (this._webglReady && this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  syncFromStore() {
    // Re-sync URL-driven Sim defaults on first run after bootstrap calls store.initFromUrl().
    if (!this._hasSyncedInitialUrl) {
      this._hasSyncedInitialUrl = true;
      const urlMode = store.state.simMode === 'fastest' ? 'fastest' : 'lap';
      const urlSync = store.state.simSync === 'ghost' ? 'ghost' : 'race';
      this.replayMode = urlMode;
      this.syncMode = urlSync;
      if (!this._isNonRaceSession()) {
        this._preferredRaceSyncMode = urlSync;
      }
      const urlLap = Number(store.state.simLap);
      if (Number.isFinite(urlLap) && urlLap >= 1) {
        this.selectedLap = Math.round(urlLap);
      }
      this._syncToggleButtons();
    }

    const { selectedDrivers, sessionKey, analysis } = store.state;
    if (!this._hasTwoDrivers()) {
      this._lastDriversKey = '';
      this._session = null;
      this._lapTimeline = null;
      this._lapEvents = [];
      this._lapCache.clear();
      this._inflightLaps.clear();
      this._renderScrubberEvents();
      this._updateLowerThirdBanner();
      if (this.isTheatre) this.toggleTheatreMode(false);
      this._renderEmptyState('Select two drivers in the left panel to compare laps in 3D');
      return;
    }

    const totalFromAnalysis = Number(analysis?.comparison_total_laps ?? analysis?.total_laps);
    const driversKey = `${sessionKey}:${selectedDrivers.slice(0, 2).join(',')}`;
    if (driversKey !== this._lastDriversKey) {
      this._lastDriversKey = driversKey;
      this._fetchAbort?.abort();
      this._prefetchAbort?.abort();
      this._lapIndexAbort?.abort();
      this._session = null;
      this._fetchError = null;
      this._loadingLap = false;
      this._loadingLapKey = null;
      this._lapIndexInFlightKey = null;
      this._trackKey = '';
      this._carKey = '';
      this._driverVisuals = null;
      this._worldTransform = null;
      this._trackCurve = null;
      this._trackLengthWorld = 0;
      this._lapTimeline = null;
      this._lapEvents = [];
      this._lapIndexError = null;
      this._lastLowerThirdKey = '';
      this._lapCache.clear();
      this._inflightLaps.clear();
      this.sessionTotalLaps = null;
      this.totalLapsSource = null;
      this.totalLaps = 1;
      this._syncLapTotalsFromSource(analysis);
      this._renderScrubberEvents();
      this._updateLowerThirdBanner();
      this.elapsedSec = 0;
      this.pause({ skipDraw: true });
      const urlSimLap = Number(store.state.simLap);
      const refLapNum = Number(store.state.telemetry?.laps?.[0]?.lap_number);
      if (Number.isFinite(urlSimLap) && urlSimLap >= 1) {
        this.selectedLap = Math.max(1, Math.min(this.totalLaps > 1 ? this.totalLaps : urlSimLap, Math.round(urlSimLap)));
      } else {
        this.selectedLap = Number.isFinite(refLapNum) && refLapNum >= 1
          ? Math.min(this.totalLaps, refLapNum)
          : 1;
      }
      this._clearSimCardReadouts();
      if (this.subtitleEl) this.subtitleEl.textContent = this._buildSessionSubtitle();
    } else if (analysis) {
      this._syncLapTotalsFromSource(analysis);
      if (this._session) {
        this._session.totalLaps = Math.max(this._session.totalLaps || 0, this.totalLaps);
      }
      if (this.subtitleEl && this._session) {
        const [d1, d2] = this._session.drivers;
        const modeLabel = this.replayMode === 'lap' ? `Lap ${this._session.lap}` : 'Fastest Clean';
        this.subtitleEl.textContent = `${this._buildSessionSubtitle()} · ${modeLabel} · ${d1.code} (${formatLapTime(d1.lapTime)}) vs ${d2.code} (${formatLapTime(d2.lapTime)})`;
      }
      this._updateTheatreNote();
      this._updateFlagsBanner();
    }

    // Qualifying / SQ / Practice honest mode: disable continuous timeline & default to Ghost Start
    const isNonRace = this._isNonRaceSession();
    const nonRaceKey = `${sessionKey}:${isNonRace}`;
    if (nonRaceKey !== this._lastNonRaceKey) {
      this._lastNonRaceKey = nonRaceKey;
      if (isNonRace) {
        this.continuous = false;
        this._syncContinuousButtons();
        if (this.syncMode !== 'ghost') {
          this.syncMode = 'ghost';
          this._syncToggleButtons();
          if (this.thSyncBtn) this.thSyncBtn.textContent = 'Ghost Start';
        }
      } else {
        let savedCont = null;
        try {
          savedCont = window.localStorage?.getItem('pitwall_sim_continuous');
        } catch (_) {}
        this.continuous = savedCont === null ? true : savedCont === '1';
        this._syncContinuousButtons();
        const restoreSync = this._preferredRaceSyncMode === 'ghost' ? 'ghost' : 'race';
        if (this.syncMode !== restoreSync) {
          this.syncMode = restoreSync;
          this._syncToggleButtons();
          if (this.thSyncBtn) this.thSyncBtn.textContent = restoreSync === 'race' ? 'Race Clock' : 'Ghost Start';
          store.update({ simSync: restoreSync }, { syncUrl: store.state.viewMode === 'sim', notify: false });
        }
      }
    }
    this._updateExplainer();

    if (!this._hasValidRosterDrivers()) {
      this._updateLapDropdown();
      if (this._sessionLoadError) {
        if (this.subtitleEl) this.subtitleEl.textContent = `${this._buildSessionSubtitle()} · Failed to load`;
        if (this.emptyOverlayEl) {
          this.emptyOverlayEl.textContent = 'Failed to load — retry';
          this.emptyOverlayEl.classList.remove('hidden');
        }
        return;
      }
      this._renderEmptyState('Validating session drivers…');
      return;
    }
    this._sessionLoadError = null;

    if (store.state.viewMode !== 'sim') {
      return;
    }

    if (this.continuous && this.replayMode === 'lap' && !this._lapTimeline && !this._lapIndexAbort?.signal?.aborted) {
      this._loadLapIndex();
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

  prefetchActive() {
    if (!this._hasValidRosterDrivers() || this.replayMode !== 'lap') return;
    const cacheKey = this._getLapCacheKey(this.selectedLap);
    if ((this._loadingLap && this._loadingLapKey === cacheKey) || this._getCachedLap(this.selectedLap)) {
      if (this.continuous && !this._lapTimeline && !this._lapIndexInFlightKey) {
        this._loadLapIndex();
      }
      return;
    }
    this._fetchOrGetLap(this.selectedLap).catch(() => {});
    if (this.continuous && !this._lapTimeline && !this._lapIndexInFlightKey) {
      this._loadLapIndex();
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
        const curW = this.scrubberMarkersEl?.clientWidth || this.thScrubberMarkersEl?.clientWidth || 0;
        if (curW > 0 && curW !== this._lastScrubberWidth) {
          this._renderScrubberEvents();
        }
      }
    });
  }

  _refreshSessionData() {
    if (!this._hasValidRosterDrivers()) return;
    if (this.totalLaps === 0 || Number(store.state.analysis?.comparison_total_laps) === 0) {
      this._fetchAbort?.abort();
      this._loadingLap = false;
      this._fetchError = null;
      this._session = null;
      this._renderEmptyState('No timed laps available');
      this._updateTheatreNote();
      return;
    }
    if (this.replayMode === 'fastest') {
      this._fetchAbort?.abort();
      this._loadingLap = false;
      this._fetchError = null;
      this._updateCanvasStatusOverlay();
      this._session = buildFastestCleanSession(store.state.telemetry, store.state.analysis);
      this._applySession();
    } else if (store.state.viewMode === 'sim') {
      this._loadLapReplay();
    } else {
      this._applySession();
    }
  }

  async _loadLapReplay({ preserveElapsed = false, keepPlaying = false, seamless = false } = {}) {
    if (!this._hasValidRosterDrivers() || this.replayMode !== 'lap') return;
    const targetLap = this.selectedLap;

    // Fast path: cached lap in Continuous / revisit mode
    const cached = this._getCachedLap(targetLap);
    if (cached) {
      this._loadingLap = false;
      this._fetchError = null;
      this._updateCanvasStatusOverlay();
      this._session = cached;
      this._syncLapTotalsFromSource(cached);
      const analysisTotal = Number(store.state.analysis?.comparison_total_laps ?? store.state.analysis?.total_laps);
      const bestTotal = Math.max(
        Number.isFinite(analysisTotal) && analysisTotal > 0 ? analysisTotal : 0,
        this._session.totalLaps || 0,
      );
      if (bestTotal > 0) {
        this.totalLaps = bestTotal;
        this._session.totalLaps = bestTotal;
        this._updateLapDropdown();
      }
      if (!preserveElapsed) this.elapsedSec = 0;
      if (!seamless) this._camSnapNext = true;
      this._applySession();
      this._prefetchNextLaps();
      if (keepPlaying && !this.playing) this.play();
      return;
    }

    const cacheKey = this._getLapCacheKey(targetLap);
    if (this._loadingLap && this._loadingLapKey === cacheKey) return;

    this._fetchAbort?.abort();
    const ctrl = new AbortController();
    this._fetchAbort = ctrl;
    this._loadingLap = true;
    this._loadingLapKey = cacheKey;
    this._loadStartedAt = performance.now();
    this._fetchError = null;
    this._setControlsEnabled(true);
    this._updateFlagsBanner();
    this._updateCanvasStatusOverlay();

    try {
      const built = await this._fetchOrGetLap(targetLap, ctrl.signal);
      if (ctrl.signal.aborted || targetLap !== this.selectedLap) return;
      this._loadingLap = false;
      this._loadingLapKey = null;
      this._session = built;
      this._syncLapTotalsFromSource(built);
      const analysisTotal = Number(store.state.analysis?.comparison_total_laps ?? store.state.analysis?.total_laps);
      const bestTotal = Math.max(
        Number.isFinite(analysisTotal) && analysisTotal > 0 ? analysisTotal : 0,
        this._session.totalLaps || 0,
      );
      if (bestTotal > 0) {
        this.totalLaps = bestTotal;
        this._session.totalLaps = bestTotal;
        this._updateLapDropdown();
      }
      if (!preserveElapsed) this.elapsedSec = 0;
      if (!seamless) this._camSnapNext = true;
      this._updateCanvasStatusOverlay();
      this._applySession();
      this._prefetchNextLaps();
      if (keepPlaying && !this.playing) this.play();
    } catch (err) {
      if (err?.name === 'AbortError') {
        if (this._fetchAbort === ctrl) {
          this._loadingLap = false;
          this._updateCanvasStatusOverlay();
          this._applySession();
        }
        return;
      }
      this._loadingLap = false;
      this._fetchError = err?.message || 'Failed to load lap replay';
      this._session = null;
      this._updateCanvasStatusOverlay();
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
    this._updateCanvasStatusOverlay();
    if (this._carsGroup) this._carsGroup.visible = true;
    if (this._trackGroup) this._trackGroup.visible = true;
    if (this._trailsGroup) this._trailsGroup.visible = true;

    const modeLabel = this.replayMode === 'lap' ? `Lap ${this._session.lap}` : 'Fastest Clean';
    if (this.subtitleEl) {
      this.subtitleEl.textContent = `${this._buildSessionSubtitle()} · ${modeLabel} · ${d1.code} (${formatLapTime(d1.lapTime)}) vs ${d2.code} (${formatLapTime(d2.lapTime)})`;
    }
    if (this.camCar1Btn) this.camCar1Btn.textContent = `Follow ${d1.code}`;
    if (this.camCar2Btn) this.camCar2Btn.textContent = `Follow ${d2.code}`;

    this._driverVisuals = _resolveDriverVisuals(d1, d2);
    [d1, d2].forEach((drv, i) => {
      const vis = this._driverVisuals[i];
      const uiColor = vis.trailColor;
      const els = this.carEls[i];
      if (els?.card) els.card.style.setProperty('--car-accent', uiColor);
      if (els?.dot) els.dot.style.background = uiColor;
      if (els?.name) els.name.textContent = drv.number ? `${drv.code} #${drv.number}` : drv.code;
      if (els?.card && !els.pitStartBadge && els.name?.parentElement) {
        const pill = document.createElement('span');
        pill.className = 'sim-status-pill flag-pit sim-pit-start-pill hidden';
        pill.textContent = 'PIT-LANE START';
        els.name.parentElement.appendChild(pill);
        els.pitStartBadge = pill;
      }
      if (els?.pitStartBadge) {
        const showPitStart = Boolean(
          this.replayMode === 'lap' &&
          this._session?.lap === 1 &&
          !this._isNonRaceSession() &&
          drv.pitLaneStart,
        );
        els.pitStartBadge.classList.toggle('hidden', !showPitStart);
      }
      if (els?.compound) {
        const comp = getCompoundMeta(drv.compound);
        const ageTxt = drv.tyreAge !== null ? ` · ${drv.tyreAge}L` : '';
        els.compound.textContent = drv.compound ? `${comp.label.toUpperCase()}${ageTxt}` : 'TYRE —';
      }
      if (els?.lapTimeEl) {
        els.lapTimeEl.textContent = drv.lapTime > 0 ? `Lap: ${formatLapTime(drv.lapTime)}` : 'Lap: Out/In (Untimed)';
      }
      const tag = this.tagEls[i];
      if (tag) {
        tag.textContent = drv.code;
        tag.style.setProperty('--tag-color', uiColor);
      }
    });

    this._setControlsEnabled(true);
    this._updateFlagsBanner();
    this._updateTheatreNote();
    this._rebuildTrackIfNeeded();
    this._rebuildCarsAndTrailsIfNeeded(d1, d2);
    this.draw(0);
  }

  _renderEmptyState(message) {
    this.pause();
    const hasTwo = this._hasTwoDrivers();
    this._setControlsEnabled(hasTwo);
    this._clearSimCardReadouts();
    if (!hasTwo) {
      this._fetchAbort?.abort();
      this._loadingLap = false;
      this._lapIndexError = null;
      this._fetchError = null;
      this._session = null;
      if (this.subtitleEl) this.subtitleEl.textContent = message;
    } else if (this.subtitleEl) {
      this.subtitleEl.textContent = `${this._buildSessionSubtitle()} · ${message}`;
    }
    const hasUnavailableTelemetry = Boolean(
      this._session &&
      Array.isArray(this._session.drivers) &&
      !this._session.drivers.some((d) => d.samples.length >= 2),
    );
    if (this.emptyOverlayEl) {
      if (this._fetchError || hasUnavailableTelemetry) {
        this.emptyOverlayEl.classList.add('hidden');
      } else {
        this.emptyOverlayEl.textContent = message;
        this.emptyOverlayEl.classList.remove('hidden');
      }
    }
    this._updateCanvasStatusOverlay();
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
    if (!this._hasTwoDrivers()) {
      this.flagsBannerEl.innerHTML = '';
      return;
    }
    const pills = [];
    if (this._isNonRaceSession()) {
      const sessName = this._getCurrentSessionObj()?.session?.session_name || 'Qualifying';
      pills.push(`<span class="sim-status-pill">${this._escHtml(sessName)} · Flying/Out-In Laps (Non-Continuous)</span>`);
    }
    if (this._loadingLap) {
      const waitSec = this._loadStartedAt ? Math.floor((performance.now() - this._loadStartedAt) / 1000) : 0;
      const elapsedSuffix = waitSec >= 3 ? ` (${waitSec}s)` : '';
      pills.push(`<span class="sim-status-pill">Loading Lap ${this.selectedLap}…${elapsedSuffix}</span>`);
    }
    if (this.continuous && this.replayMode === 'lap') {
      const { displayTotal, labelKind } = this._getDisplayTotalLaps();
      const denom = displayTotal || this.totalLaps;
      const contLabel = labelKind === 'comparison_fallback'
        ? `Continuous · Comparison Lap ${this.selectedLap}/${denom} (session distance unavailable)`
        : `Continuous · Lap ${this.selectedLap}/${denom}`;
      pills.push(`<span class="sim-status-pill">${contLabel}</span>`);
      if (labelKind === 'session' && displayTotal > 0 && this.totalLaps > 0 && this.totalLaps < displayTotal) {
        pills.push(`<span class="sim-status-pill flag-miss">Comparison data ends at Lap ${this.totalLaps} (race distance: ${displayTotal} laps)</span>`);
      }
      if (this._lapIndexError) {
        pills.push('<span class="sim-status-pill flag-del">Lap Index Unavailable</span>');
      }
    } else {
      const { displayTotal, labelKind } = this._getDisplayTotalLaps();
      if (labelKind === 'session' && displayTotal > 0 && this.totalLaps > 0 && this.totalLaps < displayTotal) {
        pills.push(`<span class="sim-status-pill flag-miss">Comparison data ends at Lap ${this.totalLaps} (race distance: ${displayTotal} laps)</span>`);
      } else if (labelKind === 'comparison_fallback' && this.totalLaps > 0) {
        pills.push('<span class="sim-status-pill flag-del">Comparison Laps (session distance unavailable)</span>');
      }
    }
    const f = this._session?.flags;
    if (f) {
      if (
        this.replayMode === 'lap' &&
        this._session?.lap === 1 &&
        !this._isNonRaceSession() &&
        Array.isArray(this._session?.drivers)
      ) {
        const pitStartDrivers = this._session.drivers
          .filter((d) => Boolean(d.pitLaneStart))
          .map((d) => this._escHtml(d.code));
        if (pitStartDrivers.length > 0) {
          pills.push(`<span class="sim-status-pill flag-pit">PIT-LANE START: ${pitStartDrivers.join(', ')}</span>`);
        }
      }
      if (f.pit) pills.push('<span class="sim-status-pill flag-pit">Pit Lap</span>');
      if (f.safety_car) pills.push('<span class="sim-status-pill flag-sc">Safety Car</span>');
      if (f.vsc) pills.push('<span class="sim-status-pill flag-vsc">VSC</span>');
      if (f.deleted) pills.push('<span class="sim-status-pill flag-del">Deleted Lap</span>');
      if (f.missing_telemetry) {
        const missingDrivers = this._session.drivers.filter((d) => d.samples.length < 2).map((d) => d.code);
        const isNonRace = this._isNonRaceSession();
        const label = missingDrivers.length === 1
          ? (isNonRace ? `No Telemetry: ${missingDrivers[0]}` : `DNF / Missing: ${missingDrivers[0]}`)
          : 'Missing Telemetry';
        pills.push(`<span class="sim-status-pill flag-miss">${label}</span>`);
      }
    }
    if (this.syncMode === 'race' && this.replayMode === 'lap' && this._session) {
      const rc = computeRaceClockOffsets(
        store.state.analysis,
        store.state.selectedDrivers,
        this._session.lap,
        this._lapTimeline,
      );
      if (!rc.supported) {
        const why = rc.reason ? ` (${rc.reason})` : ' (No Cumulative Gap)';
        pills.push(`<span class="sim-status-pill">Race Clock: Start-Aligned${why}</span>`);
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
      this._lapTimeline,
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

    const telSessionOk = Number(store.state.telemetry?.session_key) === Number(store.state.sessionKey);
    const telRef = telSessionOk && Array.isArray(store.state.telemetry?.laps)
      ? store.state.telemetry.laps
          .slice()
          .sort((a, b) => (Number(a?.driver_number) - Number(b?.driver_number))
            || (Number(a?.lap_number) - Number(b?.lap_number))
            || String(a?.lap_id || '').localeCompare(String(b?.lap_id || '')))[0] || null
      : null;
    let xs = Array.isArray(telRef?.x) && telRef.x.length >= 20 ? telRef.x : null;
    let ys = Array.isArray(telRef?.y) && telRef.y.length >= 20 ? telRef.y : null;
    let keySrc = telRef?.lap_id ? `tel:${store.state.sessionKey}:${telRef.lap_id}` : null;

    const bestRepDrv = this._session.drivers
      .filter((d) => d.samples.length >= 20)
      .sort((a, b) => (b.samples.length - a.samples.length)
        || (Number(a.number) - Number(b.number))
        || String(a.code || '').localeCompare(String(b.code || '')))[0] || null;

    if (xs && ys && bestRepDrv) {
      let tMinX = Infinity, tMaxX = -Infinity, tMinY = Infinity, tMaxY = -Infinity;
      for (let i = 0; i < Math.min(xs.length, ys.length); i += 1) {
        const x = Number(xs[i]);
        const y = Number(ys[i]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) continue;
        if (x < tMinX) tMinX = x;
        if (x > tMaxX) tMaxX = x;
        if (y < tMinY) tMinY = y;
        if (y > tMaxY) tMaxY = y;
      }
      const padX = Math.max(100, (tMaxX - tMinX) * 0.15);
      const padY = Math.max(100, (tMaxY - tMinY) * 0.15);
      let inside = 0;
      let checked = 0;
      const step = Math.max(1, Math.floor(bestRepDrv.samples.length / 25));
      for (let i = 0; i < bestRepDrv.samples.length; i += step) {
        const s = bestRepDrv.samples[i];
        if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || (s.x === 0 && s.y === 0)) continue;
        checked += 1;
        if (s.x >= tMinX - padX && s.x <= tMaxX + padX && s.y >= tMinY - padY && s.y <= tMaxY + padY) {
          inside += 1;
        }
      }
      if (checked > 0 && inside / checked < 0.8) {
        xs = null;
        ys = null;
      }
    }

    if (!xs || !ys) {
      if (!bestRepDrv) return;
      xs = bestRepDrv.samples.map((s) => s.x);
      ys = bestRepDrv.samples.map((s) => s.y);
      keySrc = `rep:${store.state.sessionKey}:${this._session.lap}:${bestRepDrv.code}:${xs.length}`;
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
      if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) continue;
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
      if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) continue;
      const pt = new THREE.Vector3((x - cx) * scale, 0, -(y - cy) * scale);
      if (rawPts.length > 0 && pt.distanceTo(rawPts[rawPts.length - 1]) < 0.8) continue;
      rawPts.push(pt);
    }
    const d01 = rawPts.length >= 2 ? rawPts[1].clone().sub(rawPts[0]).normalize() : null;
    while (rawPts.length > 20) {
      const last = rawPts[rawPts.length - 1];
      const dist = last.distanceTo(rawPts[0]);
      if (dist > 120.0) break;
      const toStart = rawPts[0].clone().sub(last).normalize();
      if (dist < 6.0 || (d01 && toStart.dot(d01) < 0.35)) rawPts.pop();
      else break;
    }
    if (rawPts.length < 10) return;

    const curve = new THREE.CatmullRomCurve3(rawPts, true, 'centripetal');
    this._trackCurve = curve;
    this._trackLengthWorld = curve.getLength();
    const sampledPts = [];
    const sampledTangents = [];
    for (let i = 0; i < CURVE_SAMPLES; i += 1) {
      const u = i / CURVE_SAMPLES;
      sampledPts.push(curve.getPointAt(u));
      sampledTangents.push(curve.getTangentAt(u).normalize());
    }

    // Runoff context apron
    const runoffGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, RUNOFF_HALF_W, -0.10);
    const runoffMesh = new THREE.Mesh(
      runoffGeo,
      new THREE.MeshLambertMaterial({
        color: 0x124642,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      }),
    );
    runoffMesh.frustumCulled = false;
    this._trackGroup.add(runoffMesh);

    // Dark asphalt ribbon
    const asphaltGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, TRACK_HALF_W, 0.0);
    const asphaltMesh = new THREE.Mesh(
      asphaltGeo,
      new THREE.MeshLambertMaterial({
        color: 0x2c2f36,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    asphaltMesh.frustumCulled = false;
    this._trackGroup.add(asphaltMesh);

    // Crisp white edge lines
    const edgeMat = new THREE.MeshBasicMaterial({
      color: 0xe5e7eb,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const leftEdge = new THREE.Mesh(
      buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.16, 0.06, -(TRACK_HALF_W - 0.32)),
      edgeMat,
    );
    const rightEdge = new THREE.Mesh(
      buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.16, 0.06, TRACK_HALF_W - 0.32),
      edgeMat,
    );
    leftEdge.frustumCulled = false;
    rightEdge.frustumCulled = false;
    this._trackGroup.add(leftEdge);
    this._trackGroup.add(rightEdge);

    // Red/white kerbs (corners only)
    const kerbMesh = new THREE.Mesh(
      buildKerbGeometry(THREE, sampledPts, sampledTangents, TRACK_HALF_W),
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    kerbMesh.frustumCulled = false;
    this._trackGroup.add(kerbMesh);

    // Procedural barrier strips along both edges of runoff corridor
    const barrierMat = new THREE.MeshBasicMaterial({
      color: 0xcbd5e1,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    for (const side of [-1, 1]) {
      const bGeo = buildRibbonGeometry(THREE, sampledPts, sampledTangents, 0.24, 0.14, side * (RUNOFF_HALF_W + 0.35));
      const bMesh = new THREE.Mesh(bGeo, barrierMat);
      bMesh.frustumCulled = false;
      this._trackGroup.add(bMesh);
    }

    // Corner-outside tyre-stack / marker posts (instanced)
    const cornerPosts = [];
    const nPts = sampledPts.length;
    for (let i = 0; i < nPts; i += 4) {
      const t0 = sampledTangents[(i - 4 + nPts) % nPts];
      const t1 = sampledTangents[(i + 4) % nPts];
      const crossY = t0.x * t1.z - t0.z * t1.x;
      if (Math.abs(crossY) < 0.075) continue;
      const outSide = crossY > 0 ? -1 : 1;
      const p = sampledPts[i];
      const tn = sampledTangents[i];
      const nx = -tn.z * outSide;
      const nz = tn.x * outSide;
      cornerPosts.push({ x: p.x + nx * (RUNOFF_HALF_W - 0.8), z: p.z + nz * (RUNOFF_HALF_W - 0.8) });
    }
    if (cornerPosts.length > 0 && THREE.InstancedMesh) {
      const postGeo = new THREE.BoxGeometry(1.1, 0.9, 1.1);
      const postMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
      const inst = new THREE.InstancedMesh(postGeo, postMat, cornerPosts.length);
      const dummy = new THREE.Object3D();
      cornerPosts.forEach((cp, idx) => {
        dummy.position.set(cp.x, 0.45, cp.z);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.frustumCulled = false;
      this._trackGroup.add(inst);
    }

    // Simple floodlight poles spaced evenly outside barriers (collision-checked, no dynamic shadows)
    const poleCount = Math.min(16, Math.max(8, Math.floor(nPts / 45)));
    const poleStep = Math.max(1, Math.floor(nPts / poleCount));
    const poleGeo = new THREE.CylinderGeometry(0.20, 0.30, 14, 6);
    const poleMat = new THREE.MeshLambertMaterial({ color: 0x475569 });
    const headGeo = new THREE.BoxGeometry(1.6, 0.45, 0.8);
    const headMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1 });
    const poleClearSq = (RUNOFF_HALF_W + 10.0) ** 2;
    for (let i = 0; i < nPts; i += poleStep) {
      const p = sampledPts[i];
      const tn = sampledTangents[i];
      const nx = -tn.z;
      const nz = tn.x;
      const px = p.x + nx * (RUNOFF_HALF_W + 12.0);
      const pz = p.z + nz * (RUNOFF_HALF_W + 12.0);
      let poleClear = true;
      for (let j = 0; j < nPts; j += 6) {
        const dx = sampledPts[j].x - px;
        const dz = sampledPts[j].z - pz;
        if (dx * dx + dz * dz < poleClearSq) {
          poleClear = false;
          break;
        }
      }
      if (!poleClear) continue;
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(px, 7, pz);
      this._trackGroup.add(pole);
      const head = new THREE.Mesh(headGeo, headMat);
      head.position.set(px, 14.2, pz);
      head.lookAt(p.x, 0, p.z);
      this._trackGroup.add(head);
    }

    // Grandstand blocks at up to 3 longest straight segments (collision-checked)
    const standCandidates = [Math.floor(nPts * 0.02), Math.floor(nPts * 0.34), Math.floor(nPts * 0.72)];
    const standBaseMat = new THREE.MeshLambertMaterial({ color: 0x1e242c });
    const standRoofMat = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
    const minClearSq = (RUNOFF_HALF_W + 14) ** 2;
    for (const idx of standCandidates) {
      const p = sampledPts[idx % nPts];
      const tn = sampledTangents[idx % nPts];
      const nx = -tn.z;
      const nz = tn.x;
      const gx = p.x + nx * (RUNOFF_HALF_W + 20);
      const gz = p.z + nz * (RUNOFF_HALF_W + 20);
      let clear = true;
      for (let j = 0; j < nPts; j += 6) {
        const dx = sampledPts[j].x - gx;
        const dz = sampledPts[j].z - gz;
        if (dx * dx + dz * dz < minClearSq) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      const g = new THREE.Group();
      g.position.set(gx, 0, gz);
      g.lookAt(p.x, 0, p.z);
      const body = new THREE.Mesh(new THREE.BoxGeometry(58, 9, 14), standBaseMat);
      body.position.y = 4.5;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(60, 1.4, 16), standRoofMat);
      roof.position.y = 9.7;
      g.add(body, roof);
      this._trackGroup.add(g);
    }

    // Start / Finish chequered line
    this._trackGroup.add(buildStartFinishMesh(THREE, sampledPts[0], sampledTangents[0], TRACK_HALF_W));
    this._camSnapNext = true;
  }

  _rebuildCarsAndTrailsIfNeeded(d1, d2) {
    const THREE = window.THREE;
    if (!this._webglReady || !THREE) return;
    const visuals = this._driverVisuals || _resolveDriverVisuals(d1, d2);
    this._driverVisuals = visuals;
    const key = `${visuals[0].bodyColor}:${visuals[0].trailColor}:${visuals[1].bodyColor}:${visuals[1].trailColor}`;
    if (key === this._carKey) return;
    this._carKey = key;

    while (this._carsGroup.children.length > 0) this._carsGroup.children.pop();
    while (this._trailsGroup.children.length > 0) {
      const m = this._trailsGroup.children.pop();
      m.geometry?.dispose?.();
      m.material?.dispose?.();
    }

    this._carMeshes = [
      createF1CarMesh(THREE, visuals[0].bodyColor, false, visuals[0].accentColor),
      createF1CarMesh(THREE, visuals[1].bodyColor, true, visuals[1].accentColor),
    ];
    this._carsGroup.add(this._carMeshes[0], this._carMeshes[1]);

    this._trailMeshes = [
      createTrailRibbon(THREE, visuals[0].trailColor),
      createTrailRibbon(THREE, visuals[1].trailColor),
    ];
    this._trailsGroup.add(this._trailMeshes[0], this._trailMeshes[1]);
  }

  play() {
    if (this.playing || !this._session) return;
    const maxTime = this._getSimDuration();
    if (this.elapsedSec >= maxTime) {
      if (this.continuous && this.replayMode === 'lap' && this.selectedLap < this.totalLaps) {
        this._advanceToNextLap(0);
        return;
      }
      this.elapsedSec = 0;
    }

    this.playing = true;
    if (this.playBtn) this.playBtn.textContent = 'Pause';
    if (this.thPlayBtn) this.thPlayBtn.textContent = 'Pause';
    this._lastTs = null;
    if (this.continuous && this.replayMode === 'lap') {
      this._prefetchNextLaps();
    }

    const tick = (ts) => {
      if (!this.playing || document.hidden || store.state.viewMode !== 'sim') {
        this.pause();
        return;
      }
      const dur = this._getSimDuration();
      let dt = 0;
      if (this._lastTs !== null) {
        dt = Math.min(0.1, (ts - this._lastTs) / 1000);
        this.elapsedSec += dt * this.speed;
      }
      this._lastTs = ts;

      if (this.elapsedSec >= dur) {
        if (this.continuous && this.replayMode === 'lap' && this.selectedLap < this.totalLaps) {
          const overshoot = Math.max(0, this.elapsedSec - dur);
          const continued = this._advanceToNextLap(overshoot);
          if (!continued) return;
        } else {
          this.elapsedSec = dur;
          this.draw(dt);
          this.pause();
          return;
        }
      } else {
        this.draw(dt);
      }
      this._rafId = window.requestAnimationFrame(tick);
    };
    this._rafId = window.requestAnimationFrame(tick);
  }

  _advanceToNextLap(overshoot) {
    this.selectedLap += 1;
    if (this.lapSelect) this.lapSelect.value = String(this.selectedLap);
    this.elapsedSec = overshoot;
    const cached = this._getCachedLap(this.selectedLap);
    if (cached) {
      this._session = cached;
      if (this._session.totalLaps > 0) {
        this.totalLaps = this._session.totalLaps;
        this._updateLapDropdown();
      }
      const hasSamples = this._session.drivers.some((d) => d.samples.length >= 2);
      if (!hasSamples && this.selectedLap < this.totalLaps) {
        // Honest DNF/missing lap skip in Continuous playback
        return this._advanceToNextLap(0);
      }
      this._applySession();
      this._prefetchNextLaps();
      return true;
    }

    // Not yet cached: pause RAF loop briefly, load lap, and auto-resume
    this.pause({ skipDraw: true });
    this._loadLapReplay({ preserveElapsed: true, keepPlaying: true, seamless: true });
    return false;
  }

  pause({ skipDraw = false } = {}) {
    this.playing = false;
    const maxTime = this._getSimDuration();
    const atFinish = this.elapsedSec >= maxTime && (!this.continuous || this.selectedLap >= this.totalLaps);
    const label = atFinish && this._session ? 'Replay' : 'Play';
    if (this.playBtn) this.playBtn.textContent = label;
    if (this.thPlayBtn) this.thPlayBtn.textContent = label;
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._lastTs = null;
    // Ensure track & cars render cleanly on pause frame
    if (!skipDraw && store.state.viewMode === 'sim' && this._session) {
      this.draw(0);
    }
  }

  reset() {
    this.elapsedSec = 0;
    this.pause({ skipDraw: true });
    this.setSpeed(1);
    this._camSnapNext = true;
    if (this.continuous && this.replayMode === 'lap' && this.selectedLap !== 1) {
      this.selectedLap = 1;
      if (this.lapSelect) this.lapSelect.value = '1';
      this._loadLapReplay();
      return;
    }
    this.draw(0);
  }

  _updateTrail(idx, driver, tNow, offset) {
    const mesh = this._trailMeshes[idx];
    if (!mesh) return;
    if (!driver?.samples || driver.samples.length < 2 || tNow <= 0.05) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    const posAttr = mesh.geometry.attributes.position;
    const alphaAttr = mesh.geometry.attributes.aAlpha;

    for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
      const frac = i / (TRAIL_SEGMENTS - 1); // 0 = oldest tail, 1 = car rear
      const halfW = 0.08 + 0.54 * Math.pow(frac, 0.85);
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
      const offWeight = Math.pow(frac, 1.4);
      const cx = w.x + offset.x * offWeight;
      const cz = w.z + offset.z * offWeight;

      const v0 = i * 2;
      posAttr.setXYZ(v0, cx - nx * halfW, 0.07, cz - nz * halfW);
      posAttr.setXYZ(v0 + 1, cx + nx * halfW, 0.07, cz + nz * halfW);
      const alpha = Math.pow(frac, 1.65) * 0.9;
      alphaAttr.setX(v0, alpha);
      alphaAttr.setX(v0 + 1, alpha);
    }
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  _getStandingGridCorrection(d1, d2) {
    if (!this._session || this.syncMode !== 'race' || this.replayMode !== 'lap') return null;
    if (this._isNonRaceSession() || this._session.lap !== 1) return null;
    const f = this._session.flags || {};
    const corr = resolveStandingGridStartCorrection(d1, d2, {
      isRace: true,
      lap: 1,
      isRollingOrSc: Boolean(f.safety_car || f.vsc),
      isPitLane: Boolean(f.pit || d1?.pitLaneStart || d2?.pitLaneStart),
    });
    return corr.applied ? corr : null;
  }

  _updateReadouts(d1, d2, s1, s2, t1, t2, maxTime) {
    if (this.lapReadout) {
      const { displayTotal, labelKind } = this._getDisplayTotalLaps();
      if (this.replayMode === 'lap') {
        const denom = displayTotal || this.totalLaps;
        const prefix = labelKind === 'comparison' ? 'Comparison Lap' : 'Lap';
        const lapLabel = this.continuous
          ? `${prefix} ${this._session.lap}/${denom}`
          : `${prefix} ${this._session.lap}`;
        this.lapReadout.textContent = `${d1.code} vs ${d2.code} · ${lapLabel}`;
      } else {
        this.lapReadout.textContent = `${d1.code} L${d1.lapNumber || '—'} vs ${d2.code} L${d2.lapNumber || '—'}`;
      }
    }

    const rc = this._getStartOffsets();
    const offsets = rc.offsets || [0, 0];
    const clampedElapsed = Math.max(0, Math.min(this.elapsedSec, maxTime));
    let gapVal = null;
    if (this.replayMode === 'fastest' && clampedElapsed >= maxTime) {
      gapVal = Math.abs((d1.lapTime || 0) - (d2.lapTime || 0));
    } else {
      gapVal = computeDistanceGapSec(d1, d2, s1, s2, offsets, clampedElapsed);
    }

    // Spatial separation fallback ONLY in Race Clock mode (e.g. Lap 1 standing start grid slots).
    // In Ghost Start mode, cars launch side-by-side at t=0 so GAP must start at +0.000s.
    const gridCorr = this._getStandingGridCorrection(d1, d2);
    const gridW = gridCorr ? gridCorrectionBlendWeight(clampedElapsed, gridCorr.blendWindowSec) : 0;
    if (this.syncMode === 'race' && !this._isNonRaceSession() && !rc.isLapped && gapVal !== null && gapVal < 0.01 && s1 && s2 && this._worldTransform) {
      const s1x = gridCorr && gridCorr.trailerIndex === 0 ? s1.x + gridCorr.correctionRaw.x * gridW : s1.x;
      const s1y = gridCorr && gridCorr.trailerIndex === 0 ? s1.y + gridCorr.correctionRaw.y * gridW : s1.y;
      const s2x = gridCorr && gridCorr.trailerIndex === 1 ? s2.x + gridCorr.correctionRaw.x * gridW : s2.x;
      const s2y = gridCorr && gridCorr.trailerIndex === 1 ? s2.y + gridCorr.correctionRaw.y * gridW : s2.y;
      const w1 = this._toWorld(s1x, s1y);
      const w2 = this._toWorld(s2x, s2y);
      const spatialDist = Math.hypot(w1.x - w2.x, w1.z - w2.z);
      if (spatialDist > 2.5) {
        const avgLap = Math.max(40, ((d1.lapTime || 90) + (d2.lapTime || 90)) / 2);
        const worldSpeed = (this._trackLengthWorld || 3500) / avgLap;
        gapVal = spatialDist / Math.max(1, worldSpeed);
      }
    }

    const leaderDrv = gridCorr ? (gridCorr.leaderIndex === 1 ? d2 : d1) : (rc.leaderIndex === 1 ? d2 : d1);
    const gapText = formatSimGapLabel({
      gapVal,
      isLapped: Boolean(rc.isLapped && this.syncMode === 'race' && this.replayMode === 'lap'),
      lapsDown: rc.lapsDown || 0,
      leaderCode: leaderDrv?.code || '',
      lap: this._session?.lap || this.selectedLap,
    });
    odometerUpdate(this.gapReadout, gapText, { animate: false });
    if (this.thLapEl && this._session) {
      const lapNum = this.replayMode === 'lap' ? this._session.lap : (d1.lapNumber || '—');
      const { displayTotal, labelKind } = this._getDisplayTotalLaps();
      const tot = displayTotal || Math.max(this.totalLaps || 0, this._session.totalLaps || 0) || '—';
      const prefix = (labelKind === 'comparison' || labelKind === 'comparison_fallback') ? 'CMP LAP' : 'LAP';
      this.thLapEl.textContent = `${prefix} ${lapNum}/${tot}`;
    }
    this._updateTheatreNote();
    if (this.thDriversEl) this.thDriversEl.textContent = `${d1.code} vs ${d2.code}`;
    if (this.thGapEl) this.thGapEl.textContent = gapText;
    const atFinish = clampedElapsed >= maxTime && (!this.continuous || this.selectedLap >= this.totalLaps);
    const playLabel = this.playing ? 'Pause' : (atFinish ? 'Replay' : 'Play');
    if (this.playBtn) this.playBtn.textContent = playLabel;
    if (this.thPlayBtn) this.thPlayBtn.textContent = playLabel;
    if (this.thSpeedBtn) this.thSpeedBtn.textContent = `${this.speed}x`;
    if (this.thSyncBtn) this.thSyncBtn.textContent = this.syncMode === 'race' ? 'Race Clock' : 'Ghost Start';
    this._syncContinuousButtons();

    const { isContinuous, globalElapsed, totalDuration } = this._getTimelineWindow();
    const scrubVal = String(Math.round((globalElapsed / Math.max(1e-3, totalDuration)) * 1000));
    const timeLabel = `${formatClock(globalElapsed)} / ${formatClock(totalDuration)}`;
    const valueText = isContinuous && this._session
      ? `${formatClock(globalElapsed)} of ${formatClock(totalDuration)}, Lap ${this._session.lap} of ${this.totalLaps}`
      : `${formatClock(globalElapsed)} of ${formatClock(totalDuration)}`;

    for (const el of [this.scrubberEl, this.thScrubberEl]) {
      if (!el) continue;
      if (!this._isScrubbing) el.value = scrubVal;
      el.setAttribute('aria-valuenow', scrubVal);
      el.setAttribute('aria-valuetext', valueText);
    }
    if (this.scrubberTimeEl) this.scrubberTimeEl.textContent = timeLabel;
    if (this.thScrubberTimeEl) this.thScrubberTimeEl.textContent = timeLabel;
    this._updateLowerThirdBanner();

    [
      [d1, s1, this.carEls[0]],
      [d2, s2, this.carEls[1]],
    ].forEach(([drv, samp, els]) => {
      if (!els) return;
      const pct = samp?.progress ?? 0;
      const secNum = pct < 0.3333 ? 1 : pct < 0.6667 ? 2 : 3;
      if (els.sector) els.sector.textContent = samp ? `Sector ${secNum}` : (this._isNonRaceSession() ? 'No Telemetry' : 'DNF / No Data');
      if (els.speed) els.speed.textContent = samp?.speed !== null && samp?.speed !== undefined ? String(Math.round(samp.speed)) : '—';
      if (els.gear) els.gear.textContent = samp?.gear !== null && samp?.gear !== undefined ? String(Math.max(0, Math.min(8, Math.round(samp.gear)))) : '—';
      if (els.rpm) els.rpm.closest('.sim-metric-row, .sim-stat-row, div')?.classList.add('hidden');
      if (els.throttleVal || els.throttleBar) {
        const tv = samp?.throttle;
        if (tv !== null && tv !== undefined) {
          const clamped = (this.elapsedSec === 0 && (samp?.speed ?? 0) < 0.5)
            ? 0
            : Math.max(0, Math.min(100, Math.round(tv)));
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
    const placedTags = [];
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
          let tx = Math.max(32, Math.min(width - 32, sx + 22));
          let ty = Math.max(18, Math.min(height - 10, sy + yNudge));
          for (const prev of placedTags) {
            if (Math.abs(tx - prev.x) < 52 && Math.abs(ty - prev.y) < 18) {
              ty = ty >= prev.y ? Math.min(height - 10, prev.y + 18) : Math.max(18, prev.y - 18);
            }
          }
          placedTags.push({ x: tx, y: ty });
          tagEl.style.fontSize = '9.5px';
          tagEl.style.padding = '1px 5px';
          tagEl.style.left = `${tx}px`;
          tagEl.style.top = `${ty}px`;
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
          const gapLbl = Number.isFinite(gapSec) ? ` · +${gapSec.toFixed(1)}s` : '';
          offEl.textContent = `${arrow}${drivers[i].code}${gapLbl}`;
          const tagColor = this._driverVisuals?.[i]?.trailColor || drivers[i].color;
          offEl.style.setProperty('--tag-color', tagColor);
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
    const gridCorr = this._getStandingGridCorrection(d1, d2);
    const gridW = gridCorr ? gridCorrectionBlendWeight(clampedElapsed, gridCorr.blendWindowSec) : 0;
    const rawPoses = [
      { drv: d1, samp: s1, t: t1, idx: 0 },
      { drv: d2, samp: s2, t: t2, idx: 1 },
    ].map(({ drv, samp, t, idx }) => {
      if (!samp) return null;
      const sx = gridCorr && gridCorr.trailerIndex === idx ? samp.x + gridCorr.correctionRaw.x * gridW : samp.x;
      const sy = gridCorr && gridCorr.trailerIndex === idx ? samp.y + gridCorr.correctionRaw.y * gridW : samp.y;
      const w = this._toWorld(sx, sy);
      const tUnit = computeSampleHeadingTangent(drv.samples, t, drv.maxT);
      const tan = new THREE.Vector3(tUnit.x, 0, tUnit.z).normalize();
      return { pos: new THREE.Vector3(w.x, 0.05, w.z), tan };
    });

    // Smooth lateral separation when cars are within proximity (no longitudinal snap at t=0)
    const offsets = [new THREE.Vector3(), new THREE.Vector3()];
    if (rawPoses[0] && rawPoses[1]) {
      const tAvg = rawPoses[0].tan;
      const nx = -tAvg.z;
      const nz = tAvg.x;
      if (this.syncMode === 'ghost' && this.elapsedSec < 1.5) {
        // Ghost Start: launch visibly side-by-side at the line, blend smoothly to true positions
        const blend = Math.max(0, Math.min(1, this.elapsedSec / 1.5));
        const mid = rawPoses[0].pos.clone().add(rawPoses[1].pos).multiplyScalar(0.5);
        const side0 = mid.clone().addScaledVector(new THREE.Vector3(nx, 0, nz), -2.15);
        const side1 = mid.clone().addScaledVector(new THREE.Vector3(nx, 0, nz), 2.15);
        rawPoses[0].pos.lerpVectors(side0, rawPoses[0].pos, blend);
        rawPoses[1].pos.lerpVectors(side1, rawPoses[1].pos, blend);
      } else {
        const dist = rawPoses[0].pos.distanceTo(rawPoses[1].pos);
        if (dist < 15.0) {
          const u = dist <= 9.0 ? 1.0 : Math.max(0, Math.min(1, (15.0 - dist) / 6.0));
          const sep = u * u * (3 - 2 * u);
          offsets[0].set(-nx * 2.15 * sep, 0, -nz * 2.15 * sep);
          offsets[1].set(nx * 2.15 * sep, 0, nz * 2.15 * sep);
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
    let bothFitActive = false;
    let activeBackDir = null;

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
      const dirRate = 2.2 + (this.speed - 1) * 0.6;
      if (this._camSnapNext || dt <= 0) this._camDirSmooth.copy(targetTan);
      else this._camDirSmooth.lerp(targetTan, 1 - Math.exp(-dirRate * dt)).normalize();

      const backDir = new THREE.Vector3(-this._camDirSmooth.x * 0.52, 0.92, -this._camDirSmooth.z * 0.52).normalize();
      activeBackDir = backDir;
      const worldUp = new THREE.Vector3(0, 1, 0);
      const camRight = new THREE.Vector3().crossVectors(worldUp, backDir).normalize();
      const camUp = new THREE.Vector3().crossVectors(backDir, camRight).normalize();

      const halfVec = poses[1].pos.clone().sub(poses[0].pos).multiplyScalar(0.5);
      const carMargin = 22;
      const dx = Math.abs(halfVec.dot(camRight)) + carMargin;
      const dy = Math.abs(halfVec.dot(camUp)) + carMargin;
      const dz = Math.abs(halfVec.dot(backDir));
      const tanV = Math.tan(THREE.MathUtils.degToRad(CAM_FOV) * 0.5);
      const tanH = tanV * Math.max(0.5, this.camera.aspect);
      const fitMargin = 0.72;
      const requiredDist = Math.max(54, dy / (tanV * fitMargin) + dz, dx / (tanH * fitMargin) + dz);

      if (sep <= MAX_BOTH_FRAME_SPAN && requiredDist <= 1800) {
        bothFitActive = true;
        desiredLook = poses[0].pos.clone().add(poses[1].pos).multiplyScalar(0.5);
        // Subtle velocity anticipation at high playback speeds
        if (this.playing && dt > 0 && this.speed > 1) {
          desiredLook.addScaledVector(targetTan, Math.min(7, this.speed * 0.35));
        }
        if (this._camSnapNext || dt <= 0) {
          this._camDistSmooth = requiredDist;
        } else {
          const distRate = 5 + (this.speed - 1) * 1.2;
          this._camDistSmooth += (requiredDist - this._camDistSmooth) * (1 - Math.exp(-distRate * dt));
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
      const dirRate = 3.0 + (this.speed - 1) * 0.7;
      if (this._camSnapNext || dt <= 0) this._camDirSmooth.copy(focus.tan);
      else this._camDirSmooth.lerp(focus.tan, 1 - Math.exp(-dirRate * dt)).normalize();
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
      const trackRate = 7 + (this.speed - 1) * 1.8;
      const alpha = 1 - Math.exp(-trackRate * dt);
      this.camera.position.lerp(desiredPos, alpha);
      this._camLookTarget.lerp(desiredLook, alpha);
    }
    this.camera.lookAt(this._camLookTarget);

    // Camera-local fit clamp guarantee for Follow Both at 1x/4x/8x/16x in dashboard + theatre
    if (bothFitActive && activeBackDir && poses[0] && poses[1]) {
      this.camera.updateMatrixWorld();
      const v0 = poses[0].pos.clone().project(this.camera);
      const v1 = poses[1].pos.clone().project(this.camera);
      const maxNDC = Math.max(Math.abs(v0.x), Math.abs(v0.y), Math.abs(v1.x), Math.abs(v1.y));
      if (maxNDC > 0.72 || v0.z > 1 || v1.z > 1) {
        this._camLookTarget.copy(desiredLook);
        const curDist = this.camera.position.distanceTo(this._camLookTarget);
        const clampedDist = Math.min(1800, Math.max(camDist, curDist * (maxNDC / 0.68)));
        this._camDistSmooth = clampedDist;
        camDist = clampedDist;
        this.camera.position.copy(this._camLookTarget).addScaledVector(activeBackDir, clampedDist);
        this.camera.lookAt(this._camLookTarget);
      }
    }

    // Readable car scale proportional to camera distance (<= ~38% of asphalt width at close-up)
    const rawScale = this.cameraMode === 'overview'
      ? Math.max(2.8, camDist * 0.007)
      : Math.max(1.35, Math.min(3.8, 1.35 + (camDist - 40) * 0.008));
    const carScale = this.isTheatre ? Math.min(rawScale, 2.2) : rawScale;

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
