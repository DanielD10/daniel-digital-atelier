import * as THREE from "three";

/**
 * Photographic window vistas.
 *
 * A procedural forest is a losing fight — a shader that paints
 * trunks and canopy is always going to read as a shader painting
 * trunks and canopy. A photograph does not have that problem.
 *
 * The parallax here is real, not a CSS trick: each layer is a
 * plane standing a measured distance behind the glass, so when
 * the camera moves the near layers slide across the far ones
 * because that is what things at different distances do. The
 * window frame and its mullions are the reference the eye reads
 * it against, which is why the effect lands through a window and
 * would not on a full-bleed background.
 *
 * One photograph already works. More layers make it better.
 */

/** The wall the window is cut into. */
const BACK_Z = -2.6;

/**
 * How big a layer has to be.
 *
 * A layer must cover the aperture from every camera position in
 * the rig, not just the one in front of it — otherwise its edge
 * swings into shot the moment you step sideways. Sweeping every
 * camera the rig can occupy (both framings of all four shots,
 * seated at the screen, plus the breathing and pointer drift)
 * against all four corners of the aperture gives a required size
 * that is exactly linear in depth, so it collapses to this.
 *
 * Re-derive with scratchpad/cover.mjs if the shot list changes.
 */
/* Sized off the aperture in atelier-build. These numbers ARE the
   window: the constants are its width, height and centre, and the
   per-metre terms are how much wider the view through it gets with
   depth. The glazing grew to 5.1 x 1.91 centred on 0, 1.905, so
   these grew with it — generously, since overspill hides behind
   the wall and a plane that is too small shows daylight at the
   edges of the frame. */
const COVER = {
  w: (d: number) => 4.8 + 6.6 * d,
  h: (d: number) => 2.0 + 3.5 * d,
  x: (d: number) => 0.25 + 0.12 * d,
  y: (d: number) => 1.9 + 0.70 * d,
};

export type VistaLayer = {
  /** Served from /public. A layer whose file is missing is skipped. */
  src: string;
  /**
   * Metres behind the glass. Depth is the whole effect: 0.6 is a
   * branch just outside, 6 is the far treeline. Keep at least one
   * layer close and one far or there is nothing to slide against.
   * Below 0.5 the layer collides with the wall it hangs behind.
   */
  depth: number;
  /** For alpha layers stacked over a base. */
  opacity?: number;
  /**
   * Metres of autonomous sway, for foliage that should move when
   * the camera does not. Scaled by depth on its own.
   */
  sway?: number;
  /**
   * The part of the plane the image covers, in plane UV:
   * [u0, v0, u1, v1]. The planes are sized so that no camera in the
   * rig can see past an edge, which makes them huge — rendering a
   * labelled grid from every shot shows only about a quarter of each
   * is ever visible through the window. A baked layer covers just
   * that part, so its pixels land where they can be seen. Omit to
   * stretch the image over the whole plane, as the forest does.
   */
  rect?: [number, number, number, number];
  /**
   * A baked layer's second map: R is depth inside the layer, G is
   * emitted light, B is the colour of the light. Its presence is
   * what switches a layer from a photograph that is tinted for the
   * hour to a painting that is lit for it.
   */
  aux?: string;
  /** Haze at the front of the layer, and how much more at its back. */
  haze?: [number, number];
};

export type VistaSpec = {
  /** Index into WINDOW_SCENES. */
  scene: number;
  /** Back to front: the first entry is the furthest away. */
  layers: VistaLayer[];
  /**
   * Metres back for a procedural sky behind the layers. A scene with
   * one is lit by the hour rather than tinted, and its sky is the
   * live one — the layers are cut out against it.
   */
  sky?: number;
};

/**
 * The hour, as the window needs it. Colours are linear, as
 * THREE.Color holds them.
 */
export type VistaEnv = {
  /** Light falling on the layers: ambient plus sun. */
  light: THREE.Color;
  /** What distance fades toward — the sky at the horizon. */
  haze: THREE.Color;
  top: THREE.Color;
  mid: THREE.Color;
  bot: THREE.Color;
  /** 0 at night to 1 at noon. */
  day: number;
  stars: number;
  /** How much of the city's own light is on. */
  lights: number;
  time: number;
};

