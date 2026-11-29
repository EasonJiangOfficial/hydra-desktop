// Generated from Hydra Web 3899f8c1423fe23c16dc9f601de0372ba266534f by scripts/sync-orb-renderer.mjs. Do not edit.
var HydraOrb = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // desktop-orb-entry.ts
  var desktop_orb_entry_exports = {};
  __export(desktop_orb_entry_exports, {
    ORB_R: () => ORB_R,
    createOrb: () => createOrb,
    frameDelay: () => frameDelay
  });

  // src/components/agent/orb-math.ts
  var SCATTER = 0.25;
  var ORB_R = 0.38;
  var ORB_CAMERA = 4.5;
  var DOT_MIN_PX = 0.55;
  var MAX_R = 1.28;
  var ASLEEP_MS = 100;
  var WAKE_FADE_MS = 300;
  var PRESS_MS = 900;
  var ATTACK_S = 0.05;
  var RELEASE_S = 0.25;
  var RISE90 = 3.8897;
  var ATTACK_W = RISE90 / ATTACK_S;
  var RELEASE_W = RISE90 / RELEASE_S;
  function springTo(x, v, i, target, dt, up = ATTACK_W, down = RELEASE_W) {
    const w = target >= x[i] ? up : down;
    const e0 = x[i] - target;
    const c = v[i] + w * e0;
    const k = Math.exp(-w * dt);
    const nx = target + (e0 + c * dt) * k;
    v[i] = (v[i] - w * c * dt) * k;
    x[i] = nx;
    if (x[i] < 0) {
      x[i] = 0;
      v[i] = 0;
    }
  }
  var PENDING_LOOP_S = 2.4;
  var PENDING_DELAY_S = 0.6;
  function pendingPulse(s) {
    if (!(s > PENDING_DELAY_S)) return 0;
    const k = s - PENDING_DELAY_S;
    const env = Math.min(1, k / PENDING_DELAY_S);
    return env * (0.5 - 0.5 * Math.cos(2 * Math.PI * k / PENDING_LOOP_S));
  }

  // src/components/agent/orb-body.ts
  var STEP_S = 1 / 120;
  var MAX_DT_S = 0.1;
  var MAX_STEPS = 12;
  var YAW_TAU_S = 0.6;
  var MAX_YAW = 0.3;
  var TILT = 0.38;
  var CT = Math.cos(TILT);
  var ST = Math.sin(TILT);
  var MAX_OFFSET = 0.1;
  var MAX_VIEW_R = MAX_R * (1 - 2 ** -24);
  function createBody(n, shell) {
    return {
      n,
      shell,
      p: new Float32Array(3 * n),
      v: new Float32Array(3 * n),
      home: new Float32Array(3 * n),
      w: new Float32Array(n),
      z: new Float32Array(n),
      e: new Float32Array(n),
      eTau: new Float32Array(n),
      g: new Float32Array(n),
      gTo: new Float32Array(n),
      gTau: new Float32Array(n),
      off: new Float32Array(n),
      lean: new Float32Array(3 * n),
      shakeX: 0,
      shakeY: 0,
      scale: 1,
      tiltYaw: 0,
      tiltPitch: 0,
      view: new Float32Array(3 * n),
      turn: 0,
      yaw: 0,
      simT: 0,
      acc: 0
    };
  }
  function stepBody(B, dt, yawTarget) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, MAX_DT_S);
    B.simT += dt;
    B.acc += dt;
    const steps = Math.min(MAX_STEPS, Math.floor((B.acc + Number.EPSILON) / STEP_S));
    B.acc = Math.max(0, B.acc - steps * STEP_S);
    const { n, p, v, home, w, z, e, eTau, g, gTo, gTau } = B;
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < n; i++) {
        const stiffness = w[i] * w[i];
        const damping = 2 * z[i] * w[i];
        const start = 3 * i;
        for (let j = start; j < start + 3; j++) {
          v[j] += (stiffness * (home[j] - p[j]) - damping * v[j]) * STEP_S;
          p[j] += v[j] * STEP_S;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (e[i] > 0) e[i] *= eTau[i] > 0 ? Math.exp(-dt / eTau[i]) : 0;
      if (g[i] !== gTo[i]) g[i] += (gTo[i] - g[i]) * (gTau[i] > 0 ? -Math.expm1(-dt / gTau[i]) : 1);
    }
    const target = Math.max(-MAX_YAW, Math.min(MAX_YAW, yawTarget));
    const change = (target - B.yaw) * -Math.expm1(-dt / YAW_TAU_S);
    B.turn += target * dt - change * YAW_TAU_S;
    B.yaw += change;
  }
  function impulse(B, i, vx, vy, vz) {
    const j = 3 * i;
    B.v[j] += vx;
    B.v[j + 1] += vy;
    B.v[j + 2] += vz;
  }
  function raiseE(B, i, v, tau) {
    B.e[i] = Math.max(B.e[i], Math.min(1, v));
    B.eTau[i] = tau;
  }
  function setGray(B, i, to, tau) {
    B.gTo[i] = Math.max(0, Math.min(1, to));
    B.gTau[i] = tau;
  }
  function beginOffsets(B) {
    B.off.fill(0);
    B.lean.fill(0);
    B.shakeX = 0;
    B.shakeY = 0;
    B.scale = 1;
  }
  function rotateToView(x, y, z, ct, st, cy, sy, cp, sp, out, j) {
    const x1 = x * ct + z * st;
    const z1 = z * ct - x * st;
    const y2 = y * CT - z1 * ST;
    const z2 = y * ST + z1 * CT;
    const z3 = z2 * cy - x1 * sy;
    out[j] = x1 * cy + z2 * sy;
    out[j + 1] = y2 * cp - z3 * sp;
    out[j + 2] = y2 * sp + z3 * cp;
  }
  function toView(B, x, y, z, out) {
    rotateToView(
      x,
      y,
      z,
      Math.cos(B.turn),
      Math.sin(B.turn),
      Math.cos(B.tiltYaw),
      Math.sin(B.tiltYaw),
      Math.cos(B.tiltPitch),
      Math.sin(B.tiltPitch),
      out,
      0
    );
  }
  function toBody(B, vx, vy, vz, out) {
    const cp = Math.cos(B.tiltPitch), sp = Math.sin(B.tiltPitch);
    const cy = Math.cos(B.tiltYaw), sy = Math.sin(B.tiltYaw);
    const ct = Math.cos(B.turn), st = Math.sin(B.turn);
    const y3 = vy * cp + vz * sp;
    const z3 = vz * cp - vy * sp;
    const x2 = vx * cy - z3 * sy;
    const z2 = vx * sy + z3 * cy;
    const z1 = z2 * CT - y3 * ST;
    out[0] = x2 * ct - z1 * st;
    out[1] = y3 * CT + z2 * ST;
    out[2] = x2 * st + z1 * ct;
  }
  function projectBody(B, maxScreenTravel = Infinity) {
    const { n, p, view, off, lean, shakeX, shakeY, scale } = B;
    const ct = Math.cos(B.turn), st = Math.sin(B.turn);
    const cy = Math.cos(B.tiltYaw), sy = Math.sin(B.tiltYaw);
    const cp = Math.cos(B.tiltPitch), sp = Math.sin(B.tiltPitch);
    for (let i = 0; i < n; i++) {
      const j = 3 * i;
      const lastX = view[j], lastY = view[j + 1], lastZ = view[j + 2];
      rotateToView(p[j], p[j + 1], p[j + 2], ct, st, cy, sy, cp, sp, view, j);
      const x = view[j], y = view[j + 1], z = view[j + 2];
      const radius = off[i] === 0 ? 0 : Math.sqrt(x * x + y * y + z * z);
      const radial = radius > 0 ? off[i] / radius : 0;
      const dx = x * radial + lean[j];
      const dy = y * radial + lean[j + 1];
      const dz = z * radial + lean[j + 2];
      const offsetSq = dx * dx + dy * dy + dz * dz;
      const offsetScale = offsetSq > MAX_OFFSET * MAX_OFFSET ? MAX_OFFSET / Math.sqrt(offsetSq) : 1;
      const px = (x + dx * offsetScale + shakeX) * scale;
      const py = (y + dy * offsetScale + shakeY) * scale;
      const pz = (z + dz * offsetScale) * scale;
      const rSq = px * px + py * py + pz * pz;
      const clip = rSq > MAX_VIEW_R * MAX_VIEW_R ? MAX_VIEW_R / Math.sqrt(rSq) : 1;
      let nextX = px * clip, nextY = py * clip, nextZ = pz * clip;
      if (maxScreenTravel < Infinity) {
        const prevK = ORB_CAMERA / (ORB_CAMERA - lastZ), nextK = ORB_CAMERA / (ORB_CAMERA - nextZ);
        const prevX = lastX * prevK, prevY = lastY * prevK;
        const dx2 = nextX * nextK - prevX, dy2 = nextY * nextK - prevY;
        const travel2 = dx2 * dx2 + dy2 * dy2;
        if (travel2 > maxScreenTravel * maxScreenTravel) {
          const k = maxScreenTravel / Math.sqrt(travel2);
          nextZ = lastZ + k * (nextZ - lastZ);
          const invK = 1 - nextZ / ORB_CAMERA;
          nextX = (prevX + k * dx2) * invK;
          nextY = (prevY + k * dy2) * invK;
        }
      }
      view[j] = nextX;
      view[j + 1] = nextY;
      view[j + 2] = nextZ;
    }
  }
  function motion(B) {
    let maxSq = 0;
    for (let j = 0; j < B.p.length; j += 3) {
      const x = B.home[j] - B.p[j];
      const y = B.home[j + 1] - B.p[j + 1];
      const z = B.home[j + 2] - B.p[j + 2];
      maxSq = Math.max(maxSq, x * x + y * y + z * z);
    }
    return Math.sqrt(maxSq);
  }
  function settleAll(B) {
    B.p.set(B.home);
    B.v.fill(0);
  }

  // src/components/agent/orb-shapes.ts
  var TIERS = [
    { tier: "XS", minR: 0, shell: 20, core: 4, n: 24, clusters: 2, rings: 2, bands: 3, signals: 6, linkInk: 0.62, streak: 0.3, geo: 0 },
    { tier: "S", minR: 28, shell: 42, core: 6, n: 48, clusters: 3, rings: 3, bands: 5, signals: 12, linkInk: 0.5, streak: 0.2, geo: 2 },
    { tier: "M", minR: 45, shell: 92, core: 12, n: 104, clusters: 4, rings: 4, bands: 7, signals: 24, linkInk: 0.42, streak: 0.16, geo: 3 },
    { tier: "L", minR: 75, shell: 162, core: 24, n: 186, clusters: 5, rings: 5, bands: 9, signals: 36, linkInk: 0.38, streak: 0.14, geo: 4 }
  ];
  function tierOf(R) {
    let t = TIERS[0];
    for (const s of TIERS) if (R >= s.minR) t = s;
    return t;
  }
  var rateScale = (s) => s.n / 104;
  var clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  var nodeD = (R) => clamp(0.9 + 0.052 * R, 2.4, 7);
  var lineW = (R) => clamp(0.35 + 9e-3 * R, 0.5, 1.6);
  var CORE_SIZE = 1.4;
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let t = a;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var GOLDEN = Math.PI * (3 - Math.sqrt(5));
  function fibSphere(n, out) {
    for (let i = 0; i < n; i++) {
      const y = 1 - 2 * (i + 0.5) / n;
      const r = Math.sqrt(1 - y * y);
      out[3 * i] = r * Math.cos(i * GOLDEN);
      out[3 * i + 1] = y;
      out[3 * i + 2] = r * Math.sin(i * GOLDEN);
    }
  }
  function fibBall(n, rMin, rMax, out) {
    const a = rMin ** 3;
    const b = rMax ** 3;
    for (let i = 0; i < n; i++) {
      const y = 1 - 2 * (i + 0.5) / n;
      const r = Math.sqrt(1 - y * y);
      const k = Math.cbrt(a + (b - a) * ((i + 0.5) / n));
      out[3 * i] = k * r * Math.cos(i * GOLDEN);
      out[3 * i + 1] = k * y;
      out[3 * i + 2] = k * r * Math.sin(i * GOLDEN);
    }
  }
  function polyhedron(geo) {
    const vert = [];
    const edges = [];
    const push = (x, y, z) => {
      const l = Math.hypot(x, y, z);
      vert.push(x / l, y / l, z / l);
    };
    if (geo === 0) {
      const p = (1 + Math.sqrt(5)) / 2;
      const q = 1 / p;
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) push(x, y, z);
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        push(0, a * q, b * p);
        push(a * q, b * p, 0);
        push(b * p, 0, a * q);
      }
      const n = vert.length / 3;
      const e = 2 / p / Math.hypot(1, 1, 1);
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++)
          if (Math.abs(Math.hypot(vert[3 * i] - vert[3 * j], vert[3 * i + 1] - vert[3 * j + 1], vert[3 * i + 2] - vert[3 * j + 2]) - e) < 1e-6) edges.push(i, j);
      return { vert, edges };
    }
    const t = (1 + Math.sqrt(5)) / 2;
    const base = [];
    for (const a of [-1, 1]) for (const b of [-t, t]) base.push([0, a, b], [a, b, 0], [b, 0, a]);
    const ico = base.map(([x, y, z]) => {
      const l = Math.hypot(x, y, z);
      return [x / l, y / l, z / l];
    });
    let le = Infinity;
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) le = Math.min(le, Math.hypot(ico[i][0] - ico[j][0], ico[i][1] - ico[j][1], ico[i][2] - ico[j][2]));
    const faces = [];
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
      const d = (u, w) => Math.hypot(ico[u][0] - ico[w][0], ico[u][1] - ico[w][1], ico[u][2] - ico[w][2]);
      if (d(i, j) < le + 1e-6 && d(j, k) < le + 1e-6 && d(i, k) < le + 1e-6) faces.push([i, j, k]);
    }
    const ids = /* @__PURE__ */ new Map();
    const seen = /* @__PURE__ */ new Set();
    const v = geo;
    for (const [fa, fb, fc] of faces) {
      const at = (i, j) => {
        const w = [v - i - j, i, j];
        const p = [0, 1, 2].map((c) => (ico[fa][c] * w[0] + ico[fb][c] * w[1] + ico[fc][c] * w[2]) / v);
        const l = Math.hypot(p[0], p[1], p[2]);
        const key = p.map((c) => Math.round(c / l * 1e5)).join(",");
        let id = ids.get(key);
        if (id === void 0) {
          id = ids.size;
          ids.set(key, id);
          vert.push(p[0] / l, p[1] / l, p[2] / l);
        }
        return id;
      };
      const link = (a, b) => {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const k = lo * 65536 + hi;
        if (!seen.has(k)) {
          seen.add(k);
          edges.push(lo, hi);
        }
      };
      for (let i = 0; i <= v; i++) for (let j = 0; i + j <= v; j++) {
        const a = at(i, j);
        if (i + j < v) {
          link(a, at(i + 1, j));
          link(a, at(i, j + 1));
          link(at(i + 1, j), at(i, j + 1));
        }
      }
    }
    return { vert, edges };
  }
  function geometry(spec, seed = 7) {
    const { vert: pv, edges: pe } = polyhedron(spec.geo);
    const shell = spec.shell;
    const vert = Float32Array.from(pv);
    const edges = Uint16Array.from(pe);
    let spacing = 0;
    for (let i = 0; i < shell; i++) {
      let m = Infinity;
      for (let j = 0; j < shell; j++) if (j !== i) m = Math.min(m, Math.hypot(vert[3 * i] - vert[3 * j], vert[3 * i + 1] - vert[3 * j + 1], vert[3 * i + 2] - vert[3 * j + 2]));
      spacing += m;
    }
    spacing /= shell;
    const base = new Float32Array(3 * spec.n);
    const rnd = rng(seed);
    for (let i = 0; i < shell; i++) {
      const x = vert[3 * i], y = vert[3 * i + 1], z = vert[3 * i + 2];
      const ax = Math.abs(x) < 0.9 ? 1 : 0, ay = ax ? 0 : 1;
      let t1x = ay * z, t1y = -ax * z, t1z = ax * y - ay * x;
      const tl = Math.hypot(t1x, t1y, t1z);
      t1x /= tl;
      t1y /= tl;
      t1z /= tl;
      const t2x = y * t1z - z * t1y, t2y = z * t1x - x * t1z, t2z = x * t1y - y * t1x;
      const m = SCATTER * spacing * Math.sqrt(rnd());
      const a = rnd() * Math.PI * 2;
      const c = Math.cos(a) * m, s = Math.sin(a) * m;
      const px = x + c * t1x + s * t2x, py = y + c * t1y + s * t2y, pz = z + c * t1z + s * t2z;
      const l = Math.hypot(px, py, pz);
      base[3 * i] = px / l;
      base[3 * i + 1] = py / l;
      base[3 * i + 2] = pz / l;
    }
    const core = new Float32Array(3 * spec.core);
    fibBall(spec.core, 0.08, 0.3, core);
    base.set(core, 3 * shell);
    return { spec, n: spec.n, shell, vert, base, edges, spacing };
  }

  // src/components/agent/orb-forms.ts
  var FORM_LIST = ["sleep", "idle", "listen", "think", "work", "speak"];
  var FORMS = {
    sleep: {
      scale: 0.88,
      yaw: 0.03,
      drift: 4e-3,
      w: 3.2,
      z: 1,
      stagger: { kind: "none" },
      links: { kind: "nearest", k: 2, reach: 1.5 },
      linkRate: 2,
      fadeIn: 0.3,
      fadeOut: 0.4,
      signals: { kind: "none" },
      glint: 0,
      ink: 0.42,
      breath: { fraction: 6e-3, periodS: 9 }
    },
    idle: {
      scale: 1,
      yaw: 0.1,
      drift: 0.035,
      w: 6,
      z: 0.85,
      stagger: { kind: "core-depth", spreadS: 0.24 },
      links: { kind: "nearest", k: 3, reach: 1.7, spokes: 4, spokeRewireS: [3, 5] },
      linkRate: 6,
      fadeIn: 0.15,
      fadeOut: 0.22,
      signals: { kind: "cascade", rate: 0.8, p: 0.35, m: 1, hops: 3, speed: 1 },
      glint: 0.5,
      ink: 1
    },
    listen: {
      scale: 1,
      ampScale: 0.04,
      yaw: 0.06,
      drift: 0.015,
      w: 10,
      z: 0.9,
      stagger: { kind: "none" },
      links: { kind: "rings", neighbors: 2, radial: 1 },
      linkRate: 20,
      fadeIn: 0.08,
      fadeOut: 0.15,
      signals: { kind: "onset", rate: 1, direction: "inward" },
      glint: 0.7,
      ink: 1
    },
    think: {
      scale: 0.86,
      clusterCenter: 0.52,
      clusterRadius: 0.3,
      yaw: 0.24,
      drift: 0.03,
      w: 5,
      z: 0.8,
      stagger: { kind: "cluster", stepS: 0.09 },
      links: { kind: "clusters", k: 3, extraBridges: 1, bridgeLifeS: [1.2, 2.6], bridgeRewireS: 0.4, coreHubs: true },
      linkRate: 24,
      fadeIn: 0.1,
      fadeOut: 0.18,
      signals: { kind: "cascade", rate: 9, p: 0.75, m: 2, hops: 6, speed: 1.5, bridgeChance: 0.4 },
      glint: 1,
      ink: 1
    },
    work: {
      scale: 0.94,
      yaw: 0.3,
      axisTilt: 0.5,
      drift: 4e-3,
      unbuiltDrift: 0.03,
      w: 9,
      z: 0.9,
      stagger: { kind: "band-azimuth", stepS: 0.035 },
      links: { kind: "scaffold", previousBand: true, unbuilt: { k: 2, faint: true }, routes: 2 },
      linkRate: 25,
      fadeIn: 0.06,
      fadeOut: 0.12,
      signals: { kind: "trains", intervalS: 0.14, returnOnStepEnd: true },
      glint: 0.8,
      ink: 1
    },
    speak: {
      scale: 1.02,
      yaw: 0.12,
      drift: 0.012,
      w: 8,
      z: 0.75,
      stagger: { kind: "front-back", spreadS: 0.15 },
      links: { kind: "nearest", k: 3, spokesPerCore: 3 },
      linkRate: 12,
      fadeIn: 0.08,
      fadeOut: 0.15,
      signals: { kind: "cascade", rate: 2, onset: true, direction: "outward", p: 0.55, m: 2, hops: 4, speed: 1.25 },
      glint: 0.9,
      ink: 1
    }
  };
  function formOf(status, phase, latch) {
    if (status === "asleep") {
      latch.work = false;
      return "sleep";
    }
    if (phase === "checking") {
      latch.work = true;
      return "work";
    }
    if (status === "listening") {
      latch.work = false;
      return "idle";
    }
    if (status === "speaking" && phase !== "thinking") return "speak";
    return latch.work ? "work" : "think";
  }
  var TAU = 2 * Math.PI;
  var DRIFT_HZ = [0.31, 0.47, 0.73];
  function driftPhases(n, seed) {
    const rnd = rng(seed);
    const out = new Float32Array(3 * n);
    for (let i = 0; i < out.length; i++) out[i] = TAU * rnd();
    return out;
  }
  function drift(i, t, phases, amp, dir, out) {
    const j = 3 * i;
    const x = Math.sin(TAU * DRIFT_HZ[0] * t + phases[j]);
    const y = Math.sin(TAU * DRIFT_HZ[1] * t + phases[j + 1]);
    const z = Math.sin(TAU * DRIFT_HZ[2] * t + phases[j + 2]);
    const dx = dir[0], dy = dir[1], dz = dir[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const along = d2 > 0 ? (x * dx + y * dy + z * dz) / d2 : 0;
    const gain = amp / Math.sqrt(3);
    out[0] = gain * (x - along * dx);
    out[1] = gain * (y - along * dy);
    out[2] = gain * (z - along * dz);
  }
  function shellHome(geo, i, form, t, out, phases) {
    const spec = FORMS[form];
    const breath = spec.breath;
    const radius = spec.scale * (breath ? 1 + breath.fraction * Math.sin(TAU * t / breath.periodS) : 1);
    const j = 3 * i;
    const x = geo.base[j] * radius, y = geo.base[j + 1] * radius, z = geo.base[j + 2] * radius;
    out[0] = x;
    out[1] = y;
    out[2] = z;
    if (!phases) return;
    drift(i, t, phases, spec.drift, out, out);
    out[0] += x;
    out[1] += y;
    out[2] += z;
    if (i < geo.shell) {
      const gain = radius / Math.hypot(out[0], out[1], out[2]);
      out[0] *= gain;
      out[1] *= gain;
      out[2] *= gain;
    }
  }
  var LISTEN_CAP = 75 * Math.PI / 180;
  var LISTEN_FULL = Math.PI / 3;
  var ringAngle = (k, K) => LISTEN_CAP * (k + 0.5) / K;
  var viewAngle = (vz) => Math.acos(Math.max(-1, Math.min(1, vz)));
  var nearestRing = (theta, K) => theta < LISTEN_CAP ? Math.min(K - 1, Math.floor(theta * K / LISTEN_CAP)) : -1;
  function ringIndex(vz, K) {
    return nearestRing(viewAngle(vz), K);
  }
  function listenDir(vx, vy, vz, K, presence, iris, out) {
    const theta = viewAngle(vz);
    const k = nearestRing(theta, K);
    if (k < 0 || presence <= 0) {
      out[0] = vx;
      out[1] = vy;
      out[2] = vz;
      return;
    }
    const fade = Math.min(1, (LISTEN_CAP - theta) / (LISTEN_CAP - LISTEN_FULL));
    const blend = presence * fade * fade * (3 - 2 * fade);
    const ring = ringAngle(k, K);
    const phi = Math.atan2(vy, vx) + iris[k];
    const r = Math.sin(ring);
    const x = r * Math.cos(phi), y = r * Math.sin(phi), z = Math.cos(ring);
    const angle = viewAngle(vx * x + vy * y + vz * z);
    const sinAngle = Math.sin(angle);
    const from = angle > 1e-6 ? Math.sin((1 - blend) * angle) / sinAngle : 1 - blend;
    const to = angle > 1e-6 ? Math.sin(blend * angle) / sinAngle : blend;
    out[0] = from * vx + to * x;
    out[1] = from * vy + to * y;
    out[2] = from * vz + to * z;
  }
  var mode = (theta, phi, sinTheta, l) => 0.6 * Math.cos(l * theta) + 0.4 * sinTheta ** l * Math.cos(l * phi);
  function modeShape(theta, phi, tone) {
    const l = 2 + 3 * tone;
    const lo = Math.floor(l);
    const fraction = l - lo;
    const sinTheta = Math.sin(theta);
    const a = mode(theta, phi, sinTheta, lo);
    return fraction === 0 ? a : a + fraction * (mode(theta, phi, sinTheta, lo + 1) - a);
  }

  // src/components/agent/orb-links.ts
  var LINK = { structure: 0, spoke: 1, bridge: 2, scaffold: 3, ring: 4, radial: 5 };
  var KIND_FACTOR = [1, 0.8, 1, 1.1, 1, 0.9];
  var THIN_AT = 1.25;
  var BREAK_AT = 1.4;
  var FREE_BELOW = 4e-3;
  var REACH_BREAK = 1.4;
  var K_MAX = 14;
  function createLinks(n) {
    const cap = 4 * n;
    return {
      n,
      cap,
      count: 0,
      a: new Uint16Array(cap),
      b: new Uint16Array(cap),
      s: new Float32Array(cap),
      target: new Uint8Array(cap),
      kind: new Uint8Array(cap),
      rest: new Float32Array(cap),
      ten: new Float32Array(cap),
      energy: new Float32Array(cap),
      eTau: new Float32Array(cap),
      tauOut: new Float32Array(cap),
      slot: new Int16Array(n * n).fill(-1),
      block: new Uint8Array(n),
      stamp: new Uint32Array(n * n),
      queued: new Uint8Array(n * n),
      fifo: new Uint32Array(cap),
      qHead: 0,
      qSize: 0,
      frame: 0,
      acc: 0,
      reach: 0,
      started: 0,
      bestD: new Float64Array(K_MAX + 2),
      bestJ: new Int16Array(K_MAX + 2),
      cursor: new Uint16Array(n)
    };
  }
  function resetLinks(L) {
    L.count = L.qHead = L.qSize = L.acc = 0;
    L.slot.fill(-1);
    L.queued.fill(0);
    clearBlock(L);
  }
  function beginFrame(L) {
    L.frame++;
    L.reach = 0;
  }
  function want(L, a, b, kind) {
    const n = L.n;
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) return;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = lo * n + hi;
    L.stamp[key] = L.frame;
    const slot = L.slot[key];
    if (slot >= 0) {
      L.kind[slot] = kind;
      return;
    }
    if (L.queued[key] !== 0) return;
    if (L.block[lo] !== 0 || L.block[hi] !== 0 || L.qSize >= L.cap) return;
    L.queued[key] = kind + 1;
    L.fifo[(L.qHead + L.qSize) % L.cap] = key;
    L.qSize++;
  }
  function wantNearest(L, pos, from, to, k, reach, kind, group) {
    const n = L.n;
    const kk = k < K_MAX ? k : K_MAX;
    if (kk < 1 || reach <= 0) return;
    if (reach > L.reach) L.reach = reach;
    const k2 = kk + 2;
    const reach2 = reach * reach;
    const brk = reach * REACH_BREAK;
    const brk2 = brk * brk;
    const bestD = L.bestD;
    const bestJ = L.bestJ;
    const end = to < n ? to : n;
    for (let i = from < 0 ? 0 : from; i < end; i++) {
      let cnt = 0;
      const ix = pos[3 * i];
      const iy = pos[3 * i + 1];
      const iz = pos[3 * i + 2];
      const gi = group ? group[i] : 0;
      for (let j = 0; j < n; j++) {
        if (j === i || group !== void 0 && group[j] !== gi) continue;
        const dx = ix - pos[3 * j];
        const dy = iy - pos[3 * j + 1];
        const dz = iz - pos[3 * j + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > brk2 || cnt === k2 && d2 >= bestD[k2 - 1]) continue;
        let p = cnt < k2 ? cnt++ : k2 - 1;
        while (p > 0 && d2 < bestD[p - 1]) {
          bestD[p] = bestD[p - 1];
          bestJ[p] = bestJ[p - 1];
          p--;
        }
        bestD[p] = d2;
        bestJ[p] = j;
      }
      for (let m = 0; m < cnt; m++) {
        const j = bestJ[m];
        if (m < kk && bestD[m] <= reach2) {
          want(L, i, j, kind);
          continue;
        }
        const key = (i < j ? i : j) * n + (i < j ? j : i);
        const sl = L.slot[key];
        if (sl >= 0 && L.kind[sl] === kind) L.stamp[key] = L.frame;
      }
    }
  }
  function moveLink(L, from, to) {
    L.a[to] = L.a[from];
    L.b[to] = L.b[from];
    L.s[to] = L.s[from];
    L.target[to] = L.target[from];
    L.kind[to] = L.kind[from];
    L.rest[to] = L.rest[from];
    L.ten[to] = L.ten[from];
    L.energy[to] = L.energy[from];
    L.eTau[to] = L.eTau[from];
    L.tauOut[to] = L.tauOut[from];
    L.slot[L.a[to] * L.n + L.b[to]] = to;
  }
  function stepLinks(L, pos, dt, rate, fadeIn, fadeOut) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    const n = L.n;
    const kIn = 1 - Math.exp(-dt / (fadeIn > 1e-4 ? fadeIn : 1e-4));
    const breakLen = L.reach * REACH_BREAK;
    for (let i = L.count - 1; i >= 0; i--) {
      const a = L.a[i];
      const b = L.b[i];
      const dx = pos[3 * a] - pos[3 * b];
      const dy = pos[3 * a + 1] - pos[3 * b + 1];
      const dz = pos[3 * a + 2] - pos[3 * b + 2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const rest = L.rest[i];
      const stretch = rest > 1e-6 ? len / rest : 1;
      let ten = (BREAK_AT - stretch) / (BREAK_AT - THIN_AT);
      ten = ten < 0 ? 0 : ten > 1 ? 1 : ten;
      L.ten[i] = ten;
      const wanted = L.stamp[a * n + b] === L.frame;
      const cut = stretch >= BREAK_AT || L.kind[i] === LINK.structure && breakLen > 0 && len > breakLen;
      const tgt = wanted && !cut && L.tauOut[i] === 0 ? 1 : 0;
      L.target[i] = tgt;
      const s = L.s[i];
      if (tgt === 1) {
        L.s[i] = s + (1 - s) * kIn;
      } else {
        const tau = L.tauOut[i] > 0 ? L.tauOut[i] : fadeOut;
        L.s[i] = s * Math.exp(-dt / (tau > 1e-4 ? tau : 1e-4));
      }
      const e = L.energy[i];
      if (e > 0) L.energy[i] = e * Math.exp(-dt / (L.eTau[i] > 1e-4 ? L.eTau[i] : 1e-4));
      if (tgt === 0 && L.s[i] < FREE_BELOW) {
        L.slot[a * n + b] = -1;
        const last = --L.count;
        if (i !== last) moveLink(L, last, i);
      }
    }
    L.acc = rate > 0 ? Math.min(L.acc + rate * dt, Math.max(rate, 1)) : 0;
    let starts = Math.floor(L.acc);
    let did = 0;
    while (L.qSize > 0 && starts > 0 && L.count < L.cap) {
      const key = L.fifo[L.qHead];
      L.qHead = (L.qHead + 1) % L.cap;
      L.qSize--;
      const kind = L.queued[key] - 1;
      L.queued[key] = 0;
      const a = Math.floor(key / n);
      const b = key - a * n;
      if (L.stamp[key] !== L.frame || L.block[a] !== 0 || L.block[b] !== 0 || L.slot[key] >= 0) continue;
      const dx = pos[3 * a] - pos[3 * b];
      const dy = pos[3 * a + 1] - pos[3 * b + 1];
      const dz = pos[3 * a + 2] - pos[3 * b + 2];
      const i = L.count++;
      L.a[i] = a;
      L.b[i] = b;
      L.s[i] = 0;
      L.target[i] = 1;
      L.kind[i] = kind;
      L.rest[i] = Math.sqrt(dx * dx + dy * dy + dz * dz);
      L.ten[i] = 1;
      L.energy[i] = 0;
      L.eTau[i] = 1;
      L.tauOut[i] = 0;
      L.slot[key] = i;
      L.started++;
      starts--;
      did++;
    }
    L.acc -= did;
    if (L.qSize === 0 && L.acc > 1) L.acc = 1;
  }
  function breakLinks(L, nodeMask, tau) {
    const t = tau > 1e-3 ? tau : 1e-3;
    for (let i = 0; i < L.count; i++) {
      if (nodeMask[L.a[i]] === 0 && nodeMask[L.b[i]] === 0) continue;
      L.target[i] = 0;
      L.tauOut[i] = t;
    }
  }
  function setBlock(L, mask) {
    L.block.set(mask.length > L.n ? mask.subarray(0, L.n) : mask);
  }
  function clearBlock(L) {
    L.block.fill(0);
  }
  function raiseLink(L, k, v, tau) {
    if (k < 0 || k >= L.count) return;
    if (v > L.energy[k]) L.energy[k] = v;
    L.eTau[k] = tau;
  }
  function adjacency(L, minS, start, list) {
    const n = L.n;
    const cur = L.cursor;
    start.fill(0);
    for (let i = 0; i < L.count; i++) {
      if (L.s[i] <= minS) continue;
      start[L.a[i] + 1]++;
      start[L.b[i] + 1]++;
    }
    for (let v = 0; v < n; v++) {
      start[v + 1] += start[v];
      cur[v] = start[v];
    }
    for (let i = 0; i < L.count; i++) {
      if (L.s[i] <= minS) continue;
      list[cur[L.a[i]]++] = i;
      list[cur[L.b[i]]++] = i;
    }
  }

  // src/components/agent/orb-structures.ts
  function distance2(a, p, b, q) {
    const x = a[p] - b[q], y = a[p + 1] - b[q + 1], z = a[p + 2] - b[q + 2];
    return x * x + y * y + z * z;
  }
  var CENTER_R = 0.52;
  var SLOT_R = 0.3;
  var WOBBLE_R = 0.06;
  var SIZE_RATIO = 1.6;
  var TRADE_SHARE = 0.15;
  var CENTER_YAW = 7 * Math.PI / 6;
  var XS_CENTER_YAW = 2 * Math.PI / 3;
  var clusterScratch = /* @__PURE__ */ new WeakMap();
  function clusterSlots(cl, geo, c, scratch) {
    const { ball, aim, members, match, used } = scratch;
    const n = cl.size[c], p = 3 * c;
    const near = scratch.near[c];
    let count = 0;
    for (let j = near.length - 1; j >= 0; j--) if (cl.of[near[j]] === c) members[count++] = 3 * near[j];
    fibBall(n, 0, 1, ball);
    const cos = Math.cos(scratch.phase[c]), sin = Math.sin(scratch.phase[c]);
    const cx = cl.center[p], cy = cl.center[p + 1], cz = cl.center[p + 2];
    const h = Math.hypot(cx, cz), tx = cz / h, tz = -cx / h;
    for (let i = 0; i < 3 * n; i += 3) {
      const x = ball[i], y = ball[i + 1], z = ball[i + 2];
      const u = cos * x + sin * z, v = cos * z - sin * x;
      ball[i] = u * tx + v * cy * tz - y * cx;
      ball[i + 1] = v * h - y * cy;
      ball[i + 2] = u * tz - v * cy * tx - y * cz;
    }
    used.fill(0, 0, n);
    for (let j = 0; j < n; j++) {
      const i = members[j];
      aim[i] = (geo.base[i] - CENTER_R * cx) / SLOT_R;
      aim[i + 1] = (geo.base[i + 1] - CENTER_R * cy) / SLOT_R;
      aim[i + 2] = (geo.base[i + 2] - CENTER_R * cz) / SLOT_R;
      let best = Infinity, at = 0;
      for (let k = 0; k < n; k++) if (!used[k]) {
        const d = distance2(aim, i, ball, 3 * k);
        if (d < best) {
          best = d;
          at = k;
        }
      }
      match[j] = 3 * at;
      used[at] = 1;
    }
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (let j = 0; j < n; j++) for (let k = j + 1; k < n; k++) {
        const a = members[j], b = members[k], u = match[j], v = match[k];
        const before = Math.sqrt(distance2(aim, a, ball, u)) + Math.sqrt(distance2(aim, b, ball, v));
        const after = Math.sqrt(distance2(aim, a, ball, v)) + Math.sqrt(distance2(aim, b, ball, u));
        if (after < before) {
          match[j] = v;
          match[k] = u;
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (let j = 0; j < n; j++) {
      if (match[j] === 0) cl.hub[c] = members[j] / 3;
      for (let k = 0; k < 3; k++) cl.slot[members[j] + k] = ball[match[j] + k];
    }
  }
  function clusters(geo, C, seed = 7) {
    if (!Number.isInteger(C) || C < 1 || C > geo.shell || C > 128) throw new RangeError("Invalid cluster count");
    const ideal = geo.shell / C;
    if (Math.ceil(ideal) > SIZE_RATIO * Math.floor(ideal)) throw new RangeError("Too many clusters to balance");
    const cl = {
      C,
      of: new Int8Array(geo.n).fill(-1),
      slot: new Float32Array(3 * geo.n),
      center: new Float32Array(3 * C),
      size: new Int16Array(C),
      hub: new Int16Array(C)
    };
    fibSphere(C, cl.center);
    const yaw = geo.spec.tier === "XS" && C === 2 ? XS_CENTER_YAW : CENTER_YAW;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    for (let i = 0; i < 3 * C; i += 3) {
      const x = cl.center[i], z = cl.center[i + 2];
      cl.center[i] = cos * x + sin * z;
      cl.center[i + 2] = cos * z - sin * x;
    }
    const random = rng(seed);
    const near = Array.from({ length: C }, (_, c) => Uint16Array.from({ length: geo.shell }, (_2, i) => i).sort((a, b) => distance2(geo.base, 3 * a, cl.center, 3 * c) - distance2(geo.base, 3 * b, cl.center, 3 * c) || a - b));
    const scratch = {
      phase: Float32Array.from({ length: C }, () => random() * 2 * Math.PI),
      near,
      ball: new Float32Array(3 * geo.shell),
      aim: new Float32Array(3 * geo.shell),
      members: new Uint16Array(geo.shell),
      match: new Uint16Array(geo.shell),
      used: new Uint8Array(geo.shell),
      pairs: new Uint16Array(C * C)
    };
    clusterScratch.set(cl, scratch);
    for (let i = 0; i < geo.shell; i++) {
      let best = Infinity, at = 0;
      for (let c = 0; c < C; c++) {
        const d = distance2(geo.base, 3 * i, cl.center, 3 * c);
        if (d < best) {
          best = d;
          at = c;
        }
      }
      cl.of[i] = at;
      cl.size[at]++;
    }
    for (; ; ) {
      let big = 0, small = 0;
      for (let c = 1; c < C; c++) {
        if (cl.size[c] > cl.size[big]) big = c;
        if (cl.size[c] < cl.size[small]) small = c;
      }
      if (cl.size[big] <= SIZE_RATIO * cl.size[small]) break;
      let j = geo.shell - 1;
      while (cl.of[near[big][j]] !== big) j--;
      cl.of[near[big][j]] = small;
      cl.size[big]--;
      cl.size[small]++;
    }
    for (let c = 0; c < C; c++) clusterSlots(cl, geo, c, scratch);
    return cl;
  }
  function clusterHome(cl, geo, i, t, pulse, out) {
    const c = cl.of[i], k = 3 * i;
    if (c < 0) {
      writeHome(geo.base, k, 0.86, out);
      return;
    }
    const p = 3 * c;
    const x = cl.center[p], y = cl.center[p + 1], z = cl.center[p + 2];
    const wobble = WOBBLE_R * Math.sin(t + clusterScratch.get(cl).phase[c]) / Math.hypot(x, z);
    const r = SLOT_R * (1 + 0.05 * pulse);
    out[0] = CENTER_R * x + z * wobble + r * cl.slot[k];
    out[1] = CENTER_R * y + r * cl.slot[k + 1];
    out[2] = CENTER_R * z - x * wobble + r * cl.slot[k + 2];
  }
  function trade(cl, geo, random) {
    const scratch = clusterScratch.get(cl);
    const { C, size, of } = cl;
    let count = 0;
    for (let a2 = 0; a2 < C; a2++) {
      const move2 = Math.round(TRADE_SHARE * size[a2]);
      if (move2 === 0) continue;
      for (let b2 = 0; b2 < C; b2++) if (b2 !== a2) {
        let min = Infinity, max = 0;
        for (let c = 0; c < C; c++) {
          const n = size[c] + (c === b2 ? move2 : c === a2 ? -move2 : 0);
          min = Math.min(min, n);
          max = Math.max(max, n);
        }
        if (max <= SIZE_RATIO * min) scratch.pairs[count++] = a2 * C + b2;
      }
    }
    if (count === 0) return;
    const pair = scratch.pairs[Math.floor(random() * count)];
    const a = Math.floor(pair / C), b = pair % C, move = Math.round(TRADE_SHARE * size[a]);
    const x = CENTER_R / SLOT_R * (cl.center[3 * b] - cl.center[3 * a]);
    const y = CENTER_R / SLOT_R * (cl.center[3 * b + 1] - cl.center[3 * a + 1]);
    const z = CENTER_R / SLOT_R * (cl.center[3 * b + 2] - cl.center[3 * a + 2]);
    for (let j = 0; j < move; j++) {
      let best = Infinity, at = 0;
      for (let i = 0; i < geo.shell; i++) if (of[i] === a) {
        const k = 3 * i;
        const d = (cl.slot[k] - x) ** 2 + (cl.slot[k + 1] - y) ** 2 + (cl.slot[k + 2] - z) ** 2;
        if (d < best) {
          best = d;
          at = i;
        }
      }
      of[at] = b;
    }
    size[a] -= move;
    size[b] += move;
    clusterSlots(cl, geo, a, scratch);
    clusterSlots(cl, geo, b, scratch);
  }
  function bridgePairs(cl, pos, a, b, out) {
    if (a === b || a < 0 || b < 0) return false;
    let best = Infinity;
    for (let i = 0; i < cl.of.length; i++) if (cl.of[i] === a) {
      for (let j = 0; j < cl.of.length; j++) if (cl.of[j] === b) {
        const d = distance2(pos, 3 * i, pos, 3 * j);
        if (d < best) {
          best = d;
          out[0] = i;
          out[1] = j;
        }
      }
    }
    return best < Infinity;
  }
  var BUILD_AXIS_TILT = 0.5;
  var WORK_R = 0.94;
  function scaffold(geo, B) {
    const { shell, base, vert, edges } = geo;
    if (!Number.isInteger(B) || B < 1 || B > shell || B > 128) throw new RangeError("Invalid scaffold band count");
    const vertexOf = new Uint16Array(shell), used = new Uint8Array(shell);
    for (let i = 0; i < shell; i++) {
      let best = Infinity, at = 0;
      for (let v = 0; v < shell; v++) if (!used[v]) {
        const d = distance2(base, 3 * i, vert, 3 * v);
        if (d < best) {
          best = d;
          at = v;
        }
      }
      vertexOf[i] = at;
      used[at] = 1;
    }
    const sin = Math.sin(BUILD_AXIS_TILT), cos = Math.cos(BUILD_AXIS_TILT);
    const latitude = new Float64Array(shell), azimuth = new Float64Array(shell);
    for (let i = 0; i < shell; i++) {
      const p = 3 * vertexOf[i], x = vert[p], y = vert[p + 1];
      latitude[i] = sin * x + cos * y;
      azimuth[i] = Math.atan2(vert[p + 2], cos * x - sin * y);
    }
    const order = Uint16Array.from({ length: shell }, (_, i) => i).sort((a, b) => latitude[a] - latitude[b] || a - b);
    const rank = new Uint16Array(shell);
    order.forEach((i, j) => {
      rank[vertexOf[i]] = j;
    });
    const nextCut = new Uint16Array(shell);
    for (let e = 0; e < edges.length; e += 2) {
      const a = rank[edges[e]], b = rank[edges[e + 1]], end = Math.max(a, b);
      for (let cut = Math.min(a, b) + 1; cut <= end; cut++) nextCut[cut] = Math.max(nextCut[cut], end + 1);
    }
    const isCut = (j) => latitude[order[j - 1]] !== latitude[order[j]];
    const stride = shell + 1, ideal = shell / B;
    const cost = new Float64Array(stride).fill(Infinity), previous = new Uint16Array((B + 1) * stride);
    cost[0] = 0;
    for (let b = 1; b <= B; b++) {
      for (let end = shell; end > 0; end--) {
        let best = Infinity;
        if (end === shell || isCut(end)) for (let start = 0; start < end; start++) {
          if (end < nextCut[start]) continue;
          const score = cost[start] + (end - start - ideal) ** 2;
          if (score < best) {
            best = score;
            previous[b * stride + end] = start;
          }
        }
        cost[end] = best;
      }
      cost[0] = Infinity;
    }
    if (!Number.isFinite(cost[shell])) throw new RangeError("Too many latitude bands for this scaffold");
    const bandStart = new Uint16Array(B + 1);
    bandStart[B] = shell;
    for (let b = B; b > 0; b--) bandStart[b - 1] = previous[b * stride + bandStart[b]];
    const band = new Int8Array(shell), routeTo = new Uint16Array(2 * B);
    for (let b = 0; b < B; b++) {
      const start = bandStart[b], end = bandStart[b + 1];
      order.subarray(start, end).sort((a, z) => azimuth[a] - azimuth[z] || a - z);
      routeTo[2 * b] = order[start];
      routeTo[2 * b + 1] = order[start + Math.floor((end - start) / 2)];
      for (let j = start; j < end; j++) {
        band[order[j]] = b;
        rank[vertexOf[order[j]]] = j;
      }
    }
    const lastEnd = (e) => Math.max(rank[edges[2 * e]], rank[edges[2 * e + 1]]);
    const edgeList = Uint16Array.from({ length: edges.length / 2 }, (_, e) => e).sort((a, b) => lastEnd(a) - lastEnd(b) || a - b);
    const edgeStart = new Uint16Array(B + 1);
    for (let b = 1, e = 0; b <= B; b++) {
      while (e < edgeList.length && lastEnd(edgeList[e]) < bandStart[b]) e++;
      edgeStart[b] = e;
    }
    return { B, vertexOf, band, bandStart, order, edgeStart, edgeList, routeTo };
  }
  function writeHome(pos, p, scale, out) {
    out[0] = scale * pos[p];
    out[1] = scale * pos[p + 1];
    out[2] = scale * pos[p + 2];
  }
  function scaffoldHome(geo, sc, i, out) {
    if (i < geo.shell) writeHome(geo.vert, 3 * sc.vertexOf[i], WORK_R, out);
    else writeHome(geo.base, 3 * i, WORK_R, out);
  }
  function looseHome(geo, _sc, i, out) {
    writeHome(geo.base, 3 * i, WORK_R, out);
  }

  // src/components/agent/orb-morph.ts
  var WAKE_S = 1.2;
  var RETRY_S = 0.4;
  var IDLE_CORE_LEAD_S = 1 / 60;
  var WORK_STAGGER = FORMS.work.stagger;
  var SWEEP_S = WORK_STAGGER.kind === "band-azimuth" ? WORK_STAGGER.stepS : 0;
  var HOME_SPEED = 0.059999 * 60;
  function createMorph(geo, seed = 7) {
    const { n, shell, spec } = geo;
    const sc = scaffold(geo, spec.bands);
    const sweep = new Float64Array(shell);
    for (let b = 0; b < sc.B; b++) {
      const start = sc.bandStart[b];
      for (let j = start; j < sc.bandStart[b + 1]; j++) sweep[sc.order[j]] = (j - start) * SWEEP_S;
    }
    const random = rng(seed);
    return {
      geo,
      scaffold: sc,
      clusters: clusters(geo, spec.clusters, Math.floor(random() * 2 ** 32)),
      form: "sleep",
      formAt: -Infinity,
      cur: new Uint8Array(n),
      next: new Uint8Array(n),
      // Per-node release schedule and the pulse for the current step.
      release: new Float64Array(n),
      released: new Uint8Array(n),
      pending: new Uint8Array(n),
      wakeAt: new Float64Array(n),
      wakePending: new Uint8Array(n),
      wakeReleased: new Uint8Array(n),
      wakeUntil: -Infinity,
      wakeW: 0,
      wakeZ: 0,
      // A band starts building at bandAt. Its nodes become exact one by one.
      built: new Uint8Array(sc.B),
      builtCount: 0,
      exact: new Uint8Array(shell),
      bandAt: new Float64Array(sc.B).fill(Infinity),
      sweep,
      toolBand: -1,
      toolOpen: false,
      tradeLoop: -1,
      random,
      phases: driftPhases(n, seed),
      home: new Float32Array(3),
      scratch: new Float32Array(3),
      poseInput: { presence: 0, iris: new Float64Array(spec.rings), thinkS: 0 }
    };
  }
  function prepareForm(M, form, simT) {
    if (form === "sleep" || form === "idle") {
      M.built.fill(0);
      M.bandAt.fill(Infinity);
      M.builtCount = 0;
      if (form === "sleep") M.toolOpen = false;
      if (!M.toolOpen) M.toolBand = -1;
      M.tradeLoop = 0;
    } else if (form === "work" && M.bandAt[0] === Infinity) {
      M.bandAt[0] = simT;
    }
  }
  function setForm(M, B, form, simT, override) {
    if (M.form === form && !override) return;
    const posed = M.formAt !== -Infinity;
    prepareForm(M, form, simT);
    M.form = form;
    M.formAt = simT;
    M.next.fill(FORM_LIST.indexOf(form));
    M.pending.fill(1);
    if (override) {
      M.wakeAt.set(override.release);
      M.wakePending.fill(1);
      M.wakeUntil = simT + WAKE_S;
      M.wakeW = override.w;
      M.wakeZ = override.z;
    }
    if (form === "sleep") M.wakeUntil = -Infinity;
    const { stagger } = FORMS[form];
    const depthCount = stagger.kind === "core-depth" ? B.shell : B.n;
    const byDepth = !override && (stagger.kind === "core-depth" || stagger.kind === "front-back");
    let front = -Infinity, back = Infinity;
    if (byDepth) {
      const p = posed ? B.p : M.geo.base;
      for (let i = 0; i < depthCount; i++) {
        const j = 3 * i;
        toView(B, p[j], p[j + 1], p[j + 2], M.scratch);
        const depth = M.scratch[2];
        M.release[i] = depth;
        front = Math.max(front, depth);
        back = Math.min(back, depth);
      }
    }
    for (let i = 0; i < B.n; i++) {
      let at = simT;
      if (override) at = M.wakeAt[i];
      else if (simT < M.wakeUntil && M.wakePending[i]) at = M.wakeAt[i];
      else if (byDepth && i < depthCount) {
        const depth = front > back ? (front - M.release[i]) / (front - back) : 0;
        at += depth * stagger.spreadS + (form === "idle" ? IDLE_CORE_LEAD_S : 0);
      } else if (stagger.kind === "cluster") at += Math.max(0, M.clusters.of[i]) * stagger.stepS;
      else if (form === "work" && i < B.shell) {
        const start = M.bandAt[M.scaffold.band[i]];
        if (start !== Infinity && start <= simT) at = Math.max(simT, start + M.sweep[i]);
      }
      M.release[i] = at;
      if (form === "sleep") setGray(B, i, 1, 0.4);
    }
  }
  function toolEdge(M, B, simT, rising) {
    if (rising) {
      if (M.form !== "work") return -1;
      const band2 = M.builtCount % M.scaffold.B;
      M.bandAt[band2] = simT + (M.builtCount >= M.scaffold.B ? SWEEP_S : 0);
      M.builtCount++;
      M.toolBand = band2;
      M.toolOpen = true;
      M.built[band2] = Number(M.bandAt[band2] <= simT);
      return -1;
    }
    if (!M.toolOpen) return -1;
    M.toolOpen = false;
    const band = M.toolBand;
    if (M.builtCount === 0) M.toolBand = -1;
    const { bandStart, order } = M.scaffold;
    for (let j = bandStart[band]; j < bandStart[band + 1]; j++) {
      const i = order[j];
      raiseE(B, i, B.e[i] + 0.4, 0.25);
    }
    return band;
  }
  function toolFail(M, simT) {
    if (M.form !== "work" || M.builtCount === 0) return;
    M.built[M.toolBand] = 0;
    M.bandAt[M.toolBand] = simT + RETRY_S;
  }
  function shapeHome(M, B, i, form, t, o, pulse) {
    const { geo, home, phases, scratch } = M;
    const spec = FORMS[form];
    let amp = spec.drift, radius = 0;
    if (form === "think") clusterHome(M.clusters, geo, i, t, pulse, home);
    else if (form === "work") {
      if (M.exact[i]) scaffoldHome(geo, M.scaffold, i, home);
      else {
        looseHome(geo, M.scaffold, i, home);
        amp = spec.unbuiltDrift ?? amp;
      }
      if (i < geo.shell) radius = spec.scale;
    } else if ((form === "idle" || form === "listen") && i < geo.shell && o.presence > 0) {
      const j = 3 * i;
      const { base } = geo;
      toView(B, base[j], base[j + 1], base[j + 2], scratch);
      listenDir(scratch[0], scratch[1], scratch[2], geo.spec.rings, o.presence, o.iris, scratch);
      toBody(B, scratch[0], scratch[1], scratch[2], home);
      if (form === "idle") amp += o.presence * (FORMS.listen.drift - amp);
      radius = spec.scale;
    } else {
      shellHome(geo, i, form, t, home, phases);
      return;
    }
    drift(i, t, phases, amp, home, scratch);
    home[0] += scratch[0];
    home[1] += scratch[1];
    home[2] += scratch[2];
    if (radius) {
      const scale = radius / Math.hypot(home[0], home[1], home[2]);
      home[0] *= scale;
      home[1] *= scale;
      home[2] *= scale;
    }
  }
  function stepMorph(M, B, simT, dt, o) {
    if (M.form === "think") {
      const loop = Math.floor(Math.max(0, o.thinkS) / PENDING_LOOP_S);
      if (M.tradeLoop >= 0 && loop > M.tradeLoop) trade(M.clusters, M.geo, M.random);
      M.tradeLoop = loop;
    }
    const pulse = pendingPulse(o.thinkS);
    const wake = simT < M.wakeUntil;
    const work = M.form === "work";
    for (let b = 0; b < M.built.length; b++) M.built[b] = Number(simT >= M.bandAt[b]);
    const maxMove = Math.max(0, Math.min(dt * HOME_SPEED, HOME_SPEED / 60));
    for (let i = 0; i < B.n; i++) {
      const blooming = wake && simT >= M.wakeAt[i];
      M.wakeReleased[i] = blooming ? M.wakePending[i] : 0;
      if (blooming) M.wakePending[i] = 0;
      const due = M.pending[i] !== 0 && simT >= M.release[i];
      if (due) {
        M.cur[i] = M.next[i];
        M.pending[i] = 0;
        if (FORM_LIST[M.cur[i]] !== "sleep") setGray(B, i, 0, blooming ? 0.06 : 0.3);
      }
      const form = FORM_LIST[M.cur[i]];
      let building = false;
      if (i < B.shell) {
        if (form !== "work") M.exact[i] = 0;
        else if (work) {
          const start = M.bandAt[M.scaffold.band[i]];
          const exact = Number((!wake || blooming) && simT >= start + M.sweep[i]);
          building = exact !== 0 && M.exact[i] === 0;
          M.exact[i] = exact;
          if (building && !wake && !due) M.release[i] = start + M.sweep[i];
        }
      }
      M.released[i] = Number(due || building && !wake);
      shapeHome(M, B, i, form, simT, o, pulse);
      const j = 3 * i;
      const dx = M.home[0] - B.home[j], dy = M.home[1] - B.home[j + 1], dz = M.home[2] - B.home[j + 2];
      const distanceSq = dx * dx + dy * dy + dz * dz;
      const gain = !M.released[i] && distanceSq > maxMove * maxMove ? maxMove / Math.sqrt(distanceSq) : 1;
      B.home[j] += gain * dx;
      B.home[j + 1] += gain * dy;
      B.home[j + 2] += gain * dz;
      const spec = FORMS[form];
      const presence = form === "idle" ? o.presence : 0;
      B.w[i] = blooming ? M.wakeW : spec.w + presence * (FORMS.listen.w - spec.w);
      B.z[i] = blooming ? M.wakeZ : spec.z + presence * (FORMS.listen.z - spec.z);
    }
  }
  function settle(M, B, form) {
    const initial = M.formAt === -Infinity && B.simT === 0;
    const simT = B.simT;
    prepareForm(M, form, simT);
    M.form = form;
    M.formAt = simT;
    M.wakeUntil = -Infinity;
    M.cur.fill(FORM_LIST.indexOf(form));
    M.next.set(M.cur);
    M.release.fill(simT);
    M.pending.fill(0);
    M.released.fill(0);
    M.wakeReleased.fill(0);
    M.poseInput.presence = Number(form === "listen");
    if (form === "work") {
      for (let b = 0; b < M.built.length; b++) {
        M.built[b] = Number(M.bandAt[b] !== Infinity);
        if (M.built[b]) M.bandAt[b] = -Infinity;
      }
    }
    const gray = Number(form === "sleep");
    const spec = FORMS[form];
    for (let i = 0; i < B.n; i++) {
      if (i < B.shell) M.exact[i] = form === "work" ? M.built[M.scaffold.band[i]] : 0;
      shapeHome(M, B, i, form, simT, M.poseInput, 0);
      B.home.set(M.home, 3 * i);
      B.w[i] = spec.w;
      B.z[i] = spec.z;
      if (initial && B.gTau[i] === 0) B.g[i] = gray;
      setGray(B, i, gray, gray ? 0.4 : 0.3);
    }
    settleAll(B);
  }

  // src/components/agent/orb-signals.ts
  var LINK_MIN = Math.fround(0.05);
  var BASE_SPEED = 1.6;
  var START_DELAY = 0.08;
  var NODE_TAU = 0.22;
  var LINK_TAU = 0.4;
  var CHILD_GAIN = 0.72;
  var CHILD_MIN = 0.15;
  var CHILD_SOURCE_MIN = Math.fround(CHILD_MIN / CHILD_GAIN);
  var WRONG_WAY_SKIP = 0.8;
  var BIAS = { none: 0, inward: 1, outward: 2, routes: 3 };
  function createSignals(cap, n) {
    return {
      cap,
      count: 0,
      link: new Uint16Array(cap),
      from: new Uint16Array(cap),
      to: new Uint16Array(cap),
      x: new Float32Array(cap),
      len: new Float32Array(cap),
      speed: new Float32Array(cap),
      strength: new Float32Array(cap),
      hop: new Uint8Array(cap),
      bias: new Uint8Array(cap),
      delay: new Float32Array(cap),
      last: new Float32Array(n).fill(-Infinity),
      acc: 0,
      candidates: new Uint16Array(n)
    };
  }
  function radius2(pos, node) {
    const i = 3 * node;
    return pos[i] ** 2 + pos[i + 1] ** 2 + pos[i + 2] ** 2;
  }
  function edgeLen(pos, from, to) {
    const a = 3 * from;
    const b = 3 * to;
    return Math.hypot(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
  }
  function fire(S, L, adj, node, strength, o, simT, rng2, arrival = -1) {
    return fireFrom(S, L, adj, node, strength, o, simT, rng2, arrival, o.hop, o.bias);
  }
  function fireFrom(S, L, adj, node, strength, o, simT, rng2, arrival, hop, bias) {
    const limit = Math.min(o.m, S.cap - S.count);
    if (limit < 1 || node < 0 || node >= L.n || hop < 0 || arrival >= 0 && strength < CHILD_MIN) return 0;
    const gap = node < o.shell ? 0.35 : 0.18;
    if (Math.fround(simT - gap) < S.last[node]) return 0;
    const radial = bias === BIAS.inward || bias === BIAS.outward;
    const r2 = radial ? radius2(adj.pos, node) : 0;
    const candidates = S.candidates;
    let plain = 0;
    let bridge = 0;
    let wrongWayRoll = -1;
    for (let i = adj.start[node]; i < adj.start[node + 1]; i++) {
      const k = adj.list[i];
      if (k === arrival || k >= L.count || L.s[k] < LINK_MIN) continue;
      const a = L.a[k];
      const b = L.b[k];
      if (a !== node && b !== node) continue;
      const to = a === node ? b : a;
      const wrong = radial ? bias === BIAS.inward ? radius2(adj.pos, to) >= r2 : radius2(adj.pos, to) <= r2 : bias === BIAS.routes && o.route?.[k] !== 1;
      if (wrong) {
        if (wrongWayRoll < 0) wrongWayRoll = rng2();
        if (wrongWayRoll < WRONG_WAY_SKIP) continue;
      }
      if (o.bridgeTake !== void 0 && L.kind[k] === LINK.bridge) candidates[candidates.length - ++bridge] = k;
      else candidates[plain++] = k;
    }
    const started = Math.min(limit, plain + bridge);
    for (let i = 0; i < started; i++) {
      const cross = bridge > 0 && (plain === 0 || rng2() < (o.bridgeTake ?? 0));
      const size = cross ? bridge : plain;
      const offset = size > 1 ? Math.floor(rng2() * size) : 0;
      const pick = cross ? candidates.length - 1 - offset : offset;
      const k = candidates[pick];
      if (cross) {
        candidates[pick] = candidates[candidates.length - bridge];
        bridge--;
      } else {
        candidates[pick] = candidates[--plain];
      }
      const to = L.a[k] === node ? L.b[k] : L.a[k];
      const j = S.count++;
      S.link[j] = k;
      S.from[j] = node;
      S.to[j] = to;
      S.x[j] = 0;
      S.len[j] = edgeLen(adj.pos, node, to);
      S.speed[j] = BASE_SPEED * o.speed * (0.65 + 0.7 * rng2());
      S.delay[j] = START_DELAY * rng2();
      S.strength[j] = strength;
      S.hop[j] = hop;
      S.bias[j] = bias;
    }
    if (started > 0) S.last[node] = simT;
    return started;
  }
  function remove(S, k) {
    if (k === --S.count) return;
    const end = S.count + 1;
    S.link.copyWithin(k, k + 1, end);
    S.from.copyWithin(k, k + 1, end);
    S.to.copyWithin(k, k + 1, end);
    S.x.copyWithin(k, k + 1, end);
    S.len.copyWithin(k, k + 1, end);
    S.speed.copyWithin(k, k + 1, end);
    S.strength.copyWithin(k, k + 1, end);
    S.hop.copyWithin(k, k + 1, end);
    S.bias.copyWithin(k, k + 1, end);
    S.delay.copyWithin(k, k + 1, end);
  }
  function stepSignals(S, L, adj, pos, e, eTau, simT, dt, rng2, o) {
    let pending = S.count;
    for (let k = 0; k < pending; ) {
      const from = S.from[k];
      const to = S.to[k];
      const link = L.slot[from < to ? from * L.n + to : to * L.n + from];
      if (link < 0 || link >= L.count || L.s[link] < LINK_MIN) {
        remove(S, k);
        pending--;
        continue;
      }
      S.link[k] = link;
      const len = edgeLen(pos, from, to);
      S.len[k] = len;
      const moveDt = dt - S.delay[k];
      S.delay[k] = Math.max(0, -moveDt);
      const x = moveDt > 0 ? S.x[k] + (len > 0 ? moveDt * S.speed[k] / len : 1) : S.x[k];
      if (x < 1) {
        S.x[k++] = x;
        continue;
      }
      const strength = S.strength[k];
      const hop = S.hop[k];
      const bias = S.bias[k] || o.bias;
      e[to] = Math.max(e[to], strength);
      eTau[to] = NODE_TAU;
      raiseLink(L, link, 0.55 * strength, LINK_TAU);
      remove(S, k);
      pending--;
      if (o.children && hop > 0 && strength >= CHILD_SOURCE_MIN && o.p > 0 && (o.p >= 1 || rng2() < o.p)) {
        const child = Math.max(CHILD_MIN, strength * CHILD_GAIN);
        fireFrom(S, L, adj, to, child, o, simT, rng2, link, hop - 1, bias);
      }
    }
  }
  function fizzle(S) {
    S.count = 0;
  }
  function head(S, k, pos, out) {
    const a = 3 * S.from[k];
    const b = 3 * S.to[k];
    const dx = pos[b] - pos[a];
    const dy = pos[b + 1] - pos[a + 1];
    const dz = pos[b + 2] - pos[a + 2];
    const x = S.x[k];
    const inv = 1 / (Math.hypot(dx, dy, dz) || 1);
    out[0] = pos[a] + x * dx;
    out[1] = pos[a + 1] + x * dy;
    out[2] = pos[a + 2] + x * dz;
    out[3] = dx * inv;
    out[4] = dy * inv;
    out[5] = dz * inv;
    return out;
  }

  // src/components/agent/orb-network.ts
  var SLEEP = FORM_LIST.indexOf("sleep");
  var IDLE = FORM_LIST.indexOf("idle");
  var LISTEN = FORM_LIST.indexOf("listen");
  var THINK = FORM_LIST.indexOf("think");
  var WORK = FORM_LIST.indexOf("work");
  var SPEAK = FORM_LIST.indexOf("speak");
  var CLUSTER = FORM_LIST.length;
  var BRIDGE_STRETCH = 1.25;
  var LINK_MIN2 = Math.fround(0.05);
  var STRUCTURE_QUEUE_S = 0.2;
  var LOOSE_STRENGTH = 0.35;
  var TAU2 = 2 * Math.PI;
  function createNetwork(geo, seed = 7) {
    const { n, shell, spec } = geo;
    const links = createLinks(n), route = new Uint8Array(links.cap);
    const pos = new Float32Array(3 * n);
    const adj = { start: new Uint16Array(n + 1), list: new Uint16Array(2 * links.cap), pos };
    const pulseAdj = { start: new Uint16Array(n + 1), list: new Uint16Array(1), pos };
    const pulseOpt = { m: 1, hop: 0, speed: 1, bias: BIAS.routes, route, shell };
    const signalOpt = { p: 0, children: false, m: 1, hop: 0, speed: 1, bias: BIAS.none, route, shell };
    const speakTo = new Uint16Array(3 * spec.core);
    for (let i = shell; i < n; i++) {
      const nearest = Array.from({ length: shell }, (_, j) => j).sort((a, b) => distance22(geo.base, i, a) - distance22(geo.base, i, b) || a - b);
      for (let j = 0; j < 3; j++) speakTo[3 * (i - shell) + j] = nearest[j];
    }
    return {
      links,
      signals: createSignals(spec.signals, n),
      random: rng(seed),
      coreHub: shell,
      route,
      signalOpt,
      adj,
      pulseAdj,
      pulseOpt,
      current: new Int8Array(n),
      group: new Int8Array(n),
      degree: new Uint8Array(n),
      ring: new Int8Array(shell),
      azimuth: new Float64Array(shell),
      view: new Float32Array(3),
      source: new Uint16Array(n),
      nodeOf: new Uint16Array(shell),
      breakMask: new Uint8Array(n),
      idleTo: new Int16Array(4).fill(-1),
      spokeAt: -Infinity,
      spoke: 0,
      speakTo,
      bridgeA: new Int16Array(spec.clusters + 2).fill(-1),
      bridgeB: new Int16Array(spec.clusters + 2),
      bridgeEnd: new Float64Array(spec.clusters + 2),
      bridgeAt: -Infinity,
      pair: new Int16Array(2),
      bridgeHome: new Float32Array(3 * shell),
      routeAt: 0,
      routeBand: -1,
      returnBand: -1,
      form: "sleep",
      simT: 0
    };
  }
  function pairKey(L, a, b) {
    return a < b ? a * L.n + b : b * L.n + a;
  }
  function wantEdge(L, a, b, kind) {
    want(L, a, b, kind);
    if (a < 0 || b < 0) return;
    const key = pairKey(L, a, b);
    if (L.queued[key] !== 0) L.queued[key] = kind + 1;
  }
  function distance22(p, a, b) {
    a *= 3;
    b *= 3;
    const x = p[a] - p[b], y = p[a + 1] - p[b + 1], z = p[a + 2] - p[b + 2];
    return x * x + y * y + z * z;
  }
  function classify(N, M, B, form, t, presence) {
    const { geo, wakeAt, wakeUntil, cur, exact, clusters: clusters2, scaffold: scaffold2 } = M;
    for (let i = 0; i < geo.n; i++) {
      const c = t < wakeUntil && t < wakeAt[i] ? -1 : cur[i] === IDLE && form === "listen" && presence > 0.5 ? LISTEN : cur[i];
      N.current[i] = c;
      if (i >= geo.shell) {
        N.group[i] = -1;
        continue;
      }
      if (c === LISTEN) {
        const j = 3 * i;
        toView(B, geo.base[j], geo.base[j + 1], geo.base[j + 2], N.view);
        const ring = ringIndex(N.view[2], geo.spec.rings);
        N.ring[i] = ring;
        if (ring >= 0) {
          toView(B, B.p[j], B.p[j + 1], B.p[j + 2], N.view);
          N.azimuth[i] = Math.atan2(N.view[1], N.view[0]);
          N.group[i] = -1;
          continue;
        }
      }
      const retry = c === WORK && M.toolBand === scaffold2.band[i] && !M.built[M.toolBand] && M.bandAt[M.toolBand] > t;
      N.group[i] = c === THINK ? CLUSTER + clusters2.of[i] : c === WORK && (exact[i] || retry) ? -1 : c;
    }
  }
  function wantRings(N, geo, i) {
    const ring = N.ring[i];
    let prev = -1, next = -1, radial = -1, dp = TAU2, dn = TAU2, dr = TAU2, inner = -1;
    for (let j = 0; j < geo.shell; j++) {
      if (j === i || N.current[j] !== LISTEN || N.ring[j] < 0 || N.ring[j] > ring) continue;
      const d = (N.azimuth[j] - N.azimuth[i] + TAU2) % TAU2;
      if (N.ring[j] === ring) {
        if (d < dn) {
          dn = d;
          next = j;
        }
        if (TAU2 - d < dp) {
          dp = TAU2 - d;
          prev = j;
        }
      } else {
        const angle = Math.min(d, TAU2 - d);
        if (N.ring[j] > inner || N.ring[j] === inner && angle < dr) {
          inner = N.ring[j];
          dr = angle;
          radial = j;
        }
      }
    }
    if (radial < 0 && N.current[N.coreHub] === LISTEN) radial = N.coreHub;
    wantEdge(N.links, i, prev, LINK.ring);
    wantEdge(N.links, i, next, LINK.ring);
    wantEdge(N.links, i, radial, LINK.radial);
  }
  function wantSpokes(N, geo, t) {
    const idle = FORMS.idle.links, speak = FORMS.speak.links;
    if (idle.kind !== "nearest" || speak.kind !== "nearest") return;
    const hub = N.coreHub;
    if (N.current[hub] === IDLE) {
      const initial = N.spokeAt === -Infinity;
      if (t >= N.spokeAt && idle.spokeRewireS) {
        const [low, high] = idle.spokeRewireS;
        for (let j = 0; j < (initial ? N.idleTo.length : 1); j++) {
          let i = Math.floor(N.random() * geo.shell);
          while (N.idleTo.includes(i)) i = (i + 1) % geo.shell;
          N.idleTo[N.spoke] = i;
          N.spoke = (N.spoke + 1) % N.idleTo.length;
        }
        N.spokeAt = t + low + (high - low) * N.random();
      }
      for (let j = 0; j < N.idleTo.length; j++) {
        const i = N.idleTo[j];
        if (N.current[i] === IDLE) wantEdge(N.links, i, hub, LINK.spoke);
      }
    }
    const count = speak.spokesPerCore ?? 0;
    for (let i = hub; i < geo.n; i++) if (N.current[i] === SPEAK) {
      for (let j = 0; j < count; j++) {
        const shell = N.speakTo[count * (i - hub) + j];
        if (N.current[shell] === SPEAK) wantEdge(N.links, shell, i, LINK.spoke);
      }
    }
  }
  function bridgeAvailable(N, a, b, d) {
    const key = pairKey(N.links, a, b);
    if (N.current[a] !== THINK || N.current[b] !== THINK || N.links.slot[key] >= 0 || N.links.queued[key] !== 0 || distance22(N.bridgeHome, a, b) > BRIDGE_STRETCH ** 2 * d) return false;
    for (let k = 0; k < N.bridgeA.length; k++) {
      const x = N.bridgeA[k], y = N.bridgeB[k];
      if (x >= 0 && (x === a || x === b || y === a || y === b)) return false;
    }
    return N.links.block[a] === 0 && N.links.block[b] === 0 && d > 0;
  }
  function chooseBridge(N, M, p, at, t) {
    const { C, of } = M.clusters, { geo } = M;
    let cluster = -1, multiple = false;
    for (let i = 0; i < geo.shell; i++) if (N.current[i] === THINK) {
      clusterHome(M.clusters, geo, i, t, 0, N.view);
      N.bridgeHome.set(N.view, 3 * i);
      if (cluster >= 0 && cluster !== of[i]) multiple = true;
      cluster = of[i];
    }
    if (!multiple) return false;
    const first = C - at % C - 1;
    for (let j = 0; j < C; j++) {
      const a = (first + j) % C, b = (a + 1 + (at >= C ? 1 : 0)) % C;
      if (b === a || !bridgePairs(M.clusters, p, a, b, N.pair)) continue;
      const x = N.pair[0], y = N.pair[1];
      if (bridgeAvailable(N, x, y, distance22(p, x, y))) {
        N.bridgeA[at] = x;
        N.bridgeB[at] = y;
        return true;
      }
    }
    let best = Infinity;
    for (let a = 0; a < M.geo.shell; a++) if (N.current[a] === THINK) {
      for (let b = a + 1; b < M.geo.shell; b++) if (N.current[b] === THINK && of[a] !== of[b]) {
        const d = distance22(p, a, b);
        if (d < best && bridgeAvailable(N, a, b, d)) {
          best = d;
          N.pair[0] = a;
          N.pair[1] = b;
        }
      }
    }
    if (best === Infinity) return false;
    N.bridgeA[at] = N.pair[0];
    N.bridgeB[at] = N.pair[1];
    return true;
  }
  function bridgeDeadline(N, t, low, high, interval) {
    const first = Math.ceil((t + low) / interval - 0.5);
    const count = Math.floor((t + high) / interval - 0.5) - first + 1;
    const roll = N.random();
    for (let i = 0; i < count; i++) {
      const phase = (first + (Math.floor(roll * count) + i) % count + 0.5) * interval;
      if (!N.bridgeEnd.includes(phase)) return phase;
    }
    return t + low + (high - low) * roll;
  }
  function wantClusters(N, M, p, t) {
    const rule = FORMS.think.links, L = N.links, c = M.clusters;
    if (rule.kind !== "clusters") return;
    if (!N.current.includes(THINK)) {
      N.bridgeA.fill(-1);
      N.bridgeEnd.fill(0);
      N.bridgeAt = -Infinity;
      return;
    }
    const initial = N.bridgeAt === -Infinity;
    const [low, high] = rule.bridgeLifeS;
    const limit = c.C + rule.extraBridges;
    let count = 0, earliest = Infinity;
    for (let i = 0; i < N.bridgeA.length; i++) {
      const a = N.bridgeA[i], b = N.bridgeB[i];
      if (a < 0) continue;
      const slot = L.slot[pairKey(L, a, b)];
      if (N.current[a] !== THINK || N.current[b] !== THINK || c.of[a] === c.of[b] || t >= N.bridgeEnd[i] || slot >= 0 && (L.ten[slot] === 0 || L.tauOut[slot] > 0)) {
        N.bridgeA[i] = -1;
        N.bridgeEnd[i] = 0;
        continue;
      }
      if (N.bridgeEnd[i] === Infinity && slot >= 0) N.bridgeEnd[i] = bridgeDeadline(N, t, low, high, rule.bridgeRewireS);
      earliest = Math.min(earliest, N.bridgeEnd[i]);
      count++;
    }
    const desired = limit + Number(earliest - t <= rule.bridgeRewireS);
    if (t >= N.bridgeAt && count < desired) {
      for (let i = 0; i < N.bridgeA.length && count < desired; i++) {
        if (N.bridgeA[i] >= 0 || !chooseBridge(N, M, p, i, t)) continue;
        N.bridgeEnd[i] = Infinity;
        count++;
        N.bridgeAt = t + rule.bridgeRewireS;
        if (!initial) break;
      }
    }
    for (let i = 0; i < N.bridgeA.length; i++) {
      if (N.bridgeA[i] >= 0) wantEdge(L, N.bridgeA[i], N.bridgeB[i], LINK.bridge);
    }
    if (rule.coreHubs && N.current[N.coreHub] === THINK) {
      for (let j = 0; j < c.C; j++) if (N.current[c.hub[j]] === THINK) wantEdge(L, c.hub[j], N.coreHub, LINK.spoke);
    }
  }
  function wantRoutes(N, M, t) {
    const { scaffold: s, toolBand } = M, L = N.links;
    const band = toolBand >= 0 && t >= M.bandAt[toolBand] && N.current[N.coreHub] === WORK ? toolBand : -1;
    if (band >= 0) for (let j = 0; j < 2; j++) {
      const i = s.routeTo[2 * band + j];
      if (N.current[i] === WORK) wantEdge(L, i, N.coreHub, LINK.radial);
    }
    return band;
  }
  function wantScaffold(N, M) {
    const { scaffold: s, geo, exact } = M, L = N.links;
    for (let i = 0; i < geo.shell; i++) N.nodeOf[s.vertexOf[i]] = i;
    for (let j = 0; j < s.edgeList.length; j++) {
      const e = 2 * s.edgeList[j], a = N.nodeOf[geo.edges[e]], b = N.nodeOf[geo.edges[e + 1]];
      if (exact[a] && exact[b] && N.current[a] === WORK && N.current[b] === WORK) wantEdge(L, a, b, LINK.scaffold);
    }
  }
  function keepSleepLink(N, a, b, key) {
    const L = N.links, k = FORMS.sleep.links;
    if (N.group[a] !== SLEEP || N.group[b] !== SLEEP || L.stamp[key] !== L.frame || k.kind !== "nearest") return;
    if (N.degree[a] >= k.k || N.degree[b] >= k.k) L.stamp[key] = 0;
    else {
      N.degree[a]++;
      N.degree[b]++;
    }
  }
  function prepareQueue(N) {
    const L = N.links, sleep = N.group.includes(SLEEP);
    if (sleep) {
      N.degree.fill(0);
      for (let i = 0; i < L.count; i++) keepSleepLink(N, L.a[i], L.b[i], L.a[i] * L.n + L.b[i]);
    }
    for (let i = 0; i < L.qSize; i++) {
      const key = L.fifo[(L.qHead + i) % L.cap];
      const a = Math.floor(key / L.n), b = key % L.n;
      if (N.group[a] >= 0 && N.group[a] === N.group[b]) L.queued[key] = LINK.structure + 1;
      if (sleep) keepSleepLink(N, a, b, key);
    }
  }
  function routeSlot(N, to) {
    const L = N.links, k = L.slot[pairKey(L, N.coreHub, to)];
    return k >= 0 && L.kind[k] === LINK.radial && L.target[k] === 1 ? k : -1;
  }
  function routeSignal(N, k, from, bias) {
    if (k < 0) return 0;
    const adj = N.pulseAdj, S = N.signals;
    adj.start.fill(0, 0, from + 1);
    adj.start.fill(1, from + 1);
    adj.list[0] = k;
    N.pulseOpt.bias = bias;
    const last = S.last[from];
    S.last[from] = -Infinity;
    const fired = fire(S, N.links, adj, from, 1, N.pulseOpt, N.simT, N.random);
    S.last[from] = last;
    return fired;
  }
  function fireReturn(N, M, band) {
    for (let j = 0; j < 2; j++) {
      const from = M.scaffold.routeTo[2 * band + j];
      const slot = routeSlot(N, from);
      if (slot >= 0 && N.route[slot] && routeSignal(N, slot, from, BIAS.inward)) return true;
    }
    return false;
  }
  function returnPulse(N, M, band) {
    if (band < 0 || band >= M.scaffold.B || M.form === "sleep" || N.signals.count >= N.signals.cap) return;
    N.returnBand = fireReturn(N, M, band) ? -1 : band;
  }
  function breakBand(N, M, band) {
    const s = M.scaffold;
    if (band < 0 || band >= s.B) return;
    N.breakMask.fill(0);
    for (let j = s.bandStart[band]; j < s.bandStart[band + 1]; j++) N.breakMask[s.order[j]] = 1;
    breakLinks(N.links, N.breakMask, 0.05);
  }
  function fireSpontaneous(N, rate, dt) {
    const { signals: S, links: L, adj, signalOpt: opt, random } = N;
    const credit = S.acc + rate * dt;
    const due = Math.floor(credit + 1e-9);
    S.acc = Math.max(0, credit - due);
    if (due === 0 || S.count >= S.cap) return;
    let count = 0;
    for (let i = 0; i < L.n; i++) if (adj.start[i] < adj.start[i + 1]) N.source[count++] = i;
    if (count === 0) return;
    for (let i = due - 1; i >= 0 && S.count < S.cap; i--) {
      const node = N.source[Math.floor(random() * count)];
      fire(S, L, adj, node, 1, opt, N.simT - (i + S.acc) / rate, random);
    }
  }
  function stepFiring(N, M, B, form, dt, o, band) {
    const { signals: S, links: L, signalOpt: opt, adj, simT, random } = N;
    const rule = FORMS[form].signals, cascade = rule.kind === "cascade";
    opt.p = cascade ? rule.p : 0;
    opt.children = cascade && !o.suppressSignals;
    opt.m = cascade ? rule.m : 1;
    opt.hop = cascade ? rule.hops : 0;
    opt.speed = cascade ? rule.speed : 1;
    opt.bias = rule.kind === "onset" ? BIAS.inward : cascade && rule.direction === "outward" ? BIAS.outward : BIAS.none;
    opt.bridgeTake = cascade ? rule.bridgeChance : void 0;
    stepSignals(S, L, adj, B.p, B.e, B.eTau, simT, dt, random, opt);
    if (form !== N.form) S.acc = form === "think" ? 1 : 0;
    const scale = rateScale(M.geo.spec);
    if (N.returnBand !== band) N.returnBand = -1;
    if (!o.suppressSignals && N.returnBand >= 0 && (S.count >= S.cap || fireReturn(N, M, N.returnBand))) {
      N.returnBand = -1;
    }
    const paused = o.suppressSignals || o.sinceMorph < 0.2 && form !== "think";
    const trainBand = rule.kind === "trains" && M.toolOpen && !paused ? band : -1;
    if (trainBand !== N.routeBand) {
      N.routeBand = trainBand;
      N.routeAt = simT;
    }
    if (rule.kind === "trains" && trainBand >= 0 && simT + 1e-9 >= N.routeAt) {
      for (let j = 0; j < 2; j++) {
        const to = M.scaffold.routeTo[2 * trainBand + j];
        routeSignal(N, routeSlot(N, to), N.coreHub, BIAS.routes);
      }
      N.routeAt = Math.max(N.routeAt, simT - dt) + rule.intervalS / scale;
    } else if (!paused && (cascade || rule.kind === "onset")) {
      fireSpontaneous(N, rule.rate * scale, dt);
    }
  }
  function stepNetwork(N, M, B, form, simT, dt, o) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    const { geo } = M, L = N.links, spec = FORMS[form];
    N.simT = simT;
    N.adj.pos = N.pulseAdj.pos = B.p;
    beginFrame(L);
    classify(N, M, B, form, simT, o.presence);
    const rate = (o.rate ?? spec.linkRate) * rateScale(geo.spec);
    const band = wantRoutes(N, M, simT);
    wantClusters(N, M, B.p, simT);
    wantSpokes(N, geo, simT);
    const priority = L.qSize, working = N.current.includes(WORK);
    if (working) wantScaffold(N, M);
    for (let i = 0; i < geo.shell; i++) {
      const c = N.current[i], rule = FORMS[FORM_LIST[c]]?.links;
      if (c === LISTEN && N.ring[i] >= 0) wantRings(N, geo, i);
      else if (N.group[i] >= 0 && rule) {
        const k = rule.kind === "nearest" || rule.kind === "clusters" ? rule.k : rule.kind === "scaffold" ? rule.unbuilt.k : 3;
        const reach = rule.kind === "nearest" ? rule.reach ?? 1.7 : c === THINK ? Infinity : 1.7;
        wantNearest(L, B.p, i, i + 1, k, geo.spacing * reach, LINK.structure, N.group);
      }
    }
    prepareQueue(N);
    if (working || N.current.includes(THINK)) {
      const budget = Math.max(priority, Math.max(1, Math.floor(rate * STRUCTURE_QUEUE_S)));
      while (L.qSize > budget) L.queued[L.fifo[(L.qHead + --L.qSize) % L.cap]] = 0;
    }
    const started = L.started;
    const fadeIn = o.fadeIn ?? spec.fadeIn;
    stepLinks(L, B.p, dt, rate, fadeIn, spec.fadeOut);
    L.acc = Math.min(L.acc, 1 - Number.EPSILON);
    const firstNew = L.count - (L.started - started);
    const looseFade = (1 - LOOSE_STRENGTH) * (1 - Math.exp(-dt / Math.max(fadeIn, 1e-4)));
    for (let i = 0; i < L.count; i++) {
      const a = L.a[i], b = L.b[i];
      if (i < firstNew && L.target[i] && L.kind[i] === LINK.structure && N.group[a] === WORK && N.group[b] === WORK) {
        L.s[i] = Math.max(0, L.s[i] - looseFade);
      }
      if (o.startEnergy && (i >= firstNew || L.target[i] && (M.wakeReleased[a] || M.wakeReleased[b]))) raiseLink(L, i, o.startEnergy, 0.3);
    }
    adjacency(L, LINK_MIN2 - Number.EPSILON, N.adj.start, N.adj.list);
    N.route.fill(0);
    if (band >= 0) for (let j = 0; j < 2; j++) {
      const k = routeSlot(N, M.scaffold.routeTo[2 * band + j]);
      if (k >= 0) N.route[k] = 1;
    }
    stepFiring(N, M, B, form, dt, o, band);
    N.form = form;
  }

  // src/components/agent/orb-overlays.ts
  var TAU3 = 2 * Math.PI;
  var WAKE_S2 = 1.2;
  var WAVE_S = 0.38;
  var ECHO_S = 0.55;
  var ERROR_FADE_S = 0.3;
  var ERROR_CAP = Math.cos(70 * Math.PI / 180);
  var WAVE_SLOTS = 3;
  var createOverlays = (nodes, rings) => ({
    wakeAt: -Infinity,
    echoAt: -Infinity,
    wakeShot: false,
    // Failure deadlines are performance-clock milliseconds, independent of a paused simulation.
    errorAt: -Infinity,
    errorUntil: -Infinity,
    pressAt: -Infinity,
    wakePressAt: -Infinity,
    pressX: 0,
    pressY: 0,
    hover: 0,
    x: 0,
    y: 0,
    axis: 0,
    scale: 1,
    scaleV: 0,
    release: new Float64Array(nodes),
    mask: new Uint8Array(nodes),
    iris: new Float64Array(rings),
    ringAt: new Float64Array(rings * WAVE_SLOTS).fill(Infinity),
    ringPower: new Float32Array(rings * WAVE_SLOTS),
    ringDue: new Float32Array(rings),
    scratch: new Float64Array(3),
    dir: new Float64Array(3),
    shots: { m: 1, hop: 0, speed: 1, bias: 0, shell: 0 }
  });
  var clamp2 = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
  var ease = (from, to, dt, tau) => from + (to - from) * -Math.expm1(-dt / tau);
  function clearError(O, N) {
    O.errorAt = O.errorUntil = -Infinity;
    clearBlock(N.links);
  }
  function beginWake(O, B, N, t, press, asleep) {
    clearError(O, N);
    if (!asleep) {
      O.echoAt = t;
      for (let i = 0; i < B.n; i++) raiseE(B, i, 0.6 * Math.max(0, B.view[3 * i + 2]), 0.22);
      return;
    }
    O.wakeAt = t;
    O.wakeShot = true;
    O.wakePressAt = press?.at ?? -Infinity;
    const x = press?.x ?? 0, y = press?.y ?? 0;
    const k = Math.max(1, Math.hypot(x, y));
    const nx = x / k, ny = y / k, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    for (let i = 0; i < B.n; i++) {
      const j = 3 * i;
      toView(B, B.p[j], B.p[j + 1], B.p[j + 2], O.scratch);
      const px = O.scratch[0], py = O.scratch[1], pz = O.scratch[2];
      const len = Math.hypot(px, py, pz) || 1;
      const angle = Math.acos(clamp2((px * nx + py * ny + pz * nz) / len, -1, 1));
      O.release[i] = t + WAVE_S * (angle / Math.PI) ** 0.85;
    }
  }
  function holdErrorRegion(O, B, N, recoil) {
    const x = O.dir[0], y = O.dir[1], z = O.dir[2];
    O.mask.fill(0);
    for (let i = 0; i < B.n; i++) {
      const j = 3 * i;
      const px = B.p[j], py = B.p[j + 1], pz = B.p[j + 2], len = Math.hypot(px, py, pz) || 1;
      const dot2 = (px * x + py * y + pz * z) / len;
      if (dot2 < ERROR_CAP) continue;
      O.mask[i] = 1;
      if (recoil) {
        const dx = px * dot2 / len - x, dy = py * dot2 / len - y, dz = pz * dot2 / len - z;
        const gain = 0.5 / (Math.hypot(dx, dy, dz) || 1);
        impulse(B, i, gain * dx, gain * dy, gain * dz);
      }
    }
    breakLinks(N.links, O.mask, 0.05);
    setBlock(N.links, O.mask);
  }
  function beginError(O, B, M, N, t, at, holdMs) {
    O.errorAt = at;
    O.errorUntil = at + holdMs;
    const y = 2 * N.random() - 1, a = TAU3 * N.random(), r = Math.sqrt(1 - y * y);
    O.dir[0] = r * Math.cos(a);
    O.dir[1] = y;
    O.dir[2] = r * Math.sin(a);
    holdErrorRegion(O, B, N, true);
    if (M.form === "work") {
      breakBand(N, M, M.toolBand);
      toolFail(M, t);
    }
    fizzle(N.signals);
  }
  function fireOnset(O, B, N, node, strength, fan, bias, t) {
    const o = O.shots;
    o.shell = B.shell;
    o.m = fan;
    o.bias = bias;
    o.hop = bias === BIAS.outward ? 4 : 2;
    o.speed = bias === BIAS.outward ? 1.25 : 1;
    return fire(N.signals, N.links, N.adj, node, strength, o, t, N.random);
  }
  function stepOverlays(O, B, M, N, form, v, p, press, now, t, dt, quietPose = false) {
    const asleep = form === "sleep", listener = form === "idle" || form === "listen";
    const noFire = asleep || quietPose || now < O.errorUntil;
    const wake = !asleep && t - O.wakeAt < WAKE_S2;
    const hit = !asleep && !quietPose && press && now - press.at <= PRESS_MS && press.at >= 0 && press.at !== O.wakePressAt;
    const freshPress = hit && press.at !== O.pressAt;
    if (freshPress) {
      O.pressAt = press.at;
      O.pressX = press.x;
      O.pressY = press.y;
    }
    const ripple = now - O.pressAt;
    const hover = !asleep && !quietPose && p;
    O.hover = asleep ? 0 : ease(O.hover, hover ? 1 : 0, dt, 0.12);
    if (hover) {
      O.x = ease(O.x, p.x, dt, 0.06);
      O.y = ease(O.y, p.y, dt, 0.06);
    }
    B.tiltYaw = clamp2(O.x, -1, 1) * 0.3 * O.hover;
    B.tiltPitch = -clamp2(O.y, -1, 1) * 0.22 * O.hover;
    const sinceError = Math.max(0, now - O.errorAt) / 1e3;
    const targetScale = (listener ? 1 + (FORMS.listen.ampScale ?? 0) * v.amp : 1) * (sinceError < 0.15 ? 0.96 : 1);
    O.scaleV += ((targetScale - O.scale) * 64 - 8 * O.scaleV) * dt;
    O.scale += O.scaleV * dt;
    B.scale = O.scale;
    if (sinceError < 0.45) B.shakeX = 0.02 * Math.sin(TAU3 * 7 * sinceError) * Math.exp(-sinceError / 0.15);
    O.axis += (0.15 + 0.06 * v.rate) * dt;
    const ax = Math.cos(O.axis), ay = Math.sin(O.axis);
    const axisX = 0.45 * ax, axisY = 0.45 * ay, axisZ = Math.sqrt(1 - 0.45 ** 2);
    const mode2 = (form === "speak" ? 1 : form === "think" ? 0.4 : form === "work" ? 0.2 : 0) * 0.085 * v.amp ** 0.8;
    const K = O.iris.length, brightRing = Math.round((1 - v.tone) * (K - 1));
    if (listener) {
      for (let k = 0; k < K; k++) {
        O.iris[k] += (k % 2 === 0 ? 1 : -1) * (0.1 + 0.04 * v.rate) * v.presence * dt;
        const from = k * WAVE_SLOTS, to = from + WAVE_SLOTS;
        let strength = 0, free = -1;
        for (let j = from; j < to; j++) {
          if (t >= O.ringAt[j]) {
            strength = Math.max(strength, O.ringPower[j]);
            O.ringAt[j] = Infinity;
          }
          if (O.ringAt[j] === Infinity) free = j;
        }
        O.ringDue[k] = strength;
        if (v.onset > 0 && free >= 0) {
          if (k === K - 1) O.ringDue[k] = Math.max(strength, v.onset);
          else {
            O.ringAt[free] = t + (K - 1 - k) * 0.065;
            O.ringPower[free] = v.onset;
          }
        }
      }
    } else {
      O.ringAt.fill(Infinity);
    }
    let fired = 0, pressed = 0;
    for (let i = 0; i < B.n; i++) {
      const j = 3 * i, isShell = i < B.shell;
      const x = B.p[j], y = B.p[j + 1], z = B.p[j + 2], r = Math.hypot(x, y, z) || 1;
      toView(B, x, y, z, O.scratch);
      const vx = O.scratch[0], vy = O.scratch[1], vz = O.scratch[2];
      if (wake && M.wakeReleased[i]) {
        impulse(B, i, 0.9 * x / r, 0.9 * y / r, 0.9 * z / r);
        raiseE(B, i, 1, 0.35);
      }
      const sinceRelease = t - O.release[i];
      if (wake && sinceRelease >= 0) B.off[i] += 0.035 * Math.sin(TAU3 * sinceRelease / 0.26) * Math.exp(-sinceRelease / 0.3);
      const echo = t - O.echoAt - 0.16 * (1 - vz / r);
      if (!asleep && echo >= 0 && echo < ECHO_S) B.off[i] += 0.02 * Math.sin(TAU3 * echo / 0.26) * Math.exp(-echo / 0.18);
      if (mode2 > 0 && isShell) {
        const angle = Math.acos(clamp2((x * axisX + y * axisY + z * axisZ) / r, -1, 1));
        const phi = Math.atan2(-axisZ * (ax * x + ay * y) + 0.45 * z, ax * y - ay * x);
        B.off[i] += mode2 * modeShape(angle, phi, v.tone);
        if (form === "speak" && v.onset > 0 && vz > 0) {
          const kick = 0.4 * v.onset * vz / (r * r);
          if (!quietPose) impulse(B, i, kick * x, kick * y, kick * z);
        }
      }
      if (mode2 > 0 && !isShell) {
        raiseE(B, i, v.amp, 0.22);
        B.off[i] += r * 0.3 * v.amp;
      }
      if (listener && isShell && vz > 0 && v.presence > 0) {
        B.lean[j + 2] += 0.05 * v.amp * vz / r;
        const ring = N.ring[i] ?? -1;
        if (ring >= 0 && FORM_LIST[N.current[i]] === "listen") {
          if (ring === brightRing) raiseE(B, i, 0.25 * v.presence, 0.22);
          const wave = O.ringDue[ring];
          if (wave > 0) {
            raiseE(B, i, 0.6 * wave, 0.22);
            if (!noFire && fired < 3 && ring === K - 1) fired += fireOnset(O, B, N, i, wave, 3 - fired, BIAS.inward, t);
          }
        }
      }
      if (O.hover > 1e-3) {
        const dx = O.x - vx, dy = O.y - vy;
        const distance23 = dx * dx + dy * dy;
        const falloff = O.hover * clamp2(1 - distance23 / (0.35 * 0.35));
        raiseE(B, i, 0.5 * falloff, 0.22);
        B.lean[j] += 0.08 * falloff * dx / 0.35;
        B.lean[j + 1] += 0.08 * falloff * dy / 0.35;
      }
      if (!asleep && ripple >= 0 && ripple < PRESS_MS) {
        const distance = Math.hypot(vx - O.pressX, vy - O.pressY), age = ripple / 1e3;
        const wave = (distance - 2 * age) / 0.22;
        B.off[i] += 0.05 * Math.exp(-wave * wave) * (1 - ripple / PRESS_MS);
        if (freshPress && distance < 0.3 && pressed < 4) {
          raiseE(B, i, 1, 0.22);
          if (!noFire) fireOnset(O, B, N, i, 1, 1, BIAS.none, t);
          pressed++;
        }
      }
    }
    if (!noFire && form === "speak" && v.onset > 0) fireOnset(O, B, N, N.coreHub, Math.min(1, 0.5 + v.amp), 3, BIAS.outward, t);
    if (!noFire && wake && O.wakeShot && t >= O.wakeAt + WAVE_S) {
      O.wakeShot = false;
      fireOnset(O, B, N, N.coreHub, 0.8, 2, BIAS.outward, t);
    }
    return sinceError < ERROR_FADE_S ? 1 - 0.3 * Math.sin(Math.PI * sinceError / ERROR_FADE_S) : 1;
  }

  // src/components/agent/orb-paint.ts
  var RIM_LIMIT = MAX_R * (1 - 2 ** -23);
  var TAU4 = 2 * Math.PI;
  var ELEVATION = 50 * Math.PI / 180;
  var HALF_Z = Math.sqrt((1 + Math.sin(ELEVATION)) / 2);
  var HALF_XY = Math.sqrt(1 - HALF_Z * HALF_Z);
  var GLINT_INK = 0.55;
  var MAX_TIER = TIERS[TIERS.length - 1];
  var placedOf = (n) => ({
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    r: new Float32Array(n),
    a: new Float32Array(n)
  });
  var rgba = (rgb, alpha) => `rgba(${rgb},${alpha})`;
  function buckets(size, steps, rgb, peak = 1) {
    return {
      steps,
      shades: Array.from({ length: steps + 1 }, (_, i) => rgba(rgb, peak * i / steps)),
      shade: new Uint8Array(size),
      counts: new Uint16Array(steps + 2),
      order: new Uint16Array(size)
    };
  }
  function createPaint({ tone, rim = false }) {
    const white = "255,255,255";
    const rgb = tone === "white" ? white : "29,29,31";
    return {
      rim,
      rimInk: rgba(white, 0.9),
      haloInk: rgba(white, 0.16),
      nodes: buckets(MAX_TIER.n, 12, rgb),
      links: buckets(4 * MAX_TIER.n, 16, rgb),
      glints: buckets(4 * MAX_TIER.n, 4, rgb, GLINT_INK),
      streaks: [rgba(rgb, 1), rgba(rgb, 0.55), rgba(rgb, 0.22)],
      fog: new Float32Array(MAX_TIER.n),
      signalHead: new Float32Array(6),
      streak: new Float32Array(2 * MAX_TIER.signals)
    };
  }
  function sort({ steps, shade, counts, order }, n) {
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[shade[i] + 1]++;
    for (let b = 1; b <= steps + 1; b++) counts[b] += counts[b - 1];
    for (let i = 0; i < n; i++) order[counts[shade[i]]++] = i;
  }
  function strokeLinks(ctx, cx, cy, f, bucket) {
    const { counts, order, shades, steps } = bucket;
    const { links, placed, R } = f;
    sort(bucket, links.count);
    for (let b = 1; b <= steps; b++) {
      if (counts[b] === counts[b - 1]) continue;
      ctx.beginPath();
      for (let k = counts[b - 1]; k < counts[b]; k++) {
        const i = order[k], a = links.a[i], end = links.b[i];
        ctx.moveTo(cx + R * placed.x[a], cy + R * placed.y[a]);
        ctx.lineTo(cx + R * placed.x[end], cy + R * placed.y[end]);
      }
      ctx.strokeStyle = shades[b];
      ctx.stroke();
    }
  }
  function dot(ctx, cx, cy, f, i, pad) {
    const { R, placed } = f;
    const x = R * placed.x[i], y = R * placed.y[i], r = placed.r[i] + pad;
    const horizontal = Math.abs(x) >= Math.abs(y);
    const dx = horizontal ? x > 0 ? -r : r : 0;
    const dy = horizontal ? 0 : y > 0 ? -r : r;
    const start = horizontal ? dx < 0 ? Math.PI : 0 : dy < 0 ? -Math.PI / 2 : Math.PI / 2;
    ctx.moveTo(cx + x + dx, cy + y + dy);
    ctx.arc(cx + x, cy + y, r, start, start + TAU4);
  }
  function placeSignals(P, f) {
    const { body: { view }, placed, signals, spec } = f;
    const { streak, signalHead } = P;
    for (let i = 0; i < signals.count; i++) {
      const j = 2 * i;
      streak[j] = 0;
      const t = signals.x[i];
      if (signals.delay[i] > 0 || t <= 0) continue;
      const a = signals.from[i], b = signals.to[i];
      const len = Math.hypot(placed.x[b] - placed.x[a], placed.y[b] - placed.y[a]);
      if (len === 0) continue;
      head(signals, i, view, signalHead);
      streak[j] = Math.min(1, t * (ORB_CAMERA - view[3 * b + 2]) / (ORB_CAMERA - signalHead[2]));
      streak[j + 1] = Math.min(1, spec.streak / (3 * len));
    }
  }
  function strokeSignals(P, ctx, cx, cy, f, step, style) {
    const { signals, placed, R } = f;
    let drawn = false;
    for (let i = 0; i < signals.count; i++) {
      const j = 2 * i;
      const to = P.streak[j] - step * P.streak[j + 1];
      if (to <= 0) continue;
      const from = Math.max(0, to - P.streak[j + 1]);
      if (!drawn) ctx.beginPath();
      drawn = true;
      const a = signals.from[i], b = signals.to[i];
      const x = cx + placed.x[a] * R, y = cy + placed.y[a] * R;
      const dx = (placed.x[b] - placed.x[a]) * R, dy = (placed.y[b] - placed.y[a]) * R;
      ctx.moveTo(x + from * dx, y + from * dy);
      ctx.lineTo(x + to * dx, y + to * dy);
    }
    if (drawn) {
      ctx.strokeStyle = style;
      ctx.stroke();
    }
  }
  function paintOrb(P, ctx, cx, cy, f) {
    const { R, dpr, spec, body, placed, links } = f;
    const { view, e, g, n, shell } = body;
    const alpha = f.fade * f.contrast;
    const base = nodeD(R) / 2 / 1.29;
    const floor = DOT_MIN_PX / dpr;
    placed.n = n;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      const z = view[j + 2], k = ORB_CAMERA / (ORB_CAMERA - z);
      const x = view[j] * k, y = view[j + 1] * k, r2 = x * x + y * y;
      const clip = r2 > RIM_LIMIT * RIM_LIMIT ? RIM_LIMIT / Math.sqrt(r2) : 1;
      const depth = Math.max(0, Math.min(1, (z + 1) / 2));
      const fog = 0.35 + 0.65 * depth ** 0.9;
      const a = (f.ink * (1 - g[i]) * (0.8 + 0.2 * e[i]) + 0.42 * g[i]) * fog;
      P.fog[i] = fog;
      P.nodes.shade[i] = Math.round(a * P.nodes.steps);
      placed.x[i] = x * clip;
      placed.y[i] = y * clip;
      placed.r[i] = Math.max(floor, base * k * (i < shell ? 1 : CORE_SIZE) * (1 + 0.6 * e[i]));
      placed.a[i] = a * alpha;
    }
    if (alpha <= 0 || R <= 0) return;
    const light = f.lightT * TAU4 / 23;
    const hx = HALF_XY * Math.cos(light), hy = HALF_XY * Math.sin(light);
    for (let i = 0; i < links.count; i++) {
      const a = links.a[i], b = links.b[i];
      const visibility = links.s[i] * links.ten[i];
      let glint = 0;
      if (f.glint > 0 && visibility > 0) {
        const j = 3 * a, k = 3 * b;
        const x = view[k] - view[j], y = view[k + 1] - view[j + 1], z = view[k + 2] - view[j + 2];
        const len2 = x * x + y * y + z * z;
        const along = x * hx + y * hy + z * HALF_Z;
        if (len2 > 0) glint = Math.max(0, 1 - along * along / len2) ** 60;
      }
      const sleepInk = 1 - 0.58 * Math.max(g[a], g[b]);
      const ink = spec.linkInk * sleepInk * KIND_FACTOR[links.kind[i]] * Math.min(P.fog[a], P.fog[b]);
      const aLink = Math.min(1, visibility * (ink + GLINT_INK * glint * f.glint + links.energy[i]));
      P.links.shade[i] = Math.round(aLink * P.links.steps);
      P.glints.shade[i] = glint > 0.35 ? Math.round(visibility * glint * P.glints.steps) : 0;
    }
    const lw = lineW(R), opacity = ctx.globalAlpha * alpha;
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (P.rim && n > 0) {
      ctx.beginPath();
      for (let i = 0; i < n; i++) dot(ctx, cx, cy, f, i, 1);
      ctx.fillStyle = P.rimInk;
      ctx.fill();
    }
    ctx.lineWidth = lw;
    strokeLinks(ctx, cx, cy, f, P.links);
    if (f.glint > 0) {
      ctx.lineWidth = 1.35 * lw;
      ctx.globalAlpha = opacity * f.glint;
      strokeLinks(ctx, cx, cy, f, P.glints);
      ctx.globalAlpha = opacity;
    }
    if (f.signals.count > 0) {
      placeSignals(P, f);
      if (P.rim) {
        ctx.lineWidth = 5 * lw;
        strokeSignals(P, ctx, cx, cy, f, 0, P.haloInk);
      }
      ctx.lineWidth = Math.max(1.6 / dpr, 1.9 * lw);
      for (let step = 2; step >= 0; step--) strokeSignals(P, ctx, cx, cy, f, step, P.streaks[step]);
    }
    const { counts, order, shades, steps } = P.nodes;
    sort(P.nodes, n);
    for (let b = 1; b <= steps; b++) {
      if (counts[b] === counts[b - 1]) continue;
      ctx.beginPath();
      for (let k = counts[b - 1]; k < counts[b]; k++) dot(ctx, cx, cy, f, order[k], 0);
      ctx.fillStyle = shades[b];
      ctx.fill();
    }
    ctx.restore();
  }

  // src/components/agent/orb-voice.ts
  var ONSET_FAST_S = 0.012;
  var ONSET_SLOW_S = 0.12;
  var ONSET_DIFF = 0.07;
  var ONSET_FLOOR = 0.1;
  var ONSET_GAP_S = 0.11;
  var ONSET_SPAN = 0.25;
  var RATE_TAU_S = 1.5;
  var RATE_MAX = 8;
  var TONE_BANDS = 12;
  var TONE_MIN_SUM = 0.3;
  var TONE_TAU_S = 0.15;
  var PRESENCE_AMP = 0.06;
  var PRESENCE_ATTACK_S = 0.12;
  var PRESENCE_RELEASE_S = 0.9;
  var MAX_DT_S2 = 0.1;
  function createVoice() {
    const ax = new Float32Array(1);
    const av = new Float32Array(1);
    const f = { amp: 0, presence: 0, rate: 0, tone: 0.5, hasTone: false, onset: 0, sinceOnset: Infinity };
    let fast = 0;
    let slow = 0;
    let r = 0;
    let armed = true;
    function reset() {
      ax[0] = 0;
      av[0] = 0;
      fast = slow = r = 0;
      armed = true;
      f.amp = f.presence = f.rate = f.onset = 0;
      f.tone = 0.5;
      f.hasTone = false;
      f.sinceOnset = Infinity;
    }
    function step(level, bands, dt) {
      f.onset = 0;
      if (!(dt > 0)) return f;
      if (dt > MAX_DT_S2) dt = MAX_DT_S2;
      const l = Number.isFinite(level) && level > 0 ? Math.min(1, level) : 0;
      springTo(ax, av, 0, l, dt, ATTACK_W, RELEASE_W);
      f.amp = ax[0];
      fast += (l - fast) * (1 - Math.exp(-dt / ONSET_FAST_S));
      slow += (l - slow) * (1 - Math.exp(-dt / ONSET_SLOW_S));
      f.sinceOnset += dt;
      r -= r * dt / RATE_TAU_S;
      const d = fast - slow;
      if (d < ONSET_DIFF) armed = true;
      if (armed && d > ONSET_DIFF && fast > ONSET_FLOOR && f.sinceOnset >= ONSET_GAP_S) {
        armed = false;
        f.onset = Math.min(1, Math.max(0.3, d / ONSET_SPAN));
        f.sinceOnset = 0;
        r += 1 / RATE_TAU_S;
      }
      f.rate = Math.min(RATE_MAX, r);
      let sum = 0;
      let weighted = 0;
      const n = bands ? Math.min(TONE_BANDS, bands.length) : 0;
      for (let i = 0; i < n; i++) {
        const b = bands[i];
        const v = b > 0 ? b < 1 ? b : 1 : 0;
        sum += v;
        weighted += v * i;
      }
      f.hasTone = sum > TONE_MIN_SUM;
      const toneTarget = f.hasTone ? weighted / sum / (TONE_BANDS - 1) : 0.5;
      f.tone += (toneTarget - f.tone) * (1 - Math.exp(-dt / TONE_TAU_S));
      const target = f.amp > PRESENCE_AMP ? 1 : 0;
      f.presence += (target - f.presence) * (1 - Math.exp(-dt / (target ? PRESENCE_ATTACK_S : PRESENCE_RELEASE_S)));
      return f;
    }
    return { f, step, reset };
  }

  // src/components/agent/orb-canvas.ts
  var H = 1 / 120;
  var MAX_STEP_S = 0.1;
  var CROSSFADE_MS = 200;
  var ERROR_RECOVERY_MS = 2100;
  var ECHO_MS = 550;
  var TRAVEL = 0.0299999;
  var WAKE_TRAVEL = 0.0599999;
  var POSE_TURN = 0.6;
  var mix = (x, to) => x + (to - x) * (1 - Math.exp(-H / 0.18));
  function frameDelay(form, motion2, reduced) {
    if (reduced) return motion2 > 0 ? 0 : null;
    return form === "sleep" && motion2 < 0.01 ? ASLEEP_MS : 0;
  }
  function sleepMotion(velocity) {
    let peak = 0;
    for (let j = 0; j < velocity.length; j += 3) {
      const x = velocity[j], y = velocity[j + 1], z = velocity[j + 2];
      peak = Math.max(peak, x * x + y * y + z * z);
    }
    return Math.sqrt(peak) * ASLEEP_MS / 1e3;
  }
  function scene(R, dpr, seed) {
    const spec = tierOf(R);
    const geo = geometry(spec, seed);
    const body = createBody(geo.n, geo.shell);
    const morph = createMorph(geo, seed);
    const network = createNetwork(geo, seed);
    const overlays = createOverlays(geo.n, spec.rings);
    const frame = {
      R,
      dpr,
      spec,
      body,
      links: network.links,
      signals: network.signals,
      ink: 1,
      glint: 0,
      lightT: 0,
      fade: 1,
      contrast: 1,
      placed: placedOf(geo.n)
    };
    return { body, morph, network, overlays, frame };
  }
  function createOrb({ tone, rim = false, seed = 7 }) {
    const painter = createPaint({ tone, rim });
    const voice = createVoice();
    const poseVoice = { amp: 0, presence: 0, tone: 0.5, rate: 0, onset: 0, hasTone: false, sinceOnset: Infinity };
    const latch = { work: false };
    const stats = {
      form: "sleep",
      presence: 0,
      amp: 0,
      rate: 0,
      tone: 0.5,
      nodes: 0,
      links: 0,
      signals: 0,
      builtBands: 0,
      turn: 0,
      wake: false,
      error: false
    };
    const result = { motion: 0, form: "sleep", settled: true };
    const rules = { presence: 0, sinceMorph: 0, rate: null, fadeIn: null, startEnergy: null, suppressSignals: false };
    const formation = { presence: 0, iris: new Float64Array(0), thinkS: 0 };
    const wakeOverride = { release: new Float64Array(0), w: 11, z: 0.42 };
    let current = scene(0, 1, seed), previous = scene(0, 1, seed);
    let base = "sleep", posed = false, reduced = false;
    let lastStatus = null, checking = false;
    let lastNow = null, simT = 0, carry = 0, thinkAt = 0;
    let lastWake = -Infinity, wakeUntil = -Infinity, reducedVoiceAt = -Infinity;
    let lastWokeStamp = null, lastErrorStamp = null;
    let crossAt = -Infinity, crossMs = CROSSFADE_MS, dipAt = -Infinity, handoffBands = 0;
    function primeLinks(s, form, presence) {
      const { network, morph, body } = s;
      const started = network.links.started;
      network.signals.count = 0;
      rules.presence = presence;
      rules.suppressSignals = true;
      rules.sinceMorph = 1;
      rules.rate = 5e3;
      rules.fadeIn = 0.03;
      rules.startEnergy = null;
      for (let i = 0; i < 7; i++) stepNetwork(network, morph, body, form, body.simT, 0.1, rules);
      network.links.started = started;
    }
    function pose(s, form, still, bands) {
      const { body, morph, frame, overlays, network } = s;
      if (still) body.turn = POSE_TURN;
      body.simT = still ? 0 : simT;
      if (form === "work") {
        morph.bandAt.fill(Infinity);
        const count = Math.min(bands, morph.scaffold.B);
        for (let i = 0; i < count; i++) morph.bandAt[i] = -Infinity;
        if (bands > 0) {
          morph.toolBand = (bands - 1) % morph.scaffold.B;
          morph.builtCount = bands;
          morph.toolOpen = checking;
        }
      }
      settle(morph, body, form);
      body.g.set(body.gTo);
      body.e.fill(0);
      frame.glint = FORMS[form].glint;
      frame.ink = FORMS[form].ink;
      frame.lightT = still ? 0 : simT;
      frame.fade = frame.contrast = 1;
      primeLinks(s, form, Number(form === "listen"));
      beginOffsets(body);
      poseVoice.presence = Number(form === "listen");
      poseVoice.amp = form === "listen" || form === "speak" ? 0.5 : 0;
      if (still) stepOverlays(overlays, body, morph, network, form, poseVoice, null, null, 0, 0, 0, true);
      projectBody(body);
    }
    function resize(size, dpr) {
      const R = Math.max(0, Number.isFinite(size) ? size : 0) * ORB_R;
      const density = Math.min(2, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
      if (current.frame.spec === tierOf(R)) {
        current.frame.R = R;
        current.frame.dpr = density;
        previous.frame.R = R;
        previous.frame.dpr = density;
        return;
      }
      const next = scene(R, density, seed);
      next.body.turn = current.body.turn;
      next.body.yaw = current.body.yaw;
      if (posed) {
        pose(next, stats.form, reduced, current.morph.builtCount);
        next.overlays.hover = current.overlays.hover;
        next.overlays.x = current.overlays.x;
        next.overlays.y = current.overlays.y;
        next.overlays.axis = current.overlays.axis;
        next.overlays.scale = current.overlays.scale;
        next.overlays.scaleV = current.overlays.scaleV;
        if (!reduced) {
          next.overlays.iris.set(current.overlays.iris.subarray(0, next.overlays.iris.length));
          next.overlays.errorAt = current.overlays.errorAt;
          next.overlays.errorUntil = current.overlays.errorUntil;
          next.overlays.dir.set(current.overlays.dir);
          next.frame.contrast = current.frame.contrast;
          if (lastNow !== null && lastNow < next.overlays.errorUntil) holdErrorRegion(next.overlays, next.body, next.network, false);
        }
      }
      current = next;
      previous = scene(R, density, seed);
      crossAt = -Infinity;
      publish(stats.form, 0);
    }
    function publish(form, motionScore) {
      const { body, morph, network, overlays } = current, { f } = voice;
      stats.form = result.form = form;
      stats.nodes = body.n;
      stats.links = network.links.count;
      stats.signals = network.signals.count;
      stats.builtBands = morph.builtCount;
      stats.turn = body.turn;
      stats.presence = reduced ? Number(form === "listen") : f.presence;
      stats.amp = reduced ? form === "listen" || form === "speak" ? 0.5 : 0 : f.amp;
      stats.rate = reduced ? 0 : f.rate;
      stats.tone = reduced ? 0.5 : f.tone;
      const now = lastNow ?? -Infinity;
      stats.wake = reduced ? Number.isFinite(crossAt) && crossMs === WAKE_FADE_MS : now < wakeUntil;
      stats.error = reduced ? Number.isFinite(dipAt) : now < overlays.errorUntil;
      result.motion = motionScore;
      result.settled = motionScore < 0.01;
      return result;
    }
    function reducedStep(form, now, bloom, echo, wakeAge, errorAge, initial) {
      if (initial || form !== stats.form || bloom || echo) {
        if (initial) {
          pose(current, form, true, Math.max(handoffBands, Number(checking)));
          if (bloom && wakeAge < WAKE_FADE_MS) {
            pose(previous, "sleep", true, 0);
            crossAt = now - wakeAge;
            crossMs = WAKE_FADE_MS;
          }
        } else {
          const source = current;
          current = previous;
          previous = source;
          pose(current, form, true, Number(form === "work"));
          crossAt = now;
          crossMs = bloom || echo ? WAKE_FADE_MS : CROSSFADE_MS;
        }
        if (bloom || echo) dipAt = -Infinity;
      }
      if (errorAge < WAKE_FADE_MS) dipAt = now - errorAge;
      const fade = Math.max(0, Math.min(1, (now - crossAt) / crossMs));
      const dip = Math.max(0, Math.min(1, (now - dipAt) / WAKE_FADE_MS));
      if (fade === 1) crossAt = -Infinity;
      if (dip === 1) dipAt = -Infinity;
      current.frame.fade = fade;
      current.frame.contrast = 1 - 0.3 * Math.sin(Math.PI * dip);
      previous.frame.fade = 1 - fade;
      return publish(form, Number(fade < 1 || dip < 1));
    }
    function simulate(i, now, replaying = false) {
      const { body, morph, network, overlays, frame } = current;
      simT += H;
      const awake = base !== "sleep";
      const v = voice.step(awake && !replaying ? i.level : 0, awake && !replaying ? i.bands : null, H);
      const form = base === "idle" && v.presence > 0.5 ? "listen" : base;
      formation.presence = base === "idle" ? v.presence : 0;
      formation.iris = overlays.iris;
      formation.thinkS = simT - thinkAt;
      stepMorph(morph, body, simT, H, formation);
      stepBody(body, H, FORMS[form].yaw);
      const held = now < overlays.errorUntil;
      const recovering = !held && now - overlays.errorAt < ERROR_RECOVERY_MS;
      const bloom = now < wakeUntil && simT - overlays.wakeAt < WAKE_S2;
      rules.presence = formation.presence;
      rules.sinceMorph = simT - morph.formAt;
      rules.rate = bloom ? 60 : recovering ? 20 : null;
      rules.fadeIn = bloom ? 0.14 : null;
      rules.startEnergy = bloom ? 0.5 : null;
      rules.suppressSignals = held;
      stepNetwork(network, morph, body, form, simT, H, rules);
      beginOffsets(body);
      const press = !replaying && i.press && now - i.press.at >= 0 ? i.press : null;
      frame.contrast = stepOverlays(overlays, body, morph, network, form, v, replaying ? null : i.pointer, press, now, simT, H);
      frame.ink = mix(frame.ink, FORMS[form].ink);
      frame.glint = mix(frame.glint, FORMS[form].glint);
      frame.lightT = simT;
      projectBody(body, bloom ? WAKE_TRAVEL : TRAVEL);
      return form;
    }
    function step(i, now, epoch) {
      if (!Number.isFinite(now)) return result;
      const initial = !posed || i.reduced !== reduced;
      const lastObserved = lastNow ?? now;
      const wallGap = Math.max(0, (now - lastObserved) / 1e3);
      const elapsed = Math.min(MAX_STEP_S, wallGap);
      lastNow = now;
      const nextForm = formOf(i.status, i.phase, latch);
      const tool = nextForm === "work" && i.phase === "checking";
      const toolChanged = tool !== checking;
      const newWake = i.wokeAt !== null && i.wokeAt !== lastWokeStamp && epoch >= i.wokeAt && epoch - i.wokeAt < WAKE_S2 * 1e3;
      const bloom = nextForm !== "sleep" && (lastStatus === "asleep" || lastStatus === null && newWake) && now - lastWake >= 400;
      const echo = nextForm !== "sleep" && newWake && !bloom && now - lastWake >= 400;
      const errorLimit = i.status === "speaking" ? 600 : 1400;
      const errorAge = i.errorAt !== null && i.errorAt !== lastErrorStamp && epoch >= i.errorAt ? epoch - i.errorAt : Infinity;
      const error = errorAge <= errorLimit;
      if (i.wokeAt !== null) lastWokeStamp = i.wokeAt;
      if (i.errorAt !== null) lastErrorStamp = i.errorAt;
      const wakeAge = initial && newWake && i.wokeAt !== null ? epoch - i.wokeAt : 0;
      if (bloom || echo) {
        lastWake = now - wakeAge;
        wakeUntil = lastWake + (bloom ? WAKE_S2 * 1e3 : ECHO_MS);
      }
      lastStatus = i.status;
      checking = tool;
      if (base !== nextForm && (nextForm === "think" || nextForm === "work")) thinkAt = simT;
      const changed = base !== nextForm;
      base = nextForm;
      posed = true;
      reduced = i.reduced;
      if (reduced) {
        if (initial) {
          voice.reset();
          carry = 0;
          reducedVoiceAt = -Infinity;
        }
        if (base !== "idle") reducedVoiceAt = -Infinity;
        else if (Number.isFinite(i.level) && i.level > PRESENCE_AMP) reducedVoiceAt = now;
        const form2 = base === "idle" && now - reducedVoiceAt < PRESENCE_RELEASE_S * 1e3 ? "listen" : base;
        return reducedStep(form2, now, bloom, echo, wakeAge, errorAge, initial);
      }
      const { body, morph, network, overlays, frame } = current;
      const animatedBloom = bloom && wakeAge < WAKE_S2 * 1e3 - WAKE_FADE_MS;
      if (initial) {
        voice.reset();
        carry = 0;
        crossAt = dipAt = -Infinity;
        pose(current, animatedBloom ? "sleep" : base, false, Math.max(handoffBands, Number(tool)));
        handoffBands = 0;
      }
      if (animatedBloom || echo) {
        const press = i.press && lastWake >= i.press.at && lastWake - i.press.at <= 300 ? i.press : null;
        beginWake(overlays, body, network, simT, press, animatedBloom);
      } else if (now >= wakeUntil && (Number.isFinite(overlays.wakeAt) || Number.isFinite(overlays.echoAt))) {
        overlays.wakeAt = overlays.echoAt = morph.wakeUntil = -Infinity;
        if (wallGap > MAX_STEP_S) {
          settle(morph, body, base);
          body.g.set(body.gTo);
          body.e.fill(0);
        }
      }
      if (base === "sleep") {
        overlays.wakeAt = overlays.echoAt = overlays.pressAt = wakeUntil = -Infinity;
        voice.reset();
      }
      if (changed || bloom) {
        wakeOverride.release = overlays.release;
        setForm(morph, body, base, simT, animatedBloom ? wakeOverride : null);
      }
      if (toolChanged && (!initial || animatedBloom)) {
        const band = toolEdge(morph, body, simT, tool);
        if (band >= 0) returnPulse(network, morph, band);
      }
      if (initial && animatedBloom && wakeAge > 0) {
        const count = Math.floor((wakeAge / 1e3 + 1e-9) / H);
        for (let j = 1; j <= count; j++) simulate(i, now - wakeAge + j * H * 1e3, true);
        carry = Math.max(0, wakeAge / 1e3 - count * H);
      }
      if (error) beginError(overlays, body, morph, network, simT, now - errorAge, errorLimit);
      if (now >= overlays.errorUntil && Number.isFinite(overlays.errorUntil) && (initial || lastObserved < overlays.errorUntil))
        clearBlock(network.links);
      let form = base === "idle" && voice.f.presence > 0.5 ? "listen" : base;
      const recoveryEnd = overlays.errorAt + ERROR_RECOVERY_MS;
      if (now >= recoveryEnd && Number.isFinite(overlays.errorAt)) {
        const missedRecovery = Math.min(recoveryEnd, now - elapsed * 1e3) - Math.max(lastObserved, overlays.errorUntil);
        overlays.errorAt = overlays.errorUntil = -Infinity;
        if (missedRecovery >= MAX_STEP_S * 1e3) {
          overlays.scale = 1;
          overlays.scaleV = 0;
          resetLinks(network.links);
          primeLinks(current, form, base === "idle" ? voice.f.presence : 0);
        }
      }
      carry += elapsed;
      for (let n = 0; n < 12 && carry + 1e-9 >= H; n++) {
        carry -= H;
        form = simulate(i, now - Math.max(0, carry) * 1e3);
      }
      frame.fade = 1;
      const moving = morph.formAt > 0 && simT - morph.formAt < 1.2 || now < wakeUntil || now < overlays.errorUntil;
      const displacement = form === "sleep" ? sleepMotion(body.v) : motion(body);
      return publish(form, Math.max(displacement, moving ? 1 : 0));
    }
    function paint(ctx, cx, cy) {
      if (reduced && previous.frame.fade > 0) paintOrb(painter, ctx, cx, cy, previous.frame);
      paintOrb(painter, ctx, cx, cy, current.frame);
    }
    return {
      resize,
      step,
      paint,
      restore({ turn, work, bands, wokeAt, errorAt, errorActive }) {
        if (posed) return;
        current.body.turn = turn;
        latch.work = work;
        handoffBands = bands;
        lastWokeStamp = wokeAt;
        lastErrorStamp = errorActive ? null : errorAt;
      },
      continuity() {
        return {
          turn: current.body.turn,
          work: latch.work,
          bands: current.morph.builtCount,
          wokeAt: lastWokeStamp,
          errorAt: lastErrorStamp,
          errorActive: stats.error
        };
      },
      get placed() {
        return current.frame.placed;
      },
      get stats() {
        return stats;
      }
    };
  }
  return __toCommonJS(desktop_orb_entry_exports);
})();
