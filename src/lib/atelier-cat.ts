import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildEar, clamp, drift, hitBox, rand, type Life, type LifeCtx } from "./atelier-life";

/**
 * The black cat.
 *
 * He used to be a capsule with four sticks and a ball on the
 * front. Every part was its own shape, so every joint was a seam;
 * the legs were single rods swinging like pendulums with the paws
 * three centimetres off the floor; and lying down splayed all four
 * of them out sideways while the tail stayed hanging in the air
 * where his rump had been. He was also, at night, a hole in the
 * floor.
 *
 * This is the way a game builds a creature instead.
 *
 * One continuous skin, modelled offline as a blend of forty-odd
 * soft shapes (tools/cat/black_cat.py) and skinned to a skeleton:
 * spine, neck, head, shoulder blades, two-jointed forelegs,
 * three-jointed hind legs with a proper hock, an eight-bone tail.
 * The file is about a hundred kilobytes and only arrives once the
 * room is up.
 *
 * His coat is the same shell fur the cat on the sill wears, but
 * drawn in one call: the shells are instances of the skin, so ten
 * layers of fur over the whole animal is one draw rather
 * than one per part. The strands lie back along his body the way
 * short fur does instead of standing straight out of it.
 *
 * And he walks on his feet. Each paw is planted and stays planted
 * while the body passes over it, then lifts and swings through —
 * placed by inverse kinematics, in the order a cat actually puts
 * them down (left hind, left fore, right hind, right fore). His
 * shoulder blades roll with each step. He turns the short way
 * round, sits down to look back at you if you watch him, and
 * sleeps in the sphinx pose on the rug with his tail wrapped
 * round him.
 */

const MODEL_URL = "/models/black-cat.bin";

/* ══════════════════════════════════════════════════════════════
   THE FILE
   ══════════════════════════════════════════════════════════════ */

type BoneRec = { name: string; parent: number; at: THREE.Vector3; tip: THREE.Vector3 };
type Site = { name: string; bone: number; at: THREE.Vector3; r: number };
export type CatModel = {
  geometry: THREE.BufferGeometry;
  bones: BoneRec[];
  sites: Map<string, Site>;
};

const ascii = (dv: DataView, o: number, n: number) => {
  let s = "";
  for (let i = 0; i < n; i++) {
    const c = dv.getUint8(o + i);
    if (c) s += String.fromCharCode(c);
  }
  return s;
};

/**
 * Read the binary the generator writes. Positions arrive as
 * sixteen-bit fractions of the bounding box, normals and the fur
 * direction as bytes, four bone influences per vertex as bytes.
 */