type Live = {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial | THREE.ShaderMaterial;
  depth: number;
  sway: number;
  homeX: number;
  /** Textures this layer owns, released when the scene is evicted. */
  tex: THREE.Texture[];
  /** False for the procedural sky, which has nothing to fetch. */
  fetched: boolean;
  loaded: boolean;
};

export type VistaSet = {
  group: THREE.Group;
  /** True once this scene's backdrop has decoded. */
  ready: (scene: number) => boolean;
  /**
   * Begin fetching a scene's layers. Safe to call every frame;
   * it does the work once. Nothing is requested until a scene is
   * actually looked at, which keeps a scene with no files from
   * throwing 404s at every visitor and keeps a scene with large
   * files from being downloaded by people who never switch the
   * window.
   */
  prime: (scene: number) => void;
  /** Show one scene and hide the rest; -1 hides everything. */
  show: (scene: number) => void;
  /** Per-frame sway. Camera parallax needs no help; it is geometry. */
  tick: (t: number) => void;
  /** So a 3am forest is not lit like noon. */
  tint: (c: THREE.Color) => void;
  /** The hour, for the baked scenes that are lit rather than tinted. */
  env: (e: VistaEnv) => void;
  /** Whether a scene is a baked one, lit by env rather than tint. */
  lit: (scene: number) => boolean;
  dispose: () => void;
};

/**
 * Fit a plane to a photograph without squashing it.
 *
 * The aperture needs a 2:1-ish plane and photographs are 3:2 or
 * 16:9, so one axis always has slack. Growing whichever axis is
 * short until both are covered keeps the pixels square; the
 * overspill hangs behind the wall where nobody sees it.
 */
function fitPlane(depth: number, imageAspect: number) {
  const needW = COVER.w(depth);
  const needH = COVER.h(depth);
  const w = Math.max(needW, needH * imageAspect);
  return { w, h: w / imageAspect };
}

/* ── Shaders ────────────────────────────────────────────────── */

const LAYER_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * A baked layer, lit for the hour.
 *
 * The albedo is the layer under neutral white light. Multiplying it
 * by the hour's light gives noon, dusk or night from the one bake;
 * mixing toward the sky's horizon colour by depth gives aerial
 * perspective that is always the colour of the sky actually behind
 * it — orange at dusk, the city's glow at night — which is the one
 * thing a fixed photograph can never do. Emitted light goes on last
 * so a lit window is not darkened by the night it is lit against,
 * and haze takes only some of it, because a light shows further
 * through haze than the wall around it does.
 */
