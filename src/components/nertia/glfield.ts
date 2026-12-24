/**
 * GLField — the shader half of the effect engine.
 *
 * Particles are good at *where* (they carry the physics: fire trails
 * behind a runner, mist rolls off a hem) and bad at *what*: stacked
 * soft sprites read as puffs, not flame. So effects draw their
 * particles as a soft white density mask on a small 2D canvas, and a
 * fragment shader turns that mask into the real material — licking,
 * flickering fire or wispy volumetric fog — using noise that flows
 * with the air.
 *
 * One WebGL context for the whole page (browsers cap them), shared by
 * every effect. If WebGL isn't there, `get()` returns null and each
 * effect falls back to its 2D drawing.
 */

import type { Vec } from "./fxkit";

const VERT = `
attribute vec2 a;
varying vec2 v;
void main() {
  v = a * 0.5 + 0.5;
  gl_Position = vec4(a, 0.0, 1.0);
}`;

const NOISE = `
precision highp float;
varying vec2 v;
uniform sampler2D u_mask;
uniform vec2 u_res;
uniform float u_t;
uniform float u_size;
uniform float u_alpha;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return s;
}
// pixel position in render space, top-left origin like a 2D canvas
vec2 px() { return vec2(v.x, 1.0 - v.y) * u_res; }
float mask(vec2 p) { return texture2D(u_mask, p / u_res).r; }
`;

/*
 * FIRE. The mask's red channel is the heat source: the garment's own
 * shape, plus any loose flame licks. For every pixel the shader walks
 * back upstream against the flow and asks how far away the nearest
 * source is. Close to it the flame is white-hot; out at the end of its
 * reach it cools through orange and red to nothing.
 *
 * The reach varies across the flame with noise that is stretched along
 * the flow and carried out along it, and that is what turns a band of
 * heat into separate tongues that lick outward. A slow sideways wave
 * bends the search path, so the tongues curl. The green channel marks
 * the garment itself: with u_hollow set, the fabric stays visible and
 * only its edge burns.
 */