export function parseCatModel(buf: ArrayBuffer): CatModel {
  const dv = new DataView(buf);
  if (ascii(dv, 0, 4) !== "BCAT") throw new Error("not a cat file");
  let o = 4;
  const version = dv.getUint16(o, true);
  if (version !== 2) throw new Error(`cat file version ${version}`);
  const nb = dv.getUint16(o + 2, true);
  const nv = dv.getUint32(o + 4, true);
  const nt = dv.getUint32(o + 8, true);
  o += 12;
  const lo = [0, 1, 2].map((k) => dv.getFloat32(o + k * 4, true));
  const size = [0, 1, 2].map((k) => dv.getFloat32(o + 12 + k * 4, true));
  o += 24;

  const bones: BoneRec[] = [];
  for (let i = 0; i < nb; i++) {
    const name = ascii(dv, o, 8);
    const parent = dv.getInt16(o + 8, true);
    const f = (k: number) => dv.getFloat32(o + 12 + k * 4, true);
    bones.push({
      name,
      parent,
      at: new THREE.Vector3(f(0), f(1), f(2)),
      tip: new THREE.Vector3(f(3), f(4), f(5)),
    });
    o += 36;
  }
  const ns = dv.getUint16(o, true);
  o += 4;
  const sites = new Map<string, Site>();
  for (let i = 0; i < ns; i++) {
    const name = ascii(dv, o, 8);
    const bone = dv.getUint16(o + 8, true);
    const f = (k: number) => dv.getFloat32(o + 12 + k * 4, true);
    sites.set(name, { name, bone, at: new THREE.Vector3(f(0), f(1), f(2)), r: f(3) });
    o += 28;
  }

  const q = new Uint16Array(buf, o, nv * 3);
  o += nv * 6;
  o = (o + 3) & ~3;
  const pos = new Float32Array(nv * 3);
  for (let i = 0; i < nv * 3; i++) {
    const k = i % 3;
    pos[i] = lo[k] + (q[i] / 65535) * size[k];
  }
  const unpack3 = (src: Int8Array) => {
    const out = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      out[i * 3] = src[i * 4] / 127;
      out[i * 3 + 1] = src[i * 4 + 1] / 127;
      out[i * 3 + 2] = src[i * 4 + 2] / 127;
    }
    return out;
  };
  const nrm = unpack3(new Int8Array(buf, o, nv * 4));
  o += nv * 4;
  const comb = unpack3(new Int8Array(buf, o, nv * 4));
  o += nv * 4;
  const si = new Uint8Array(buf.slice(o, o + nv * 4));
  o += nv * 4;
  const sw = new Uint8Array(buf.slice(o, o + nv * 4));
  o += nv * 4;
  const index = new Uint16Array(buf.slice(o, o + nt * 6));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  geometry.setAttribute("comb", new THREE.BufferAttribute(comb, 3));
  geometry.setAttribute("skinIndex", new THREE.BufferAttribute(si, 4));
  geometry.setAttribute("skinWeight", new THREE.BufferAttribute(sw, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return { geometry, bones, sites };
}

/* ══════════════════════════════════════════════════════════════
   THE COAT
   ══════════════════════════════════════════════════════════════ */

type Coat = {
  shells: number;
  /** Height of the coat at the root, in metres. */
  length: number;
  /** How far the tips lie back along the body. */
  lie: number;
  droop: number;
  /** Strand cells per metre. */
  density: number;
  rootDark: number;
};

/**
 * Shell fur on a skinned body.
 *
 * The sill cat's coat is a dozen copies of each part, each pushed
 * out along its normals with holes punched through it, and each a
 * separate draw. Here the copies are instances of one skinned
 * mesh: the layer comes from the instance number, so the whole
 * coat is a single call however many shells it has.
 *
 * The push happens in the bind pose, before skinning, so a shell
 * point is carried by exactly the bones its root is — the coat
 * bends with the body rather than shearing off it. The strands
 * also lean back along `comb`, the direction short fur lies in,
 * which is what makes him sleek instead of fluffy, and the same
 * attribute carries a breath: his ribs rise and fall under the
 * coat.
 */
function coatMaterial(
  base: THREE.MeshPhysicalMaterial,
  shell: boolean,
  c: Coat,
  breath: { value: number },
  rim: { value: number },
): THREE.MeshPhysicalMaterial {
  const m = base.clone();
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uShell = { value: shell ? 1 : 0 };
    shader.uniforms.uFurCount = { value: c.shells };
    shader.uniforms.uFurLen = { value: c.length };
    shader.uniforms.uFurLie = { value: c.lie };
    shader.uniforms.uFurDroop = { value: c.droop };
    shader.uniforms.uFurDensity = { value: c.density };
    shader.uniforms.uFurRoot = { value: c.rootDark };
    shader.uniforms.uBreath = breath;
    shader.uniforms.uRim = rim;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
         uniform float uShell;
         uniform float uFurCount;
         uniform float uFurLen;
         uniform float uFurLie;
         uniform float uFurDroop;
         uniform float uBreath;
         attribute vec3 comb;
         varying float vFurL;
         varying vec3 vFurPos;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
         float furL = uShell * float(gl_InstanceID + 1) / uFurCount;
         vFurL = furL;
         vFurPos = position;
         /* The ribcage, as a soft box in the bind pose. */
         float rib = smoothstep(-0.11, -0.02, position.x) * (1.0 - smoothstep(0.09, 0.15, position.x))
                   * smoothstep(0.11, 0.17, position.y) * (1.0 - smoothstep(0.235, 0.265, position.y));
         transformed += normal * (uBreath * rib);
         transformed += normal * (furL * uFurLen) + comb * (furL * furL * uFurLie);`,
      )
      .replace(
        "#include <skinning_vertex>",
        `#include <skinning_vertex>
         // Gravity after skinning, so it is down whatever the pose.
         transformed.y -= furL * furL * uFurDroop;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
         uniform float uFurDensity;
         uniform float uFurRoot;
         uniform float uRim;
         varying float vFurL;
         varying vec3 vFurPos;
         float furHash(vec3 p) {
           p = fract(p * 0.1031);
           p += dot(p, p.zyx + 31.32);
           return fract((p.x + p.y) * p.z);
         }`,
      )
      .replace(
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
         float furTip = 0.0;
         if (vFurL > 0.0) {
           /* Same strands as the sill cat: an object-space lattice,
              turned off every axis so it never lines up with the
              body into rings. In the bind pose, so a strand stays
              rooted in the same patch of skin however he moves. */
           vec3 wp = vFurPos * uFurDensity;
           wp = vec3(
             dot(wp, vec3(0.862, 0.371, -0.345)),
             dot(wp, vec3(-0.308, 0.903, 0.301)),
             dot(wp, vec3(0.402, -0.219, 0.889))
           );
           vec3 id = floor(wp);
           float h = furHash(id);
           if (h < vFurL * 0.88) discard;
           vec3 f = fract(wp) - 0.5;
           f -= (vec3(furHash(id + 11.3), furHash(id + 5.7), furHash(id + 23.1)) - 0.5) * vFurL * 0.6;
           float r = 0.46 * (1.0 - vFurL * 0.8);
           if (dot(f, f) > r * r) discard;
           furTip = furHash(id + 3.3);
         }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
         diffuseColor.rgb *= mix(uFurRoot, 1.0, vFurL);
         /* Black fur goes faintly rust at the tips where the
            light has been at it. A shift in the black, not a
            colour added to it: added, even a little lifted a
            third of the strands to several times the brightness
            of the coat, and beside the fire he read as a pale,
            striped cat. */
         diffuseColor.rgb *= mix(vec3(1.0), vec3(1.3, 1.1, 0.92), vFurL * vFurL * step(0.7, furTip));`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
         /* The room's own sky light, caught along his edges.
            A black coat is seen by its outline — the glint
            of fur turned edge-on to the light — and in a dark
            room that outline is all there is of him. Driven
            by the ambient and sky light the room already has,
            so it is blue at night, warm at dusk and gone in
            the dark corners, not a glow of its own. */
         float rimF = pow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), 4.0);
         vec3 rimSky = irradiance + iblIrradiance * 0.5;
         /* Compressed, so it lifts him out of a dark room
            without turning him grey in a bright one. */
         rimSky = rimSky / (vec3(1.0) + rimSky * 5.0);
         reflectedLight.indirectSpecular += rimSky * uRim * rimF * mix(0.55, 1.0, vFurL);`,
      );
  };
  m.customProgramCacheKey = () => "atelier-cat-coat";
  return m;
}

/** The iris: amber, darker at the rim, fibres running out from the pupil. */
function irisTexture(): THREE.Texture {
  const W = 256;
  const H = 128;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  const r = rand(4417);
  g.fillStyle = "#1a1206";
  g.fillRect(0, 0, W, H);
  /* An equirectangular sphere: the front of the eye is the middle
     of the map, and a circle there is twice as wide in u as in v. */
  const cx = W / 2;
  const cy = H / 2;
  const R = H * 0.34;
  g.save();
  g.translate(cx, cy);
  g.scale(1, 1);
  const iris = g.createRadialGradient(0, 0, 0, 0, 0, R);
  iris.addColorStop(0, "#fff0a0");
  iris.addColorStop(0.3, "#f6c23a");
  iris.addColorStop(0.72, "#d68a12");
  iris.addColorStop(0.92, "#8a5208");
  iris.addColorStop(1, "#2a1a06");
  g.fillStyle = iris;
  g.beginPath();
  g.ellipse(0, 0, R, R, 0, 0, Math.PI * 2);
  g.fill();
  for (let i = 0; i < 180; i++) {
    const a = r() * Math.PI * 2;
    const r0 = R * (0.18 + r() * 0.2);
    const r1 = R * (0.6 + r() * 0.38);
    g.strokeStyle = r() < 0.5 ? `rgba(255,236,160,${0.1 + r() * 0.2})` : `rgba(120,60,6,${0.1 + r() * 0.25})`;
    g.lineWidth = 0.6 + r() * 1.1;
    g.beginPath();
    g.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    g.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    g.stroke();
  }
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/* ══════════════════════════════════════════════════════════════
   THE ROUTE
   ══════════════════════════════════════════════════════════════ */

type Route = {
  length: number;
  /** Position and facing at a distance along it. */
  at: (s: number, out: THREE.Vector3) => number;
};

/**
 * His round, with the corners taken as a cat takes them.
 *
 * The old walk went to a waypoint, snapped to face the next and
 * set off. Here each corner is cut by a short curve, so he leans
 * into a turn instead of pivoting on the spot. The cut is kept
 * small — a hand's width at most — because the route was laid
 * out around the furniture and a wide sweep would take him into
 * it.
 */
function buildRoute(points: THREE.Vector3[]): Route {
  const raw: THREE.Vector3[] = [points[0].clone()];
  for (let i = 1; i < points.length - 1; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const a = p0.clone().sub(p1);
    const b = p2.clone().sub(p1);
    const cut = Math.min(0.16, a.length() * 0.4, b.length() * 0.4);
    a.setLength(cut).add(p1);
    b.setLength(cut).add(p1);
    raw.push(a);
    for (let k = 1; k < 10; k++) {
      const u = k / 10;
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      raw.push(new THREE.Vector3(
        a.x * w0 + p1.x * w1 + b.x * w2,
        0,
        a.z * w0 + p1.z * w1 + b.z * w2,
      ));
    }
    raw.push(b);
  }
  raw.push(points[points.length - 1].clone());

  const cum = [0];
  for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + raw[i].distanceTo(raw[i - 1]));
  const length = cum[cum.length - 1];
  let hint = 0;
  const at = (s: number, out: THREE.Vector3) => {
    s = clamp(s, 0, length);
    if (cum[hint] > s) hint = 0;
    while (hint < cum.length - 2 && cum[hint + 1] < s) hint++;
    const seg = Math.max(1e-6, cum[hint + 1] - cum[hint]);
    const u = (s - cum[hint]) / seg;
    const a = raw[hint];
    const b = raw[hint + 1];
    out.set(a.x + (b.x - a.x) * u, 0, a.z + (b.z - a.z) * u);
    return Math.atan2(-(b.z - a.z), b.x - a.x);
  };
  return { length, at };
}

/** The shortest signed turn from a to b. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (x: number) => x * x * (3 - 2 * x);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/** Two-bone IK in a plane: world angles of both bones. */
function ik2(
  rx: number, ry: number, tx: number, ty: number,
  l1: number, l2: number, bend: number, out: [number, number],
) {
  const dx = tx - rx;
  const dy = ty - ry;
  const d = clamp(Math.hypot(dx, dy), Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.9995);
  const base = Math.atan2(dy, dx);
  const A = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  const a1 = base + bend * A;
  const jx = rx + Math.cos(a1) * l1;
  const jy = ry + Math.sin(a1) * l1;
  out[0] = a1;
  out[1] = Math.atan2(ty - jy, tx - jx);
}

/* ══════════════════════════════════════════════════════════════
   THE CAT
   ══════════════════════════════════════════════════════════════ */

// His pace, and how far one full cycle of all four feet carries him.
const SPEED = 0.26;
const STRIDE = 0.16;
// Share of each cycle a foot spends on the ground. Over half is a walk.
const DUTY = 0.64;
// Lateral sequence: left hind, left fore, right hind, right fore.
const LEG_PHASE: Record<string, number> = { hindL: 0, foreL: 0.25, hindR: 0.5, foreR: 0.75 };
// How far his body drops to lie down, so his belly is on the floor.
const LIE_DROP = 0.124;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
/* The tail at a walk: each segment's angle above the line of his
   back, rising from the root and hooking over at the tip. */
const TAIL_WALK = [0.62, 0.86, 1.04, 1.16, 1.27, 1.42, 1.68, 2.0];
/* Lying: straight down off the rump to the floor, then along
   the floor round his right side toward his front. */
const TAIL_LIE = [
  -0.3, -0.95, 0.1, -0.42, -0.82, 0.38, -0.25, -0.5, 0.83, 0.15, -0.05, 0.99,
  0.55, 0.0, 0.84, 0.85, 0.0, 0.52, 0.97, 0.0, 0.22, 1.0, 0.04, -0.02,
];
/* Sitting: down to the floor behind him and forward round his
   paws, the way a sitting cat tidies its tail. */
const TAIL_SIT = [
  -0.45, -0.88, 0.15, -0.35, -0.6, 0.72, 0.05, -0.2, 0.98, 0.5, 0.0, 0.87,
  0.84, 0.0, 0.54, 0.98, 0.0, 0.2, 1.0, 0.02, -0.08, 0.93, 0.05, -0.36,
];

export function buildBlackCat(
  path: THREE.Vector3[],
  keep: (x: { dispose: () => void }) => void,
  opts: { low?: boolean; url?: string } = {},
): Life {
  const group = new THREE.Group();
  const rig = new THREE.Group();
  // Hidden until the driver has his shaders ready; see `arrive`.
  rig.visible = false;
  group.add(rig);
  const hit = hitBox(0.44, 0.34, 0.26, "cat2", keep);
  hit.position.set(0, 0.17, 0);
  // Nothing to point at until he is here.
  hit.layers.set(31);
  group.add(hit);

  const coatSpec: Coat = {
    shells: opts.low ? 7 : 10,
    length: 0.0052,
    lie: 0.0042,
    droop: 0.0011,
    density: 520,
    rootDark: 0.42,
  };

  /* ── Everything that exists before the body arrives ─────── */
  const route = buildRoute(path);
  const r = rand(5150);
  type Mode = "walk" | "turn" | "settle" | "rest" | "rise" | "sit";
  let mode: Mode = "walk";
  let s = 0;
  let dir: 1 | -1 = 1;
  const where = new THREE.Vector3();
  let yaw = route.at(0, where);
  let turnTo = yaw;
  let speed = 0;
  let phase = 0;
  let gait = 0; // 0 standing .. 1 full stride
  let lie = 0;
  let sit = 0;
  let restLeft = 0;
  let watched = 0;
  let unwatched = 0;
  let blinkAt = 2;
  let blinkPhase = -1;
  let slowBlink = 0;
  let twitchAt = 3;
  let twitch = 0;
  let wanderAt = 0;
  let wanderYaw = 0;
  let wanderPitch = 0;
  let headYaw = 0;
  let headPitch = 0;
  let sleepy = 0;
  let poked = false;
  let lastYaw = yaw;
  const breath = { value: 0 };
  const rim = { value: 1.3 };

  /* ── The body, once it arrives ─────────────────────────── */
  type Body = {
    bone: Record<string, THREE.Bone>;
    bind: Record<string, { x: number; y: number; ang: number; len: number }>;
    /** Each tail bone's rest direction. */
    tailDir: THREE.Vector3[];
    site: Map<string, Site>;
    eyes: THREE.Mesh[];
    pupils: THREE.Mesh[];
    /** Hinges: upper then lower, left eye then right. */
    lids: THREE.Group[];
    ears: THREE.Group[];
  };
  let body: Body | null = null;

  const assemble = (m: CatModel) => {
    keep(m.geometry);
    const bones = m.bones.map((b) => {
      const bone = new THREE.Bone();
      bone.name = b.name;
      return bone;
    });
    m.bones.forEach((b, i) => {
      if (b.parent >= 0) {
        bones[b.parent].add(bones[i]);
        bones[i].position.copy(b.at).sub(m.bones[b.parent].at);
      } else {
        bones[i].position.copy(b.at);
      }
    });
    const bone: Record<string, THREE.Bone> = {};
    const bind: Body["bind"] = {};
    m.bones.forEach((b, i) => {
      bone[b.name] = bones[i];
      const dx = b.tip.x - b.at.x;
      const dy = b.tip.y - b.at.y;
      bind[b.name] = { x: b.at.x, y: b.at.y, ang: Math.atan2(dy, dx), len: Math.hypot(dx, dy) };
    });

    /* Black, but not flat black. The sheen lobe is what draws
       him in a dark room: real black fur reads because it is
       glossy and catches a rim off whatever light there is, so
       the edge of him lights up against the floor while the
       body stays black. */
    const base = new THREE.MeshPhysicalMaterial({
      color: 0x211e28,
      roughness: 0.5,
      metalness: 0,
      /* A fraction of glass. Measured in the room with him
         stopped beside the hearth: at full strength the gloss
         off the fire and the lanterns spread over his whole back
         and he read as a pale cat, not a black one catching
         light. The rim below draws his edges instead. */
      specularIntensity: 0.18,
      sheen: 0.4,
      sheenColor: new THREE.Color(0x3e3a4c),
      sheenRoughness: 0.36,
      envMapIntensity: 2.2,
    });
    keep(base);
    const skinMat = coatMaterial(base, false, coatSpec, breath, rim);
    const shellMat = coatMaterial(base, true, coatSpec, breath, rim);
    keep(skinMat);
    keep(shellMat);

    const skin = new THREE.SkinnedMesh(m.geometry, skinMat);
    skin.castShadow = true;
    skin.receiveShadow = true;
    skin.frustumCulled = false;
    skin.add(bones[0]);
    rig.add(skin);
    rig.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(bones);
    skin.bind(skeleton);
    keep(skeleton);

    /* The coat: the same skin, drawn again `shells` times by the
       GPU, each instance a layer further out. */
    const coatGeo = new THREE.InstancedBufferGeometry();
    coatGeo.index = m.geometry.index;
    for (const [k, v] of Object.entries(m.geometry.attributes)) coatGeo.setAttribute(k, v);
    coatGeo.instanceCount = coatSpec.shells;
    coatGeo.boundingSphere = m.geometry.boundingSphere;
    keep(coatGeo);
    const coat = new THREE.SkinnedMesh(coatGeo, shellMat);
    coat.frustumCulled = false;
    skin.add(coat);
    coat.bind(skeleton, skin.bindMatrix);

    const head = bone.head;
    const local = (site: Site) => site.at.clone().sub(m.bones[site.bone].at);

    /* Ears in the same coat, shells and all — bare, they were
       two black plastic plates on a furry head. A shorter pile,
       because the fur on the back of an ear is. */
    const earCoat: Coat = { ...coatSpec, shells: opts.low ? 5 : 7, length: 0.0026, lie: 0.0014, droop: 0.0004 };
    const earFur = coatMaterial(base, false, earCoat, breath, rim);
    const earShell = coatMaterial(base, true, earCoat, breath, rim);
    keep(earShell);
    /* Lids: dark and matte. In the coat, the rim light ringed
       each closed eye like the edge of a goggle lens. */
    const lidMat = new THREE.MeshStandardMaterial({ color: 0x17151c, roughness: 0.9 });
    keep(lidMat);
    const innerEar = new THREE.MeshStandardMaterial({ color: 0x4d3440, roughness: 0.85 });
    keep(earFur);
    keep(innerEar);
    const ears: THREE.Group[] = [];
    for (const side of ["L", "R"] as const) {
      const site = m.sites.get(`ear${side}`)!;
      const pivot = new THREE.Group();
      pivot.position.copy(local(site));
      const ear = buildEar(site.r, earFur, innerEar, keep);
      ear.rotation.y = -Math.PI / 2;
      ear.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) o.castShadow = true;
      });
      const plate = ear.children.find((o) => (o as THREE.Mesh).material === earFur) as THREE.Mesh;
      const pile = new THREE.InstancedBufferGeometry();
      pile.index = plate.geometry.index;
      for (const [k, v] of Object.entries(plate.geometry.attributes)) pile.setAttribute(k, v);
      pile.instanceCount = earCoat.shells;
      keep(pile);
      const earPile = new THREE.Mesh(pile, earShell);
      earPile.frustumCulled = false;
      plate.add(earPile);
      pivot.add(ear);
      head.add(pivot);
      ears.push(pivot);
    }

    /* Eyes. Amber, the colour black cats' eyes nearly always are,
       glowing a little in the dark the way theirs do. A slit
       pupil sits on the front of each and opens with attention;
       it is a child of the eye, so a blink takes it too. */
    const iris = irisTexture();
    keep(iris);
    const eyeMat = new THREE.MeshStandardMaterial({
      map: iris,
      emissive: 0xffffff,
      emissiveMap: iris,
      emissiveIntensity: 0.42,
      roughness: 0.14,
    });
    const pupilMat = new THREE.MeshBasicMaterial({ color: 0x040306 });
    keep(eyeMat);
    keep(pupilMat);
    const eyeR = m.sites.get("eyeL")!.r;
    const eyeGeo = new THREE.SphereGeometry(eyeR, 24, 16);
    const pupilGeo = new THREE.SphereGeometry(1, 14, 10);
    keep(eyeGeo);
    keep(pupilGeo);
    /* Lids. A dome over the top of each eye and another under
       it, both on a hinge through the middle of the eye, in
       his coat. Squashing the eye to blink — what the sill
       cat does — is right from the side and wrong from above,
       where a flattened eye is still a coloured disc; asleep on
       the rug, from the room's own camera, that read as eyes
       wide open. These close over it from any side. */
    const lidGeo = new THREE.SphereGeometry(eyeR * 1.035, 22, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    keep(lidGeo);
    const eyes: THREE.Mesh[] = [];
    const pupils: THREE.Mesh[] = [];
    const lids: THREE.Group[] = [];
    for (const side of ["L", "R"] as const) {
      const site = m.sites.get(`eye${side}`)!;
      const socket = new THREE.Group();
      socket.position.copy(local(site));
      // Forward, and a little out and up, as a cat's eyes sit.
      const out = Math.sign(site.at.z);
      socket.rotation.set(0, -out * 0.2, 0.05);
      head.add(socket);
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      socket.add(eye);
      eyes.push(eye);
      const pupil = new THREE.Mesh(pupilGeo, pupilMat);
      pupil.position.set(eyeR * 0.92, 0, 0);
      eye.add(pupil);
      pupils.push(pupil);
      for (const lower of [false, true]) {
        const hinge = new THREE.Group();
        const lid = new THREE.Mesh(lidGeo, lidMat);
        if (lower) lid.rotation.x = Math.PI;
        hinge.add(lid);
        socket.add(hinge);
        lids.push(hinge);
      }
    }

    /* The nose leather, dark and a little wet. */
    const noseSite = m.sites.get("nose")!;
    const noseMat = new THREE.MeshStandardMaterial({ color: 0x1d1719, roughness: 0.3 });
    const noseGeo = new THREE.SphereGeometry(noseSite.r, 14, 10);
    keep(noseMat);
    keep(noseGeo);
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.copy(local(noseSite));
    nose.scale.set(0.62, 0.55, 1.0);
    nose.rotation.z = -0.25;
    head.add(nose);

    /* Whiskers. On a black cat they are what draws the face at
       all from across a room, so they are pale — black cats often
       have a few white ones — and they droop the way the sill
       cat's do, in two segments, the lower ones further.

       Ten hairs as eighteen meshes is eighteen draws for something
       a few pixels wide, so they are laid out as a little rig of
       their own, baked into the head's space and merged into one. */
    const whiskMat = new THREE.MeshBasicMaterial({
      color: 0xe4dde8,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });
    keep(whiskMat);
    const whiskNear = new THREE.CylinderGeometry(0.0011, 0.0008, 0.036, 5);
    const whiskFar = new THREE.CylinderGeometry(0.0008, 0.0002, 0.036, 5);
    const browGeo = new THREE.CylinderGeometry(0.0009, 0.0002, 0.028, 5);
    const layout = new THREE.Group();
    /* A hair along +x from its root, drooping past half way. */
    const hair = (lower: number) => {
      const root = new THREE.Group();
      const near = new THREE.Mesh(whiskNear);
      near.rotation.z = Math.PI / 2;
      near.position.x = 0.018;
      root.add(near);
      const bend = new THREE.Group();
      bend.position.x = 0.036;
      bend.rotation.z = -0.2 - lower * 0.07;
      const tip = new THREE.Mesh(whiskFar);
      tip.rotation.z = Math.PI / 2;
      tip.position.x = 0.018;
      bend.add(tip);
      root.add(bend);
      // Yaw last: tilt it up or down, then swing it out.
      root.rotation.order = "YZX";
      layout.add(root);
      return root;
    };
    for (const side of ["L", "R"] as const) {
      const site = m.sites.get(`whisk${side}`)!;
      const wz = Math.sign(site.at.z);
      const at = local(site);
      for (let i = 0; i < 4; i++) {
        const root = hair(i);
        root.position.set(at.x, at.y + (1.5 - i) * 0.0042, at.z);
        // Fanned out sideways and a little forward, barely rising.
        root.rotation.y = -wz * (1.3 + i * 0.12);
        root.rotation.z = 0.06 - i * 0.12;
      }
      const brow = m.sites.get(`brow${side}`)!;
      const b = new THREE.Mesh(browGeo);
      const browRoot = new THREE.Group();
      b.rotation.z = Math.PI / 2;
      b.position.x = 0.014;
      browRoot.add(b);
      browRoot.position.copy(local(brow));
      browRoot.rotation.order = "YZX";
      browRoot.rotation.y = -wz * 1.6;
      browRoot.rotation.z = 0.7;
      layout.add(browRoot);
    }
    layout.updateMatrixWorld(true);
    const parts: THREE.BufferGeometry[] = [];
    layout.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) parts.push(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld));
    });
    const whiskGeo = mergeGeometries(parts);
    for (const p of parts) p.dispose();
    whiskNear.dispose();
    whiskFar.dispose();
    browGeo.dispose();
    keep(whiskGeo);
    head.add(new THREE.Mesh(whiskGeo, whiskMat));
    for (const p of pupils) p.scale.set(eyeR * 0.12, eyeR * 0.82, eyeR * 0.2);

    const tailDir = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
      const tb = m.bones.find((x) => x.name === `tail${i}`)!;
      return tb.tip.clone().sub(tb.at).normalize();
    });
    body = { bone, bind, tailDir, site: m.sites, eyes, pupils, lids, ears };
  };

  const arrive = fetch(opts.url ?? MODEL_URL)
    .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(String(res.status)))))
    .then((buf) => {
      assemble(parseCatModel(buf));
      hit.layers.set(0);
      return rig as THREE.Object3D;
    });
  /* No file, no cat: the room carries on without him rather than
     failing round it. The driver still gets the rejection. */
  arrive.catch(() => {});

  /* ── Scratch, so a frame allocates nothing ─────────────── */
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  const ex = new THREE.Vector3();
  const ang: [number, number] = [0, 0];
  const lookV = new THREE.Vector3();
  const dirA = new THREE.Vector3();
  const dirB = new THREE.Vector3();
  const dirC = new THREE.Vector3();
  const qa = new THREE.Quaternion();
  const qb = new THREE.Quaternion();
  const qc = new THREE.Quaternion();
  const qd = new THREE.Quaternion();

  /** One foot through its cycle: x along the stride, lift, and how far it is folded. */
  const cycle = (p: number, lift: number, out: { x: number; y: number; flex: number }) => {
    const A = STRIDE * DUTY;
    if (p < DUTY) {
      const u = p / DUTY;
      out.x = A * (0.5 - u);
      out.y = 0;
      out.flex = u > 0.78 ? (u - 0.78) / 0.22 : 0;
    } else {
      const q = (p - DUTY) / (1 - DUTY);
      out.x = A * (-0.5 + ease(q));
      out.y = lift * Math.sin(Math.PI * q);
      out.flex = Math.sin(Math.PI * Math.min(1, q * 1.25));
    }
  };
  const step = { x: 0, y: 0, flex: 0 };

  /** A point in the cat's own frame, into a bone's. */
  const into = (b: THREE.Bone, p: THREE.Vector3) => {
    p.applyMatrix4(group.matrixWorld);
    return b.worldToLocal(p);
  };
  /** How far a bone's frame is pitched against the floor. */
  const pitchOf = (b: THREE.Bone) => {
    ex.set(1, 0, 0).transformDirection(b.matrixWorld);
    v.set(1, 0, 0).transformDirection(group.matrixWorld);
    w.set(0, 1, 0).transformDirection(group.matrixWorld);
    return Math.atan2(ex.dot(w), ex.dot(v));
  };

  /* ── Behaviour ─────────────────────────────────────────── */
  const behave = (focus: number, dt: number) => {
    if (focus > 0.55) {
      watched += dt;
      unwatched = 0;
    } else {
      watched = 0;
      unwatched += dt;
    }

    if (mode === "walk") {
      /* Looking at him stops him. Looking for a moment longer
         sits him down to look back. */
      const want = sit > 0.02 ? 0 : SPEED * (1 - clamp(focus * 1.3, 0, 1));
      speed += (want - speed) * Math.min(1, dt * 3.2);
      s += dir * speed * dt;
      if (dir === 1 && s >= route.length) {
        s = route.length;
        mode = "settle";
      } else if (dir === -1 && s <= 0) {
        s = 0;
        dir = 1;
        mode = "turn";
        turnTo = route.at(0, where);
      }
      if (watched > 0.9 && speed < 0.04) mode = "sit";
    } else if (mode === "sit") {
      speed += (0 - speed) * Math.min(1, dt * 4);
      if (unwatched > 1.1) mode = "walk";
    } else if (mode === "turn") {
      speed += (0 - speed) * Math.min(1, dt * 4);
      if (Math.abs(wrap(turnTo - yaw)) < 0.05) mode = "walk";
    } else if (mode === "settle") {
      speed = 0;
      lie = Math.min(1, lie + dt / 1.7);
      if (lie >= 1) {
        mode = "rest";
        restLeft = 14 + r() * 18;
      }
    } else if (mode === "rest") {
      restLeft -= dt;
      if (restLeft <= 0 || focus > 0.75 || poked) mode = "rise";
    } else {
      lie = Math.max(0, lie - dt / 1.25);
      if (lie <= 0) {
        mode = "turn";
        dir = -1;
        turnTo = wrap(route.at(route.length, where) + Math.PI);
      }
    }
    poked = false;
    if (mode !== "settle" && mode !== "rest" && mode !== "rise") lie = Math.max(0, lie - dt / 1.25);
    sit = mode === "sit" ? Math.min(1, sit + dt / 0.85) : Math.max(0, sit - dt / 0.6);

    // Facing: along the route, or round to the way back.
    const along = route.at(s, where) + (dir === -1 ? Math.PI : 0);
    const target = mode === "turn" ? turnTo : along;
    const turnRate = mode === "turn" ? 2.0 : 5.0;
    const dy = wrap(target - yaw);
    yaw =
      mode === "turn"
        ? wrap(yaw + clamp(dy, -turnRate * dt, turnRate * dt))
        : wrap(yaw + clamp(dy * Math.min(1, dt * 8), -turnRate * dt, turnRate * dt));
  };

  /* ── Posing ────────────────────────────────────────────── */
  const pose = (b: Body, focus: number, cursor: THREE.Vector3, t: number, dt: number) => {
    const B = b.bone;
    const lieE = ease(lie);
    const sitE = ease(sit);
    const up = 1 - Math.max(lieE, sitE);

    // How much he is actually stepping, and the gait clock.
    const turning = Math.abs(wrap(yaw - lastYaw)) / Math.max(dt, 1e-4);
    lastYaw = yaw;
    const drive = Math.abs(speed) + Math.min(turning, 2.5) * 0.09;
    phase += (drive / STRIDE) * dt;
    const gWant = clamp(drive / 0.05, 0, 1) * up;
    gait += (gWant - gait) * Math.min(1, dt * 6);
    const g = gait;
    const cyc = phase % 1;
    const tau = Math.PI * 2;

    /* Body. A small bob twice a cycle, his weight rolling
       across onto whichever hind foot is down, a slight crouch
       at a walk. Lying drops him onto his belly; sitting drops
       his hind end and tips him up onto straight forelegs. */
    const hips = b.bind.hips;
    const bob = g * (0.0032 * Math.cos(2 * tau * cyc) - 0.004);
    B.hips.position.y = hips.y + bob - lieE * LIE_DROP - sitE * 0.114;
    B.hips.position.x = hips.x + sitE * 0.036;
    B.hips.rotation.set(
      g * 0.035 * Math.sin(tau * cyc),
      g * 0.03 * Math.sin(tau * cyc + 0.8),
      g * 0.012 * Math.sin(2 * tau * cyc + 0.4) + sitE * 0.86 - lieE * 0.02,
    );
    B.spine.rotation.set(
      -g * 0.02 * Math.sin(tau * cyc),
      g * 0.025 * Math.sin(tau * cyc + 2.2),
      sitE * 0.04 + lieE * 0.035,
    );
    B.chest.rotation.set(
      -g * 0.03 * Math.sin(tau * (cyc + 0.25)),
      -g * 0.02 * Math.sin(tau * cyc + 0.8),
      -sitE * 0.16 - lieE * 0.05,
    );

    /* Breath: slow asleep, quicker on the move. */
    const rate = lieE > 0.5 ? 2.2 : 3.6;
    breath.value = Math.sin(t * rate) * (0.0011 + lieE * 0.0006);

    /* Head and neck. At a walk the head is held steady while
       the body moves under it. He looks at you when you look at
       him, and otherwise round the room. */
    if (t > wanderAt) {
      wanderYaw = (r() - 0.5) * (speed > 0.1 ? 0.5 : 1.3);
      wanderPitch = (r() - 0.5) * 0.3;
      wanderAt = t + 2.2 + r() * 4;
    }
    let wantYaw = wanderYaw;
    let wantPitch = wanderPitch;
    if (focus > 0.01) {
      lookV.copy(cursor);
      group.worldToLocal(lookV);
      lookV.y -= 0.28;
      const ly = Math.atan2(-lookV.z, lookV.x);
      const lp = Math.atan2(lookV.y, Math.hypot(lookV.x, lookV.z));
      wantYaw = lerp(wanderYaw, clamp(ly, -1.25, 1.25), focus);
      wantPitch = lerp(wanderPitch, clamp(lp, -0.35, 0.6), focus);
    }
    const asleep = mode === "rest" ? 1 : 0;
    sleepy += (asleep - sleepy) * Math.min(1, dt * 1.2);
    wantYaw *= 1 - sleepy;
    wantPitch = lerp(wantPitch, -0.12, sleepy);
    headYaw += (wantYaw - headYaw) * Math.min(1, dt * 3.4);
    headPitch += (wantPitch - headPitch) * Math.min(1, dt * 3.4);
    const counter = -(B.hips.rotation.z + B.spine.rotation.z + B.chest.rotation.z);
    B.neck.rotation.set(
      -g * 0.02 * Math.sin(tau * cyc),
      headYaw * 0.4,
      headPitch * 0.35 - lieE * 0.32 + sitE * 0.12 + counter * 0.5,
    );
    B.head.rotation.set(
      focus * 0.12 * Math.sin(t * 0.8) - g * 0.015 * Math.sin(tau * cyc),
      headYaw * 0.6,
      headPitch * 0.65 + lieE * 0.24 - sitE * 0.08 + counter * 0.5 - g * 0.004 * Math.cos(2 * tau * cyc),
    );

    /* Tail.
     *
     * Posed by where each segment should point rather than by
     * how much each joint bends. Bends compound down a chain: a
     * tail pitched down at the root and then turned at every
     * joint after it turns about an axis that is already tilted,
     * and curls up into a scorpion's sting instead of lying on
     * the floor. Directions do not compound, so they blend
     * cleanly between poses and each bone is then given exactly
     * the turn that points it there.
     *
     * Up at a walk, the tip hooked over — the greeting carriage,
     * and the one that reads as a cat from across the room.
     * Wrapped round his side on the floor when he sits or lies. */
    // Each turn is found relative to the hips, so the root's parent is "none".
    let parentQ = qa.identity();
    for (let i = 0; i < 8; i++) {
      const tb = B[`tail${i}`];
      const k = i / 7;
      const sway =
        (Math.sin(t * 2.0 - i * 0.6) * (0.1 + focus * 0.08) + drift(t * 0.6 + i * 0.3, 0.8) * 0.06) * (0.35 + k * 0.9);
      const p = TAIL_WALK[i] - (1 - g) * 0.25 * k;
      dirA.set(-Math.cos(p) * Math.cos(sway), Math.sin(p), Math.cos(p) * Math.sin(sway));
      const flick = Math.sin(t * 1.1 - i * 0.8) * 0.06 * k * (1 - sleepy * 0.8);
      dirB.fromArray(TAIL_LIE, i * 3).applyAxisAngle(Y_AXIS, flick).normalize();
      dirC.fromArray(TAIL_SIT, i * 3).applyAxisAngle(Y_AXIS, flick).normalize();
      dirA.lerp(dirC, sitE).normalize().lerp(dirB, lieE).normalize();
      // Into the hips' frame, then the turn from rest to there.
      const bindDir = b.tailDir[i];
      qb.setFromUnitVectors(bindDir, dirA.applyQuaternion(qc.copy(B.hips.quaternion).invert()));
      // qb is the tail bone's rotation relative to the hips; take the parent's off it.
      qd.copy(parentQ).invert().multiply(qb);
      tb.quaternion.copy(qd);
      parentQ = qa.copy(qb);
    }

    /* Shoulder blades ride forward and back with their leg. */
    group.updateMatrixWorld(true);
    const chestPitch = pitchOf(B.chest);
    const hipPitch = pitchOf(B.hips);

    for (const side of ["L", "R"] as const) {
      /* ─ Foreleg ─ */
      const paw = b.site.get(`paw${side}`)!.at;
      cycle((cyc - LEG_PHASE[`fore${side}`] + 1) % 1, 0.026, step);
      const fx = paw.x + step.x * g;
      const fy = step.y * g;
      const hand = b.bind[`hand${side}`];
      // Walk: the wrist rides above the paw.
      let wx = fx + (hand.x - paw.x);
      let wy = fy + hand.y;
      let handAng = hand.ang - step.flex * g * 0.95;
      // Sphinx: forearm and paw flat on the floor in front.
      wx = lerp(wx, 0.148, lieE);
      wy = lerp(wy, 0.0135, lieE);
      handAng = lerp(handAng, -0.1, lieE);
      // Sitting: straight down under the chest.
      wx = lerp(wx, 0.095, sitE);
      wy = lerp(wy, hand.y, sitE);
      const scap = B[`scap${side}`];
      const rS = (step.x * g / (STRIDE * DUTY)) * 0.55 * up - lieE * 0.18;
      scap.rotation.set(0, 0, rS);
      v.set(wx, wy, paw.z);
      into(B.chest, v);
      const arm = b.bind[`arm${side}`];
      const fore = b.bind[`fore${side}`];
      const sx = scap.position.x + Math.cos(rS) * B[`arm${side}`].position.x - Math.sin(rS) * B[`arm${side}`].position.y;
      const sy = scap.position.y + Math.sin(rS) * B[`arm${side}`].position.x + Math.cos(rS) * B[`arm${side}`].position.y;
      ik2(sx, sy, v.x, v.y, arm.len, fore.len, -1, ang);
      const rArm = ang[0] - arm.ang - rS;
      const rFore = ang[1] - fore.ang - rS - rArm;
      const rHand = handAng - chestPitch - hand.ang - rS - rArm - rFore;
      B[`arm${side}`].rotation.set(0, 0, rArm);
      B[`fore${side}`].rotation.set(0, 0, rFore);
      B[`hand${side}`].rotation.set(0, 0, rHand);

      /* ─ Hind leg ─ */
      const hpaw = b.site.get(`hpaw${side}`)!.at;
      cycle((cyc - LEG_PHASE[`hind${side}`] + 1) % 1, 0.03, step);
      const hx = hpaw.x + step.x * g;
      const hy = step.y * g;
      const toes = b.bind[`toes${side}`];
      const foot = b.bind[`foot${side}`];
      // The ball of the foot, then the hock above it.
      let bx = hx + (toes.x - hpaw.x);
      let by = hy + toes.y;
      // Heel: lifts at push-off; flat on the floor lying or sitting.
      let heel = -step.flex * g * 0.45;
      let toeCurl = -step.flex * g * 0.6;
      bx = lerp(bx, -0.066, lieE);
      by = lerp(by, 0.0115, lieE);
      heel = lerp(heel, 1.2, lieE);
      toeCurl = lerp(toeCurl, 0, lieE);
      bx = lerp(bx, -0.03, sitE);
      by = lerp(by, 0.0115, sitE);
      heel = lerp(heel, 1.25, sitE);
      const hdx = foot.x - toes.x;
      const hdy = foot.y - toes.y;
      const ch = Math.cos(heel);
      const sh = Math.sin(heel);
      v.set(bx + ch * hdx - sh * hdy, by + sh * hdx + ch * hdy, hpaw.z);
      into(B.hips, v);
      const thigh = b.bind[`thigh${side}`];
      const shin = b.bind[`shin${side}`];
      const hip = B[`thigh${side}`].position;
      ik2(hip.x, hip.y, v.x, v.y, thigh.len, shin.len, 1, ang);
      const rThigh = ang[0] - thigh.ang;
      const rShin = ang[1] - shin.ang - rThigh;
      const footAng = foot.ang + heel - hipPitch;
      const rFoot = footAng - foot.ang - rThigh - rShin;
      const rToes = toes.ang + toeCurl - hipPitch - toes.ang - rThigh - rShin - rFoot;
      B[`thigh${side}`].rotation.set(0, 0, rThigh);
      B[`shin${side}`].rotation.set(0, 0, rShin);
      B[`foot${side}`].rotation.set(0, 0, rFoot);
      B[`toes${side}`].rotation.set(0, 0, rToes);
    }

    /* Ears, blinking, pupils. */
    if (t > twitchAt) {
      twitch = 1;
      twitchAt = t + 2.5 + r() * 5;
    }
    twitch = Math.max(0, twitch - dt * 4.5);
    const kick = Math.sin(twitch * Math.PI * 3) * twitch * 0.35;
    b.ears.forEach((ear, i) => {
      const sign = i === 0 ? -1 : 1;
      ear.rotation.x = sign * (0.36 - focus * 0.14 + sleepy * 0.12) + wobble(t, i) * 0.04;
      ear.rotation.z = -0.12 - focus * 0.24 + sleepy * 0.1 + kick * (i === 0 ? 1 : 0.5);
    });

    if (blinkPhase < 0 && t > blinkAt) {
      blinkPhase = 0;
      blinkAt = t + 2.4 + r() * 4;
    }
    let lid = 1;
    if (blinkPhase >= 0) {
      blinkPhase += dt / 0.16;
      lid = 0.07 + Math.abs(Math.cos(Math.min(1, blinkPhase) * Math.PI)) * 0.93;
      if (blinkPhase >= 1) blinkPhase = -1;
    }
    if (slowBlink > 0) {
      slowBlink = Math.max(0, slowBlink - dt / 1.8);
      lid = Math.min(lid, 1 - Math.sin(slowBlink * Math.PI) * 0.9);
    }
    /* 0 wide open, 1 shut. Resting lids cover a little of the
       eye top and bottom, which is the shape a cat's eye is;
       attention opens them wider. */
    const shut = clamp(1 - lid * (1 - sleepy), 0, 1);
    const wideOpen = focus * 0.18;
    for (let i = 0; i < b.lids.length; i++) {
      const lower = i % 2 === 1;
      b.lids[i].rotation.z = lower
        ? lerp(-0.92 - wideOpen, 0.12, shut)
        : lerp(0.72 + wideOpen, -0.1, shut);
      // A shut eye settles back into its socket rather than bulging.
      b.lids[i].scale.x = 1 - shut * 0.3;
    }
    // The eye goes back with its lids, or it shows through them.
    for (const e of b.eyes) e.scale.x = 1 - shut * 0.3;
    const eyeR = b.site.get("eyeL")!.r;
    const wide = 0.16 + focus * 0.3;
    for (const p of b.pupils) p.scale.set(eyeR * 0.12, eyeR * 0.82, eyeR * wide);
  };

  const wobble = (t: number, i: number) => Math.sin(t * 0.55 + i * 2) * 0.65 + Math.sin(t * 0.19 + i) * 0.35;

  const update = ({ focus, cursor, t, dt, reduced }: LifeCtx) => {
    dt = Math.min(dt, 0.05);
    if (reduced) {
      /* Still: asleep on the rug. */
      lie = 1;
      sit = 0;
      speed = 0;
      mode = "rest";
      sleepy = 1;
      s = route.length;
      yaw = route.at(s, where);
      group.position.copy(where);
      group.rotation.y = yaw;
      if (body) pose(body, 0, cursor, 0, 0.016);
      return;
    }
    behave(focus, dt);
    route.at(s, where);
    group.position.copy(where);
    group.rotation.y = yaw;
    if (body) pose(body, focus, cursor, t, dt);
  };

  return {
    name: "cat2",
    group,
    hit,
    arrive,
    update,
    poke: () => {
      // Woken, or answered with a slow blink — the cat's hello.
      if (mode === "rest") poked = true;
      else slowBlink = 1;
      twitch = 1;
    },
  };
}