const LAYER_FRAG = /* glsl */ `
  uniform sampler2D uAlbedo;
  uniform sampler2D uAux;
  uniform vec3 uLight;
  uniform vec3 uHaze;
  uniform float uHazeA;
  uniform float uHazeB;
  uniform float uLights;
  uniform float uTime;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec4 a = texture2D(uAlbedo, vUv);
    if (a.a < 0.004) discard;
    // Aux on disk: R depth, G light, B hue. Light sits in green
    // because lossy WebP keeps green sharpest.
    vec3 x = texture2D(uAux, vUv).rgb;
    float depth = x.r;
    float light = x.g;
    vec3 c = a.rgb * uLight;
    float hz = clamp(uHazeA + depth * uHazeB, 0.0, 1.0);
    c = mix(c, uHaze, hz);
    // B picks the light's colour: cool office white, warm home, red.
    float b = x.b;
    vec3 cool = vec3(0.39, 0.60, 1.0);
    vec3 warm = vec3(1.0, 0.45, 0.11);
    vec3 red = vec3(1.0, 0.013, 0.007);
    vec3 lc = b < 0.5 ? mix(cool, warm, b * 2.0) : mix(warm, red, (b - 0.5) * 2.0);
    // Aviation beacons blink, together, the way they do, and are the
    // one light bright enough to catch the room's bloom. Everything
    // else stays under its threshold (0.82): at the first bake's
    // strength every lit window haloed into its neighbours and the
    // skyline read as falling snow.
    bool beacon = b > 0.9;
    float blink = beacon ? 0.15 + 0.85 * step(0.62, fract(uTime * 0.55)) : 1.0;
    float gain = beacon ? 3.6 : 1.25;
    c += lc * light * gain * uLights * blink * (1.0 - hz * 0.6);
    gl_FragColor = vec4(c, a.a * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * The sky behind a baked scene.
 *
 * It is a plane like the layers, only furthest back, so it moves
 * least when the camera does — the old pane hung 1.4m behind the
 * glass, nearer than the hills it would now sit behind, and its
 * stars would have slid faster than the mountains. It takes its
 * colours from the hour, the same three the room's own sky uses.
 *
 * Scene-specific weather is compiled in by define rather than
 * branched at run time, so each scene's program carries only its
 * own sky.
 */
const SKY_FRAG = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uMid;
  uniform vec3 uBot;
  uniform float uStars;
  uniform float uDay;
  uniform float uTime;
  uniform vec2 uSize;
  varying vec2 vUv;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      s += a * vnoise(p);
      p = p * 2.03 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return s;
  }

  void main() {
    vec2 m = vUv * uSize;
    // Height above the horizon, 0 at it and 1 at the top of the view.
    float t = clamp((vUv.y - HORIZON) / SPAN, 0.0, 1.0);
    vec3 col = mix(uBot, uMid, smoothstep(0.0, 0.5, t));
    col = mix(col, uTop, smoothstep(0.38, 1.0, t));

    if (uStars > 0.001) {
      vec2 cell = floor(m / 0.32);
      float h = hash(cell);
      if (h < 0.17) {
        vec2 o = vec2(hash(cell + 3.1), hash(cell + 7.7));
        vec2 sp = (cell + 0.2 + 0.6 * o) * 0.32;
        float d = length(m - sp);
        float k = hash(cell + 1.3);
        float r = 0.011 + 0.028 * k * k;
        float tw = 0.72 + 0.28 * sin(uTime * (0.8 + 2.6 * hash(cell + 5.5)) + 6.28 * h);
        float glow = smoothstep(r, 0.0, d) * (0.5 + 2.2 * hash(cell + 9.9));
        col += vec3(1.0, 0.96, 0.9) * glow * tw * uStars * smoothstep(0.08, 0.5, t);
      }
    }

    #if SCENE == 0
      // City: a thin deck of cloud lit from underneath by the city at
      // night and plain white by day. Light pollution on cloud is most
      // of what makes a night city sky look like one.
      float band = smoothstep(0.02, 0.3, t) * (1.0 - smoothstep(0.55, 0.95, t));
      float n = fbm(vec2(m.x * 0.05 + uTime * 0.006, m.y * 0.19));
      float cl = smoothstep(0.5, 0.78, n) * band;
      vec3 under = mix(uBot * 1.7 + vec3(0.012, 0.008, 0.02), vec3(0.82, 0.86, 0.92), uDay);
      col = mix(col, under, cl * 0.55);
    #endif

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/* ── Builder ────────────────────────────────────────────────────── */

/** Where a rect of a plane sits, and how big it is, in metres. */
function placeRect(depth: number, rect: [number, number, number, number]) {
  const W = COVER.w(depth);
  const H = COVER.h(depth);
  const [u0, v0, u1, v1] = rect;
  return {
    x: COVER.x(depth) + ((u0 + u1) / 2 - 0.5) * W,
    y: COVER.y(depth) + ((v0 + v1) / 2 - 0.5) * H,
    w: (u1 - u0) * W,
    h: (v1 - v0) * H,
  };
}

/** foo.webp -> foo.lo.webp, for devices that should not hold the full one. */
function lowSrc(src: string) {
  return src.replace(/\.(webp|png|jpg)$/, ".lo.$1");
}

export function buildVistas(specs: VistaSpec[], low = false): VistaSet {
  const group = new THREE.Group();
  group.name = "photo-vistas";

  const loader = new THREE.TextureLoader();
  /** Which scene is on screen; read by deferred loads that finish late. */
  let shown = -1;
  /** The scene before it, kept warm so flicking back is instant. */
  let previous = -1;
  const byScene = new Map<number, Live[]>();
  const specOf = new Map<number, VistaSpec>();
  const owned: Array<THREE.Material | THREE.BufferGeometry> = [];

  /** Fetches not yet started, by scene. */
  const primes = new Map<number, Array<() => void>>();
  /** Fetch jobs by scene, kept so an evicted scene can be fetched again. */
  const jobsOf = new Map<number, Array<() => void>>();

  /* One set of hour uniforms, shared by every lit material, so the
     driver sets the hour once and every baked scene follows. */
  const shared = {
    uLight: { value: new THREE.Color(1, 1, 1) },
    uHaze: { value: new THREE.Color(0.5, 0.5, 0.6) },
    uLights: { value: 0 },
    uTime: { value: 0 },
    uTop: { value: new THREE.Color(0, 0, 0.05) },
    uMid: { value: new THREE.Color(0.05, 0.02, 0.1) },
    uBot: { value: new THREE.Color(0.2, 0.05, 0.15) },
    uStars: { value: 1 },
    uDay: { value: 0 },
  };

  /* A one-pixel stand-in so a lit material is valid before its maps
     arrive; the layer stays hidden until they do. */
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  blank.needsUpdate = true;

  for (const spec of specs) {
    const live: Live[] = [];
    const pending: Array<() => void> = [];
    specOf.set(spec.scene, spec);
    byScene.set(spec.scene, live);

    if (spec.sky !== undefined) {
      const d = spec.sky;
      const geo = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTop: shared.uTop,
          uMid: shared.uMid,
          uBot: shared.uBot,
          uStars: shared.uStars,
          uDay: shared.uDay,
          uTime: shared.uTime,
          uSize: { value: new THREE.Vector2(COVER.w(d), COVER.h(d)) },
        },
        defines: {
          SCENE: spec.scene,
          // Where the horizon falls on this plane, and how much sky is
          // above it, from the same grid renders as the layer rects.
          HORIZON: "0.235",
          SPAN: "0.17",
        },
        vertexShader: LAYER_VERT,
        fragmentShader: SKY_FRAG,
        depthWrite: false,
        toneMapped: true,
      });
      owned.push(geo, mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.scale.set(COVER.w(d), COVER.h(d), 1);
      mesh.position.set(COVER.x(d), COVER.y(d), BACK_Z - d);
      mesh.renderOrder = -60;
      mesh.visible = false;
      mesh.frustumCulled = false;
      group.add(mesh);
      live.push({ mesh, mat, depth: d, sway: 0, homeX: mesh.position.x, tex: [], fetched: false, loaded: true });
    }

    spec.layers.forEach((layer, i) => {
      const depth = Math.max(0.5, layer.depth);
      const geo = new THREE.PlaneGeometry(1, 1);
      const isLit = !!layer.aux;
      const baked = spec.sky !== undefined;
      const mat: THREE.MeshBasicMaterial | THREE.ShaderMaterial = isLit
        ? new THREE.ShaderMaterial({
            uniforms: {
              uAlbedo: { value: blank },
              uAux: { value: blank },
              uLight: shared.uLight,
              uHaze: shared.uHaze,
              uLights: shared.uLights,
              uTime: shared.uTime,
              uHazeA: { value: layer.haze?.[0] ?? 0 },
              uHazeB: { value: layer.haze?.[1] ?? 0 },
              uOpacity: { value: layer.opacity ?? 1 },
            },
            vertexShader: LAYER_VERT,
            fragmentShader: LAYER_FRAG,
            transparent: true,
            depthWrite: false,
            toneMapped: true,
          })
        : new THREE.MeshBasicMaterial({
            transparent: layer.opacity !== undefined || i > 0 || baked,
            opacity: layer.opacity ?? 1,
            depthWrite: i === 0 && !baked,
            toneMapped: true,
            side: THREE.FrontSide,
          });
      owned.push(geo, mat);

      const mesh = new THREE.Mesh(geo, mat);
      if (layer.rect) {
        const r = placeRect(depth, layer.rect);
        mesh.position.set(r.x, r.y, BACK_Z - depth);
        mesh.scale.set(r.w, r.h, 1);
      } else {
        mesh.position.set(COVER.x(depth), COVER.y(depth), BACK_Z - depth);
      }
      /* Nearer layers draw last so alpha stacks in the right
         order regardless of what the depth buffer thinks of two
         planes a few centimetres apart. */
      mesh.renderOrder = -50 + i;
      mesh.visible = false;
      mesh.frustumCulled = false;
      group.add(mesh);

      const entry: Live = { mesh, mat, depth, sway: layer.sway ?? 0, homeX: mesh.position.x, tex: [], fetched: true, loaded: false };
      live.push(entry);

      const want = (src: string) => (low ? lowSrc(src) : src);
      const fetch = (src: string, data: boolean, done: (t: THREE.Texture) => void) => {
        const attempt = (url: string, fallback?: string) =>
          loader.load(
            url,
            (tex) => {
              tex.colorSpace = data ? THREE.NoColorSpace : THREE.SRGBColorSpace;
              tex.anisotropy = 8;
              tex.wrapS = THREE.ClampToEdgeWrapping;
              tex.wrapT = THREE.ClampToEdgeWrapping;
              tex.needsUpdate = true;
              entry.tex.push(tex);
              done(tex);
            },
            undefined,
            () => {
              /* A low variant that was never baked: use the full one.
                 Nothing there at all: the scene keeps its shader view
                 and nothing in the room notices. */
              if (fallback) attempt(fallback);
            },
          );
        attempt(want(src), low ? src : undefined);
      };

      pending.push(() => {
        if (isLit) {
          let got = 0;
          const finish = () => {
            if (++got < 2) return;
            entry.loaded = true;
            if (shown === spec.scene) refresh();
          };
          const sm = mat as THREE.ShaderMaterial;
          fetch(layer.src, false, (tex) => {
            sm.uniforms.uAlbedo.value = tex;
            finish();
          });
          fetch(layer.aux as string, true, (tex) => {
            sm.uniforms.uAux.value = tex;
            finish();
          });
        } else {
          fetch(layer.src, false, (tex) => {
            if (!layer.rect) {
              const img = tex.image as { width: number; height: number };
              const aspect = img && img.height ? img.width / img.height : 16 / 9;
              const { w, h } = fitPlane(depth, aspect);
              mesh.scale.set(w, h, 1);
            }
            const bm = mat as THREE.MeshBasicMaterial;
            bm.map = tex;
            bm.needsUpdate = true;
            entry.loaded = true;
            if (shown === spec.scene) refresh();
          });
        }
      });
    });

    primes.set(spec.scene, pending);
    jobsOf.set(spec.scene, pending.slice());
  }

  /**
   * Whether a scene can replace the shader view.
   *
   * A photograph scene only needs its backdrop — its nearer layers
   * are cutouts, and a scene that had those and not the base would
   * switch the shader off and leave you looking through a few
   * branches at nothing. A baked scene needs every layer, or it
   * would switch over with a city missing its skyline.
   */
  const isReady = (scene: number) => {
    const live = byScene.get(scene);
    const spec = specOf.get(scene);
    if (!live || !spec) return false;
    const images = live.filter((l) => l.fetched);
    if (!images.length) return false;
    return spec.sky !== undefined ? images.every((l) => l.loaded) : images[0].loaded;
  };

  function refresh() {
    const ready = shown >= 0 && isReady(shown);
    for (const [s, live] of byScene) {
      const on = s === shown && ready;
      for (const l of live) l.mesh.visible = on;
    }
  }

  /**
   * Let go of scenes nobody is looking at.
   *
   * A baked scene is tens of megabytes of texture, and somebody
   * clicking through all ten windows would otherwise end up holding
   * every one of them. The current scene and the one before it stay;
   * anything older gives its textures back and is fetched again if
   * it is ever shown again.
   */
  function evict() {
    for (const [s, live] of byScene) {
      if (s === shown || s === previous) continue;
      const fetchedAny = live.some((l) => l.tex.length);
      if (!fetchedAny) continue;
      for (const l of live) {
        for (const t of l.tex) t.dispose();
        l.tex = [];
        if (l.fetched) l.loaded = false;
        if (l.mat instanceof THREE.ShaderMaterial && l.mat.uniforms.uAlbedo) {
          l.mat.uniforms.uAlbedo.value = blank;
          l.mat.uniforms.uAux.value = blank;
        } else if (l.mat instanceof THREE.MeshBasicMaterial) {
          l.mat.map = null;
          l.mat.needsUpdate = true;
        }
        l.mesh.visible = false;
      }
      primes.set(s, (jobsOf.get(s) ?? []).slice());
    }
  }

  return {
    group,
    ready: isReady,
    prime: (scene) => {
      const jobs = primes.get(scene);
      if (!jobs || !jobs.length) return;
      primes.set(scene, []);
      for (const run of jobs) run();
    },
    show: (scene) => {
      if (shown === scene) {
        refresh();
        return;
      }
      if (shown >= 0) previous = shown;
      shown = scene;
      refresh();
      evict();
    },
    tick: (t) => {
      if (shown < 0) return;
      const live = byScene.get(shown);
      if (!live) return;
      for (const l of live) {
        if (!l.sway || !l.mesh.visible) continue;
        l.mesh.position.x = l.homeX + Math.sin(t * 0.21 + l.depth) * l.sway;
      }
    },
    tint: (c) => {
      for (const live of byScene.values())
        for (const l of live) if (l.mat instanceof THREE.MeshBasicMaterial) l.mat.color.copy(c);
    },
    env: (e) => {
      shared.uLight.value.copy(e.light);
      shared.uHaze.value.copy(e.haze);
      shared.uTop.value.copy(e.top);
      shared.uMid.value.copy(e.mid);
      shared.uBot.value.copy(e.bot);
      shared.uDay.value = e.day;
      shared.uStars.value = e.stars;
      shared.uLights.value = e.lights;
      shared.uTime.value = e.time;
    },
    lit: (scene) => specOf.get(scene)?.sky !== undefined,
    dispose: () => {
      for (const o of owned) o.dispose();
      for (const live of byScene.values()) for (const l of live) for (const t of l.tex) t.dispose();
      blank.dispose();
    },
  };
}

/**
 * What hangs behind the glass, per scene.
 *
 * Drop files in at these paths and the scene switches from the
 * shader to the photographs by itself — there is no flag to flip.
 * Remove them and it switches back.
 */
/*
 * The baked scenes share three planes. The rects are the part of each
 * plane the window ever shows, read off a labelled grid rendered from
 * every shot on desktop and phone, with margin for pointer drift. Keep
 * them in step with tools/vistas/common.py, which bakes to the same
 * numbers; the images do not carry them.
 */
const NEAR: Pick<VistaLayer, "depth" | "rect"> = { depth: 1.2, rect: [0.13, 0.05, 0.87, 0.7] };
const MID: Pick<VistaLayer, "depth" | "rect"> = { depth: 3.5, rect: [0.18, 0.07, 0.82, 0.58] };
const FAR: Pick<VistaLayer, "depth" | "rect"> = { depth: 8.0, rect: [0.21, 0.09, 0.79, 0.5] };
const SKY_DEPTH = 16;

/** A baked scene's three layers, by folder, with their haze. */
function baked(scene: number, dir: string, haze: { far: [number, number]; mid: [number, number]; near: [number, number] }): VistaSpec {
  const at = (name: string) => ({ src: `/images/vista/${dir}/${name}.webp`, aux: `/images/vista/${dir}/${name}.aux.webp` });
  return {
    scene,
    sky: SKY_DEPTH,
    layers: [
      { ...FAR, ...at("far"), haze: haze.far },
      { ...MID, ...at("mid"), haze: haze.mid },
      { ...NEAR, ...at("near"), haze: haze.near },
    ],
  };
}

export const VISTA_SPECS: VistaSpec[] = [
  baked(0, "city", { far: [0.32, 0.55], mid: [0.12, 0.45], near: [0.02, 0] }),
  {
    scene: 4, // Forest
    layers: [
      /* 1.8m back is the trade. Further gives stronger parallax
         but the plane grows linearly with depth, and a photograph
         spread over a wider plane shows fewer of its own pixels
         through the same 3.6m of glass. Here it lands at roughly
         250 pixels per metre — crisp at any screen size — and
         still slides a fifth of the camera's travel against the
         window frame, which is plenty to read as distance. */
      { src: "/images/vista/forest/far.webp", depth: 1.8, sway: 0.01 },
    ],
  },
];