const FIRE = `${NOISE}
uniform vec2 u_dir;
uniform float u_len;
uniform float u_hollow;
uniform float u_detail;
uniform float u_grow;
// five-step temperature ramp, tip to core
uniform vec3 u_c0;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform vec3 u_c4;

vec3 ramp(float T) {
  vec3 c = u_c0 * smoothstep(0.0, 0.16, T);
  c = mix(c, u_c1, smoothstep(0.1, 0.32, T));
  c = mix(c, u_c2, smoothstep(0.28, 0.55, T));
  c = mix(c, u_c3, smoothstep(0.55, 0.84, T));
  c = mix(c, u_c4, smoothstep(0.86, 1.0, T));
  return c;
}
vec4 tap(vec2 p) { return texture2D(u_mask, p / u_res); }
// the search path: straight back upstream, bending further out
vec2 back(vec2 p, vec2 D, vec2 N, float L, float lick, float s) {
  return p - D * (s * L) + N * (lick * s * s * L);
}

void main() {
  vec2 p = px();
  vec2 D = normalize(u_dir);
  vec2 N = vec2(-D.y, D.x);
  float L = max(u_len, 4.0);
  // flame space, in flame lengths: across the flow, and along it
  vec2 q = vec2(dot(p, N), dot(p, D)) / L;
  float t = u_t;
  // a slow sideways wave that bends whole flames
  float lick = (noise(vec2(q.x * 1.1 - t * 0.3, q.y * 0.55 - t * 1.2)) - 0.5) * 1.4;

  // March upstream until the source is found, then home in on its edge:
  // the distance comes out exact, so flame edges are smooth. The march
  // starts a little way out, so edges facing into the wind don't burn.
  float ign = fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  float s0 = 0.04;
  float ds = (1.35 - s0) / 24.0;
  float hit = -1.0;
  float lo = 0.0;
  for (int k = 0; k < 24; k++) {
    float s = s0 + (float(k) + ign) * ds;
    if (tap(back(p, D, N, L, lick, s)).r > 0.5) {
      hit = s;
      break;
    }
    lo = s;
  }
  if (hit < 0.0) discard;
  float hi = hit;
  for (int j = 0; j < 5; j++) {
    float mid = 0.5 * (lo + hi);
    if (tap(back(p, D, N, L, lick, mid)).r > 0.5) hi = mid;
    else lo = mid;
  }
  hit = hi;

  // Which tongue this pixel belongs to: its lane across the flow, taken
  // back at the source so a tongue stays one tongue as it bends.
  float lane = q.x - lick * hit * hit;
  float u = lane * 2.6 * u_detail;
  u += (noise(vec2(u * 0.33, t * 0.22)) - 0.5) * 1.5;
  float x = fract(u) * 2.0 - 1.0;
  // each tongue's height flickers on its own
  float h = 0.35 + 0.95 * noise(vec2(floor(u) * 1.37, t * 1.7));
  // rounded shoulders, a pointed tip: the shape of a flame
  float reach = h * pow(1.0 - abs(x), 0.6);
  // a finer row of small tongues between the big ones
  float u2 = lane * 6.3 * u_detail + 3.1 + (noise(vec2(lane * 2.0, t * 0.5)) - 0.5);
  float x2 = fract(u2) * 2.0 - 1.0;
  float h2 = 0.2 + 0.4 * noise(vec2(floor(u2) * 2.11, t * 2.6));
  reach = max(reach, h2 * pow(1.0 - abs(x2), 0.7));
  // and a low continuous band along the edge they all rise from
  float n2 = fbm(vec2(lane * 7.0 * u_detail, q.y * 2.6 - t * 3.8));
  reach = max(reach, 0.1 + 0.08 * n2);
  // tear the edges
  reach *= (0.8 + 0.4 * n2) * u_grow;

  float heat = clamp(1.0 - hit / max(reach, 0.001), 0.0, 1.0);
  float T = clamp(heat * (0.76 + 0.28 * n2), 0.0, 1.0);
  float a = smoothstep(0.02, 0.14, T) * smoothstep(0.0, 0.25, u_grow);
  // the garment stays visible; only its edge burns
  float inside = smoothstep(0.45, 0.9, tap(p).g);
  a *= 1.0 - u_hollow * inside;
  gl_FragColor = vec4(ramp(T) * a, a) * u_alpha;
}`;

/*
 * FOG. The mask is density. Domain-warped noise gives it wisps and
 * holes that drift with the flow; three colors shade it so pearl mist
 * shifts pink and mint, nebula shifts violet and teal.
 */
const FOG = `${NOISE}
uniform vec2 u_flow;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform float u_detail;

void main() {
  vec2 p = px();
  vec2 q = p / u_size;
  vec2 drift = u_flow * u_t;
  vec2 w = vec2(
    fbm(q * 0.9 - drift * 0.35 + vec2(0.0, u_t * 0.12)),
    fbm(q * 0.9 + vec2(5.2, 1.3) - drift * 0.3 - vec2(u_t * 0.1, 0.0))
  );
  float n = fbm(q * u_detail + w * 2.4 - drift * 0.5);
  float d = mask(p + (w - 0.5) * u_size * 0.6);
  float dens = d * smoothstep(0.28, 0.85, n + d * 0.35);
  vec3 col = mix(u_c1, u_c2, smoothstep(0.35, 0.7, w.x));
  col = mix(col, u_c3, smoothstep(0.55, 0.9, n));
  float a = clamp(dens, 0.0, 1.0) * u_alpha;
  gl_FragColor = vec4(col * a, a);
}`;

/** Fire ramps, tip to core. */
export const FIRE_PALETTES = {
  heat: ["#6e0d08", "#d8330b", "#ff7a14", "#ffc24a", "#fff3d6"],
  lava: ["#5c0805", "#c41f08", "#ff5c12", "#ffa329", "#ffe9bf"],
  cold: ["#0b1f8a", "#1f5cff", "#3fa8ff", "#a8e6ff", "#f4fdff"],
  spirit: ["#16307e", "#3a78e8", "#7cc4ff", "#d2f0ff", "#ffffff"],
  solar: ["#7a2a00", "#e06a00", "#ffae1f", "#ffe07a", "#fffbe8"],
  crimson: ["#4a000c", "#b0001c", "#ff2436", "#ff8a7a", "#ffe6e0"],
  // laid over the scene, not added to it: violet edge, black core
  void: ["#3c1673", "#9a55ff", "#140726", "#050208", "#000000"],
};
export type FirePalette = keyof typeof FIRE_PALETTES;

type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };

const hexVec = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export class GLField {
  private static inst: GLField | null | undefined;

  readonly out: HTMLCanvasElement;
  readonly mask: HTMLCanvasElement;
  readonly m: CanvasRenderingContext2D;
  private gl: WebGLRenderingContext;
  private tex: WebGLTexture;
  private fire: Prog;
  private fog: Prog;
  private lost = false;
  /** mask scale relative to the stage canvas; set by begin() */
  res = 0.5;
  private W = 1;
  private H = 1;
  private soft: HTMLCanvasElement | null = null;

  /** The shared field, or null when WebGL isn't available. */
  static get(): GLField | null {
    if (GLField.inst !== undefined) return GLField.inst?.lost ? null : GLField.inst;
    try {
      GLField.inst = new GLField();
    } catch {
      GLField.inst = null;
    }
    return GLField.inst;
  }

  private constructor() {
    this.out = document.createElement("canvas");
    this.mask = document.createElement("canvas");
    this.m = this.mask.getContext("2d")!;
    const gl = this.out.getContext("webgl", {
      premultipliedAlpha: true,
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("no webgl");
    this.gl = gl;
    this.out.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.lost = true;
    });

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.fire = this.program(FIRE, [
      "u_mask", "u_res", "u_t", "u_alpha", "u_dir", "u_len", "u_hollow", "u_detail", "u_grow", "u_c0", "u_c1", "u_c2", "u_c3", "u_c4",
    ]);
    this.fog = this.program(FOG, [
      "u_mask", "u_res", "u_t", "u_size", "u_alpha", "u_flow", "u_c1", "u_c2", "u_c3", "u_detail",
    ]);

    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private program(frag: string, names: string[]): Prog {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, "a");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    const u: Prog["u"] = {};
    for (const n of names) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  }

  /**
   * Starts a pass: sizes the mask to the stage at a fraction of its
   * resolution, clears it, and returns it scaled so effects draw in
   * stage pixels. The mask can be coarse (heat and fog are soft); the
   * shader output is rendered finer, so flame edges stay crisp.
   */
  begin(W: number, H: number): CanvasRenderingContext2D {
    this.W = W;
    this.H = H;
    this.res = Math.max(0.28, Math.min(0.5, 600 / Math.max(W, H)));
    const w = Math.max(2, Math.ceil(W * this.res));
    const h = Math.max(2, Math.ceil(H * this.res));
    if (this.mask.width !== w || this.mask.height !== h) {
      this.mask.width = w;
      this.mask.height = h;
    }
    const m = this.m;
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalAlpha = 1;
    m.globalCompositeOperation = "source-over";
    m.clearRect(0, 0, w, h);
    m.setTransform(this.res, 0, 0, this.res, 0, 0);
    m.globalCompositeOperation = "lighter";
    return m;
  }

  /**
   * Adds shapes as a heat source: softened in the red channel (what the
   * fire grows from) and sharp in the green one (what stays clear when
   * the fire is hollow). Softening is a downscale and a smooth upscale,
   * which every browser does fast.
   */
  heatShape(paths: Path2D[], alpha = 1, softness = 0.32) {
    const m = this.m;
    const w = this.mask.width;
    const h = this.mask.height;
    const sw = Math.max(2, Math.ceil(w * softness));
    const sh = Math.max(2, Math.ceil(h * softness));
    const c = this.soft ?? (this.soft = document.createElement("canvas"));
    if (c.width !== sw || c.height !== sh) {
      c.width = sw;
      c.height = sh;
    }
    const g = c.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, sw, sh);
    g.setTransform(this.res * softness, 0, 0, this.res * softness, 0, 0);
    g.fillStyle = "#f00";
    for (const p of paths) g.fill(p);
    m.save();
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalAlpha = alpha;
    m.imageSmoothingEnabled = true;
    m.drawImage(c, 0, 0, w, h);
    m.restore();
    m.save();
    m.globalAlpha = 1;
    m.fillStyle = "#0f0";
    for (const p of paths) m.fill(p);
    m.restore();
  }

  private run(prog: Prog, scale: number, set: (u: Prog["u"], k: number) => void): HTMLCanvasElement {
    const gl = this.gl;
    const w = Math.max(2, Math.ceil(this.W * scale));
    const h = Math.max(2, Math.ceil(this.H * scale));
    if (this.out.width !== w || this.out.height !== h) {
      this.out.width = w;
      this.out.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog.p);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.mask);
    gl.uniform1i(prog.u.u_mask, 0);
    gl.uniform2f(prog.u.u_res, w, h);
    set(prog.u, scale);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.out;
  }

  /**
   * Renders the mask as fire. `dir` is the way the flames lick (screen
   * space, need not be unit), `len` how far they reach in stage px.
   * `hollow` keeps the source shape itself clear, so a burning garment
   * still shows.
   */
  renderFire(o: {
    t: number;
    dir: Vec;
    len: number;
    alpha?: number;
    /** a named palette, or five colors tip to core */
    palette?: FirePalette | string[];
    hollow?: number;
    /** how many tongues across a flame length (1 = default) */
    detail?: number;
    /** 0..1: flames grow out from the edge as this rises */
    grow?: number;
  }) {
    const gl = this.gl;
    const pal = Array.isArray(o.palette) ? o.palette : FIRE_PALETTES[o.palette ?? "heat"];
    const scale = Math.max(0.36, Math.min(0.8, 820 / Math.max(this.W, this.H)));
    return this.run(this.fire, scale, (u, k) => {
      gl.uniform1f(u.u_t, o.t);
      gl.uniform1f(u.u_len, Math.max(4, o.len * k));
      gl.uniform1f(u.u_alpha, o.alpha ?? 1);
      gl.uniform1f(u.u_hollow, o.hollow ?? 0);
      gl.uniform1f(u.u_detail, o.detail ?? 1);
      gl.uniform1f(u.u_grow, Math.max(0, Math.min(1.5, o.grow ?? 1)));
      gl.uniform2f(u.u_dir, o.dir.x, o.dir.y);
      [u.u_c0, u.u_c1, u.u_c2, u.u_c3, u.u_c4].forEach((loc, i) => gl.uniform3fv(loc, hexVec(pal[i])));
    });
  }

  /** Renders the mask as fog in three colors, drifting with `flow`. */
  renderFog(o: {
    t: number;
    flow: Vec;
    size: number;
    colors: [string, string, string];
    alpha?: number;
    detail?: number;
  }) {
    const gl = this.gl;
    return this.run(this.fog, this.res, (u, k) => {
      gl.uniform1f(u.u_t, o.t);
      gl.uniform1f(u.u_size, Math.max(4, o.size * k));
      gl.uniform1f(u.u_alpha, o.alpha ?? 1);
      gl.uniform2f(u.u_flow, o.flow.x, o.flow.y);
      gl.uniform3fv(u.u_c1, hexVec(o.colors[0]));
      gl.uniform3fv(u.u_c2, hexVec(o.colors[1]));
      gl.uniform3fv(u.u_c3, hexVec(o.colors[2]));
      gl.uniform1f(u.u_detail, o.detail ?? 2.2);
    });
  }
}
