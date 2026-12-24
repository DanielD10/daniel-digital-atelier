/**
 * The demo runner — a side-on athlete on a night road, drawn
 * procedurally so the page needs no video asset and no camera.
 *
 * The camera tracks the runner, so the world slides left at running
 * pace. The runner reports that as `worldVel`, and the effect engine
 * treats it exactly like still air in camera mode. Same physics,
 * different camera.
 */

import type { Finish, Unit } from "@/lib/nertia";
import type { Emitter, Vec } from "./effects";
import { scratch } from "./fxkit";

type Pt = Vec;

const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const norm = (a: Pt): Pt => {
  const m = Math.hypot(a.x, a.y) || 1;
  return { x: a.x / m, y: a.y / m };
};
/** angle measured from straight down, positive = forward (+x) */
const dir = (a: number): Pt => ({ x: Math.sin(a), y: Math.cos(a) });

type Limb = { a: Pt; b: Pt; c: Pt; foot?: Pt };

export type SceneFrame = { W: number; H: number; groundY: number; Hb: number; runSpeed: number };

/* ─────────────────────────── the world ─────────────────────────── */

type Building = { x: number; w: number; h: number; lit: number[] };

export class DemoScene {
  private phase = 0;
  private scroll = 0;
  private skyline: Building[] = [];
  private skylineWidth = 0;
  private sheen = 0;
  /** which foot is down, per runner — a change is a touchdown */
  private planted = new Map<number, "near" | "far">();

  constructor() {
    // A generic skyline with one needle-and-saucer tower — a nod to
    // San Antonio's skyline without reproducing any one building.
    let x = 0;
    for (let i = 0; i < 26; i++) {
      const w = 0.03 + Math.random() * 0.05;
      const h = 0.04 + Math.random() * 0.1;
      const lit: number[] = [];
      for (let j = 0; j < 6; j++) lit.push(Math.random());
      this.skyline.push({ x, w, h, lit });
      x += w + 0.004 + Math.random() * 0.012;
    }
    this.skylineWidth = x;
  }

  /**
   * Advances the clock and draws the world. Call once per frame, then
   * `runner()` once per athlete, back to front.
   */
  beginFrame(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    dt: number,
    finish: Finish,
    active: boolean,
  ): SceneFrame {
    // the road gets a real strip of the frame, so footwear effects have
    // room to land above the caption
    const groundY = H * 0.83;
    // body height: fit the frame on phones and wide desktops alike
    const Hb = Math.min(H * 0.58, W * 0.92);
    const runSpeed = Hb * 1.55; // px/s the world slides by
    const cadence = 1.42; // full gait cycles per second

    this.phase += dt * Math.PI * 2 * cadence;
    this.scroll += runSpeed * dt;
    this.sheen += dt;

    this.drawWorld(ctx, W, H, groundY, finish, active);
    return { W, H, groundY, Hb, runSpeed };
  }

  /**
   * Draws one runner and returns the emitter its garment drives.
   * `depth` < 1 puts them further back: smaller, higher on the road,
   * and the world slides past them a touch slower (parallax).
   */
  runner(
    ctx: CanvasRenderingContext2D,
    f: SceneFrame,
    unit: Unit,
    finish: Finish,
    active: boolean,
    opts: { slot: number; x: number; depth: number; phase: number },
  ): Emitter {
    const Hb = f.Hb * opts.depth;
    const groundY = f.groundY - (1 - opts.depth) * f.Hb * 0.22;
    const runSpeed = f.runSpeed * opts.depth;
    const hipX = opts.x;
    const r = this.pose(this.phase + opts.phase, Hb);

    // pin the lower foot to the road — that is what makes the stride
    // bounce, rather than a hand-tuned sine bob
    const lowest = Math.max(r.nearLeg.c.y, r.farLeg.c.y);
    const footPad = Hb * 0.03;
    const off: Pt = { x: hipX, y: groundY - footPad - lowest };
    const T = (p: Pt) => add(p, off);
    const near = mapLimb(r.nearLeg, T);
    const far = mapLimb(r.farLeg, T);
    const nearArm = mapLimb(r.nearArm, T);
    const farArm = mapLimb(r.farArm, T);
    const hip = T(r.hip);
    const sh = T(r.shoulder);
    const head = T(r.head);

    // contact shadow, tight under the planted foot and wide under the body
    ctx.save();
    ctx.scale(1, 0.1);
    for (const [rad, al] of [
      [Hb * 0.34, 0.5],
      [Hb * 0.16, 0.45],
    ] as [number, number][]) {
      const sg = ctx.createRadialGradient(hipX, groundY / 0.1, 0, hipX, groundY / 0.1, rad);
      sg.addColorStop(0, `rgba(0,0,0,${al})`);
      sg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = sg;
      ctx.fillRect(hipX - rad, groundY / 0.1 - rad, rad * 2, rad * 2);
    }
    ctx.restore();

    // One dark athlete, lit from behind. Every part is a smooth tapered
    // shape filled in one tone, so the body reads as a single figure, and
    // a thin rim of light traces its back and top edges.
    const back = opts.depth < 1;
    const lean = r.lean;
    const fwd: Pt = { x: Math.cos(lean), y: Math.sin(lean) };
    const upV: Pt = { x: Math.sin(lean), y: -Math.cos(lean) };
    const region = unit.region;

    const torso = torsoPath(hip, sh, lean, Hb);
    const fill = this.garmentFill(ctx, hip, sh, Hb, finish);
    const shortLen = region === "bottom" ? (unit.inseam ?? 0.36) : 0.4;

    const top = head.y - Hb * 0.08;
    const bodyTone = (dim: number) => {
      const g = ctx.createLinearGradient(0, top, 0, groundY);
      g.addColorStop(0, tone("#1d1d24", dim));
      g.addColorStop(0.55, tone("#17171d", dim));
      g.addColorStop(1, tone("#111115", dim));
      return g;
    };
    const nearTone = bodyTone(back ? 0.8 : 1);
    const farTone = bodyTone(back ? 0.5 : 0.62);
    // the half of the kit this unit isn't: plain black technical fabric
    const kit = back ? "#18181e" : "#1e1e25";

    const farArmP = armPath(farArm, Hb);
    const farLegP = legPath(far, Hb);
    const nearArmP = armPath(nearArm, Hb);
    const nearLegP = legPath(near, Hb);
    const neckP = new Path2D();
    taper(neckP, add(sh, mul(fwd, Hb * 0.012)), add(head, add(mul(upV, -Hb * 0.036), mul(fwd, -Hb * 0.014))), Hb * 0.026, Hb * 0.021);
    const headP = headPath(head, lean, Hb);
    const heroShoe = region === "feet";
    const farShoe = shoePaths(far, Hb, heroShoe ? 1.14 : 1);
    const nearShoe = shoePaths(near, Hb, heroShoe ? 1.14 : 1);
    const farShort = shortPath(hip, far, shortLen, Hb, lean);
    const nearShort = shortPath(hip, near, shortLen, Hb, lean);
    const farSleeve = unit.sleeves ? sleevePath(farArm, Hb) : null;
    const nearSleeve = unit.sleeves ? sleevePath(nearArm, Hb) : null;

    ctx.save();
    // far side first, a shade darker
    ctx.fillStyle = farTone;
    ctx.fill(farArmP);
    ctx.fill(farLegP);
    this.drawShoe(ctx, farShoe, Hb, finish, heroShoe, 0.72);
    ctx.fillStyle = region === "bottom" ? fill : kit;
    ctx.fill(farShort);
    if (region === "bottom") this.shade(ctx, farShort, 0.35);
    if (farSleeve) {
      ctx.fillStyle = region === "top" ? fill : kit;
      ctx.fill(farSleeve);
      this.shade(ctx, farSleeve, 0.35);
    }

    // torso, neck, head
    ctx.fillStyle = nearTone;
    ctx.fill(torso.path);
    ctx.fill(neckP);
    ctx.fill(headP);
    if (region === "head") this.drawHeadgear(ctx, head, lean, Hb, finish, unit.headgear ?? "cap");

    // near leg, then the short over it, then the top over the waist
    ctx.fillStyle = nearTone;
    ctx.fill(nearLegP);
    this.drawShoe(ctx, nearShoe, Hb, finish, heroShoe, 1);
    ctx.fillStyle = region === "bottom" ? fill : kit;
    ctx.fill(nearShort);
    if (region === "bottom") this.garmentSheenStroke(ctx, near, Hb, finish);
    ctx.fillStyle = region === "top" ? fill : kit;
    ctx.fill(torso.garment);
    if (region === "top") this.garmentSheen(ctx, torso.garment, hip, sh, Hb, finish);
    else this.fabricFold(ctx, torso.garment, hip, sh, Hb);

    // near arm in front of everything
    ctx.fillStyle = nearTone;
    ctx.fill(nearArmP);
    if (nearSleeve) {
      ctx.fillStyle = region === "top" ? fill : kit;
      ctx.fill(nearSleeve);
    }
    ctx.restore();

    // the rim: the outer silhouette's back and top edges, plus a fainter
    // line down the near arm and leg so they separate from the body
    const outline = [farArmP, farLegP, farShoe.all, farShort, torso.path, torso.garment, neckP, headP, nearLegP, nearShoe.all, nearShort, nearArmP];
    if (farSleeve) outline.push(farSleeve);
    if (nearSleeve) outline.push(nearSleeve);
    const box = { x: hipX - Hb * 0.62, y: head.y - Hb * 0.16, w: Hb * 1.24, h: groundY - head.y + Hb * 0.22 };
    const rimCol = active ? mixHex(finish.accent, "#c6cedd", 0.6) : "#9aa4b8";
    const k = Hb * 0.0075;
    this.rim(ctx, outline, box, { x: k * 2.4, y: k * 1.7 }, rimCol, back ? 0.08 : 0.13);
    this.rim(ctx, outline, box, { x: k, y: k * 0.7 }, rimCol, back ? 0.32 : 0.52);
    this.rim(ctx, [nearArmP, nearLegP], box, { x: k * 0.9, y: k * 0.6 }, rimCol, back ? 0.1 : 0.18);

    // where each shoe sits, and whether one just touched down
    const footAt = (l: Limb): Pt => (l.foot ? lerp(l.c, l.foot, 0.45) : l.c);
    const planted: "near" | "far" = r.nearLeg.c.y >= r.farLeg.c.y ? "near" : "far";
    const strikes: Pt[] = [];
    const was = this.planted.get(opts.slot);
    if (was && planted !== was) {
      const ft = footAt(planted === "near" ? near : far);
      strikes.push({ x: ft.x, y: groundY - footPad * 0.2 });
    }
    this.planted.set(opts.slot, planted);

    let emitPath: Pt[];
    if (region === "top") emitPath = torso.back;
    else if (region === "bottom") emitPath = shortsHem(hip, near, far, Hb, lean, shortLen);
    else if (region === "feet") emitPath = [footAt(far), footAt(near)];
    else emitPath = [];

    // the head as a circle, for headwear effects
    const up = upV;
    const headR = Hb * 0.064;
    if (region === "head") {
      for (let i = 0; i <= 6; i++) {
        const th = -1.25 + (i / 6) * 2.5;
        emitPath.push({
          x: head.x + up.x * Math.cos(th) * headR + fwd.x * Math.sin(th) * headR,
          y: head.y + up.y * Math.cos(th) * headR + fwd.y * Math.sin(th) * headR,
        });
      }
    }

    // the whole body as capsules, for full-body effects
    const limb = (l: Limb, r0: number, r1: number, r2: number): [Pt, Pt, number][] => {
      const out: [Pt, Pt, number][] = [
        [l.a, l.b, Hb * r0],
        [l.b, l.c, Hb * r1],
      ];
      if (l.foot) out.push([l.c, l.foot, Hb * r2]);
      return out;
    };
    const neckTop = add(head, add(mul(upV, -Hb * 0.036), mul(fwd, -Hb * 0.014)));
    const body: [Pt, Pt, number][] = [
      ...limb(far, 0.048, 0.034, 0.022),
      ...limb(farArm, 0.026, 0.018, 0),
      [hip, sh, Hb * 0.064],
      [sh, neckTop, Hb * 0.023],
      [head, head, Hb * 0.058],
      ...limb(near, 0.048, 0.034, 0.022),
      ...limb(nearArm, 0.026, 0.018, 0),
    ];
    // the worn piece's exact shape, for effects that burn off the fabric
    const garment =
      region === "top"
        ? [torso.garment, ...(nearSleeve ? [nearSleeve] : []), ...(farSleeve ? [farSleeve] : [])]
        : region === "bottom"
          ? [nearShort, farShort]
          : region === "feet"
            ? [nearShoe.all, farShoe.all]
            : [headP];

    // body moves only vertically on screen — the stride's bounce
    return {
      path: emitPath,
      scale: Hb * 0.24,
      bodyVel: { x: 0, y: 0 },
      worldVel: { x: -runSpeed, y: 0 },
      strikes,
      head: { c: head, r: headR, up, fwd, front: false },
      core: add(lerp(hip, sh, 0.62), mul(fwd, Hb * 0.02)),
      chip:
        region === "top"
          ? add(lerp(hip, sh, 0.66), mul(fwd, Hb * 0.045))
          : region === "bottom"
            ? add(lerp(near.a, near.b, shortLen * 0.6), mul(fwd, Hb * 0.03))
            : region === "feet"
              ? footAt(near)
              : add(head, add(mul(fwd, headR * 0.7), mul(up, headR * 0.45))),
      body,
      silhouette: outline,
      garment,
      knees: [far.b, near.b],
      region,
      torso: { neck: sh, pelvis: hip, lSh: sh, rSh: sh, up, fwd, side: true },
    };
  }

  /**
   * Rim light: the silhouette minus itself shifted away from the light
   * leaves a thin crescent on the edges that face it. Added, not painted,
   * so it reads as light catching the edge.
   */
  private rimCanvas: HTMLCanvasElement | null = null;
  private rim(
    ctx: CanvasRenderingContext2D,
    parts: Path2D[],
    box: { x: number; y: number; w: number; h: number },
    off: Pt,
    color: string,
    alpha: number,
  ) {
    const c = (this.rimCanvas = scratch(this.rimCanvas, box.w, box.h));
    const g = c.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, c.width, c.height);
    g.setTransform(1, 0, 0, 1, -box.x, -box.y);
    g.fillStyle = color;
    for (const p of parts) g.fill(p);
    g.globalCompositeOperation = "destination-out";
    g.setTransform(1, 0, 0, 1, -box.x + off.x, -box.y + off.y);
    g.fillStyle = "#000";
    for (const p of parts) g.fill(p);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    ctx.drawImage(c, box.x, box.y);
    ctx.restore();
  }

  /** a soft shadow over the lower half of a piece, so it has volume */
  private shade(ctx: CanvasRenderingContext2D, clip: Path2D, a: number) {
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = "#000";
    ctx.fill(clip);
    ctx.restore();
  }

  /** a faint highlight down the back of plain fabric, so the kit isn't flat */
  private fabricFold(ctx: CanvasRenderingContext2D, clip: Path2D, hip: Pt, sh: Pt, Hb: number) {
    ctx.save();
    ctx.clip(clip);
    const g = ctx.createLinearGradient(hip.x - Hb * 0.09, 0, hip.x + Hb * 0.06, 0);
    g.addColorStop(0, "rgba(255,255,255,0.07)");
    g.addColorStop(0.4, "rgba(255,255,255,0)");
    g.addColorStop(1, "rgba(0,0,0,0.18)");
    ctx.fillStyle = g;
    ctx.fillRect(hip.x - Hb * 0.2, sh.y - Hb * 0.1, Hb * 0.4, hip.y - sh.y + Hb * 0.2);
    ctx.restore();
  }

  /** A running shoe: upper, midsole and outsole, with the finish on the hero pair. */
  private drawShoe(
    ctx: CanvasRenderingContext2D,
    s: ShoeParts,
    Hb: number,
    finish: Finish,
    hero: boolean,
    light: number,
  ) {
    ctx.save();
    ctx.fillStyle = hero ? this.shoeFill(ctx, s.heel.x, s.heel.y, Hb, finish) : tone("#2a2a31", light);
    ctx.fill(s.upper);
    ctx.fillStyle = hero ? tone("#efe9de", light) : tone("#3a3a42", light);
    ctx.fill(s.sole);
    ctx.fillStyle = hero ? tone("#2b2a2f", light) : tone("#121216", light);
    ctx.fill(s.outsole);
    // one reflective line along the midsole
    ctx.strokeStyle = hero ? "rgba(255,255,255,0.85)" : "rgba(255,92,26,0.75)";
    ctx.lineWidth = Math.max(1, Hb * 0.004);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(s.stripe[0].x, s.stripe[0].y);
    ctx.lineTo(s.stripe[1].x, s.stripe[1].y);
    ctx.stroke();
    if (hero) {
      // the chip lives in the heel tab: a small lit tag says so
      ctx.fillStyle = "rgba(255,248,235,0.95)";
      ctx.beginPath();
      ctx.arc(s.tab.x, s.tab.y, Math.max(1.2, Hb * 0.0055), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** A cap, visor, beanie or headband, in the unit's finish. */
  private drawHeadgear(
    ctx: CanvasRenderingContext2D,
    head: Pt,
    lean: number,
    Hb: number,
    finish: Finish,
    kind: "cap" | "band" | "visor" | "beanie",
  ) {
    const rx = Hb * 0.058;
    const ry = Hb * 0.066;
    const fill = this.shoeFill(ctx, head.x, head.y, Hb, finish);
    ctx.save();
    ctx.translate(head.x, head.y);
    ctx.rotate(lean);
    if (kind === "cap" || kind === "visor") {
      // brim first, poking out over the face
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.ellipse(rx * 0.95, -ry * 0.12, rx * 0.62, ry * 0.12, 0.08, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.ellipse(0, 0, rx * 1.04, ry * 1.04, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = fill;
    // the area each piece covers, in head-local coordinates
    const cover: [number, number] =
      kind === "cap" ? [-1.2, -0.15] : kind === "beanie" ? [-1.2, 0.02] : kind === "visor" ? [-0.42, -0.14] : [-0.62, -0.26];
    ctx.fillRect(-rx * 1.2, ry * cover[0], rx * 2.4, ry * (cover[1] - cover[0]));
    if (kind === "cap") {
      // seam and button
      ctx.strokeStyle = "rgba(0,0,0,0.25)";
      ctx.lineWidth = Math.max(1, Hb * 0.003);
      ctx.beginPath();
      ctx.moveTo(0, -ry * 1.05);
      ctx.quadraticCurveTo(rx * 0.25, -ry * 0.6, rx * 0.2, -ry * 0.16);
      ctx.stroke();
    } else if (kind === "beanie") {
      // the folded cuff, with knit ribs
      ctx.fillStyle = "rgba(0,0,0,0.22)";
      ctx.fillRect(-rx * 1.2, -ry * 0.3, rx * 2.4, ry * 0.32);
      ctx.strokeStyle = "rgba(0,0,0,0.25)";
      ctx.lineWidth = Math.max(1, Hb * 0.0025);
      ctx.beginPath();
      for (let x = -rx; x < rx; x += rx * 0.18) {
        ctx.moveTo(x, -ry * 0.28);
        ctx.lineTo(x, ry * 0.0);
      }
      ctx.stroke();
    }
    // sheen
    const f = (this.sheen % 2.6) / 2.6;
    const g = ctx.createLinearGradient(-rx + f * rx * 3, 0, -rx + f * rx * 3 + rx * 0.6, 0);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.5, finish.id === "full-reflect" ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.35)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = g;
    ctx.fillRect(-rx * 1.2, ry * cover[0], rx * 2.4, ry * (cover[1] - cover[0]));
    ctx.restore();
  }

  /** The shoe's iridescence, sliding along the ground line as it runs. */
  private shoeFill(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    Hb: number,
    finish: Finish,
  ): CanvasGradient {
    const g = ctx.createLinearGradient(x - Hb * 0.32, y - Hb * 0.1, x + Hb * 0.32, y);
    const shift = frac(this.sheen * 0.35);
    const stops: [number, string][] = [];
    finish.ramp.forEach((c, i) => {
      const n = finish.ramp.length;
      stops.push([frac((i / n) * 0.5 + shift * 0.5), c]);
      stops.push([frac((i / n) * 0.5 + 0.5 + shift * 0.5), c]);
    });
    stops.sort((p, q) => p[0] - q[0]);
    for (const [o, c] of stops) g.addColorStop(o, c);
    return g;
  }

  /* ─────────────────────── gait ─────────────────────── */

  private pose(phi: number, Hb: number) {
    const thighL = Hb * 0.245;
    const shinL = Hb * 0.25;
    const upperL = Hb * 0.17;
    const foreL = Hb * 0.155;
    const torsoL = Hb * 0.3;
    const lean = 0.17;

    const hip: Pt = { x: 0, y: 0 };
    const shoulder = add(hip, { x: Math.sin(lean) * torsoL, y: -Math.cos(lean) * torsoL });
    const head = add(shoulder, { x: Math.sin(lean) * Hb * 0.1 + Hb * 0.02, y: -Hb * 0.1 });

    const leg = (p: number): Limb => {
      const th = 0.56 * Math.sin(p) - 0.06;
      const kn = 0.26 + 1.2 * Math.pow(Math.max(0, Math.cos(p + 0.45)), 1.4);
      const knee = add(hip, mul(dir(th), thighL));
      const shinA = th - kn;
      const ankle = add(knee, mul(dir(shinA), shinL));
      // foot points forward, toes dropping through swing
      const footA = shinA + Math.PI / 2 + 0.15 * Math.sin(p);
      const foot = add(ankle, mul(dir(footA), Hb * 0.075));
      return { a: hip, b: knee, c: ankle, foot };
    };

    const arm = (p: number): Limb => {
      const ua = 0.78 * Math.sin(p) - 0.05;
      const fa = ua + 1.5 + 0.22 * Math.sin(p);
      const elbow = add(shoulder, mul(dir(ua), upperL));
      const hand = add(elbow, mul(dir(fa), foreL));
      return { a: shoulder, b: elbow, c: hand };
    };

    return {
      hip,
      shoulder,
      head,
      lean,
      nearLeg: leg(phi),
      farLeg: leg(phi + Math.PI),
      // arms swing opposite their own-side leg
      nearArm: arm(phi + Math.PI),
      farArm: arm(phi),
    };
  }

  /* ─────────────────────── world ─────────────────────── */

  private drawWorld(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    groundY: number,
    finish: Finish,
    active: boolean,
  ) {
    const sky = ctx.createLinearGradient(0, 0, 0, groundY);
    sky.addColorStop(0, "#070708");
    sky.addColorStop(0.75, "#0d0d11");
    sky.addColorStop(1, "#15141a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, groundY);

    // horizon glow takes the finish's color once a unit is live
    const glow = ctx.createRadialGradient(W * 0.5, groundY, 0, W * 0.5, groundY, W * 0.7);
    glow.addColorStop(0, hexA(finish.accent, active ? 0.16 : 0.06));
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, groundY);

    // skyline, slow parallax
    const unitW = Math.max(W, 700);
    const span = this.skylineWidth * unitW;
    const sx = -((this.scroll * 0.06) % span);
    ctx.fillStyle = "#0e0e12";
    for (let rep = 0; rep < 3; rep++) {
      const base = sx + rep * span;
      if (base > W) break;
      for (const b of this.skyline) {
        const x = base + b.x * unitW;
        const w = b.w * unitW;
        if (x > W || x + w < 0) continue;
        const h = b.h * H;
        ctx.fillRect(x, groundY - h, w, h);
        // a few lit windows
        ctx.fillStyle = "rgba(255,190,120,0.16)";
        for (let j = 0; j < b.lit.length; j++) {
          if (b.lit[j] > 0.55) continue;
          ctx.fillRect(x + w * (0.2 + (j % 2) * 0.45), groundY - h + h * (0.15 + j * 0.13), 2, 2);
        }
        ctx.fillStyle = "#0e0e12";
      }
      // the needle-and-saucer tower
      const tx = base + span * 0.42;
      if (tx > -60 && tx < W + 60) {
        const th = H * 0.36;
        ctx.fillRect(tx - 3, groundY - th, 6, th);
        ctx.beginPath();
        ctx.ellipse(tx, groundY - th, 22, 9, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(tx - 1, groundY - th - 30, 2, 24);
        ctx.fillStyle = "rgba(255,92,26,0.8)";
        ctx.fillRect(tx - 1.5, groundY - th - 32, 3, 3);
        ctx.fillStyle = "#0e0e12";
      }
    }

    // road
    const road = ctx.createLinearGradient(0, groundY, 0, H);
    road.addColorStop(0, "#111115");
    road.addColorStop(1, "#060607");
    ctx.fillStyle = road;
    ctx.fillRect(0, groundY, W, H - groundY);

    ctx.strokeStyle = "rgba(239,234,225,0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, groundY + 0.5);
    ctx.lineTo(W, groundY + 0.5);
    ctx.stroke();

    // lane dashes — nearer rows move faster
    const rows = [0.25, 0.55, 0.9];
    rows.forEach((r, i) => {
      const y = groundY + (H - groundY) * r;
      const speed = 1 + i * 0.6;
      const dash = 46 + i * 30;
      const gap = 70 + i * 50;
      const period = dash + gap;
      const o = -((this.scroll * speed) % period);
      ctx.strokeStyle = `rgba(239,234,225,${0.08 + i * 0.04})`;
      ctx.lineWidth = 1 + i;
      ctx.beginPath();
      for (let x = o; x < W; x += period) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + dash, y);
      }
      ctx.stroke();
    });
  }

  /* ─────────────────────── garment ─────────────────────── */

  /** Iridescence: the ramp slides across the fabric as the body moves. */
  private garmentFill(
    ctx: CanvasRenderingContext2D,
    hip: Pt,
    sh: Pt,
    Hb: number,
    finish: Finish,
  ): CanvasGradient {
    const shift = frac(this.sheen * 0.18 + Math.sin(this.phase) * 0.06);
    const a = Math.sin(this.phase * 0.5) * 0.3;
    const cx = (hip.x + sh.x) / 2;
    const cy = (hip.y + sh.y) / 2;
    const L = Hb * 0.35;
    const g = ctx.createLinearGradient(
      cx - Math.cos(0.9 + a) * L,
      cy - Math.sin(0.9 + a) * L,
      cx + Math.cos(0.9 + a) * L,
      cy + Math.sin(0.9 + a) * L,
    );
    const ramp = finish.ramp;
    const stops: [number, string][] = [];
    const n = ramp.length;
    for (let rep = 0; rep < 2; rep++) {
      for (let i = 0; i < n; i++) {
        const o = (i / n) * 0.5 + rep * 0.5 + shift * 0.5;
        stops.push([frac(o), ramp[i]]);
      }
    }
    stops.sort((p, q) => p[0] - q[0]);
    for (const [o, c] of stops) g.addColorStop(o, c);
    return g;
  }

  private garmentSheen(
    ctx: CanvasRenderingContext2D,
    clip: Path2D,
    hip: Pt,
    sh: Pt,
    Hb: number,
    finish: Finish,
  ) {
    ctx.save();
    ctx.clip(clip);
    const reflect = finish.id === "full-reflect";
    // a band of light travelling down the fabric; on Full Reflect it
    // is a headlight, and the fabric goes white-hot under it
    const period = reflect ? 2.4 : 3.2;
    const f = (this.sheen % period) / period;
    const y = sh.y - Hb * 0.1 + f * Hb * 0.55;
    const g = ctx.createLinearGradient(0, y - Hb * 0.08, 0, y + Hb * 0.08);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.5, `rgba(255,255,255,${reflect ? 0.85 : 0.28})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.globalCompositeOperation = reflect ? "lighter" : "screen";
    ctx.fillStyle = g;
    ctx.fillRect(hip.x - Hb * 0.3, sh.y - Hb * 0.2, Hb * 0.6, Hb * 0.7);

    if (finish.id === "deep-space") {
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = "rgba(255,255,255,0.8)";
      for (let i = 0; i < 9; i++) {
        const tw = Math.sin(this.sheen * 3 + i * 1.7);
        if (tw < 0.2) continue;
        const px = hip.x - Hb * 0.06 + ((i * 37) % 13) / 13 * Hb * 0.14;
        const py = sh.y + ((i * 53) % 17) / 17 * Hb * 0.3;
        ctx.globalAlpha = tw;
        ctx.fillRect(px, py, 1.5, 1.5);
      }
    }
    ctx.restore();
  }

  private garmentSheenStroke(ctx: CanvasRenderingContext2D, leg: Limb, Hb: number, finish: Finish) {
    if (finish.id !== "bone-pearl") return;
    const f = (Math.sin(this.sheen * 2) + 1) / 2;
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.strokeStyle = `rgba(255,255,255,${0.12 + f * 0.18})`;
    ctx.lineWidth = Hb * 0.02;
    ctx.lineCap = "round";
    const m = lerp(leg.a, leg.b, 0.15);
    const e = lerp(leg.a, leg.b, 0.28);
    ctx.beginPath();
    ctx.moveTo(m.x - Hb * 0.015, m.y);
    ctx.lineTo(e.x - Hb * 0.015, e.y);
    ctx.stroke();
    ctx.restore();
  }
}

/* ─────────────────────────── drawing helpers ─────────────────── */

function mapLimb(l: Limb, T: (p: Pt) => Pt): Limb {
  return { a: T(l.a), b: T(l.b), c: T(l.c), foot: l.foot ? T(l.foot) : undefined };
}

function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * A tapered capsule added to a path: two circles joined by their outer
 * tangents. Every limb is a chain of these, so the joints are smooth and
 * the body reads as one figure rather than a stack of parts.
 */
function taper(p: Path2D, a: Pt, b: Pt, ra: number, rb: number) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy) || 1e-3;
  const ang = Math.atan2(dy, dx);
  const d = Math.asin(Math.max(-1, Math.min(1, (ra - rb) / L)));
  const a0 = ang + Math.PI / 2 + d;
  p.moveTo(a.x + Math.cos(a0) * ra, a.y + Math.sin(a0) * ra);
  p.arc(a.x, a.y, ra, a0, ang + (3 * Math.PI) / 2 - d);
  p.arc(b.x, b.y, rb, ang - Math.PI / 2 - d, ang + Math.PI / 2 + d);
  p.closePath();
}

function ellipseTo(p: Path2D, at: Pt, rx: number, ry: number, rot: number) {
  p.moveTo(at.x + Math.cos(rot) * rx, at.y + Math.sin(rot) * rx);
  p.ellipse(at.x, at.y, rx, ry, rot, 0, Math.PI * 2);
  p.closePath();
}

/** shoulder to fist: a deltoid that narrows to the elbow, a forearm, a loose fist */
function armPath(l: Limb, Hb: number): Path2D {
  const p = new Path2D();
  taper(p, l.a, l.b, Hb * 0.03, Hb * 0.02);
  taper(p, l.b, l.c, Hb * 0.02, Hb * 0.0145);
  const ax = norm(sub(l.c, l.b));
  ellipseTo(p, add(l.c, mul(ax, Hb * 0.015)), Hb * 0.021, Hb * 0.016, Math.atan2(ax.y, ax.x));
  return p;
}

/** hip to ankle: a thigh, and a calf that swells behind the shin before it narrows */
function legPath(l: Limb, Hb: number): Path2D {
  const p = new Path2D();
  taper(p, l.a, l.b, Hb * 0.057, Hb * 0.036);
  const shin = sub(l.c, l.b);
  let back = norm({ x: shin.y, y: -shin.x });
  if (l.foot) {
    const toe = sub(l.foot, l.c);
    if (back.x * toe.x + back.y * toe.y > 0) back = mul(back, -1);
  }
  const calf = add(lerp(l.b, l.c, 0.3), mul(back, Hb * 0.006));
  taper(p, l.b, calf, Hb * 0.036, Hb * 0.041);
  taper(p, calf, l.c, Hb * 0.041, Hb * 0.02);
  return p;
}

/** the cranium, and the face and jaw forward and below it */
function headPath(c: Pt, lean: number, Hb: number): Path2D {
  const p = new Path2D();
  const f: Pt = { x: Math.cos(lean), y: Math.sin(lean) };
  const u: Pt = { x: Math.sin(lean), y: -Math.cos(lean) };
  ellipseTo(p, add(c, add(mul(f, -Hb * 0.006), mul(u, Hb * 0.008))), Hb * 0.054, Hb * 0.057, lean);
  ellipseTo(p, add(c, add(mul(f, Hb * 0.02), mul(u, -Hb * 0.024))), Hb * 0.033, Hb * 0.03, lean + 0.35);
  return p;
}

type ShoeParts = { upper: Path2D; sole: Path2D; outsole: Path2D; all: Path2D; heel: Pt; tab: Pt; stripe: [Pt, Pt] };

/**
 * A running shoe around the ankle: outsole, a midsole that is thicker at
 * the heel and springs up at the toe, and an upper with a heel counter,
 * collar and tongue. Drawn in the foot's own frame, so it rolls through
 * the stride.
 */
function shoePaths(l: Limb, Hb: number, k: number): ShoeParts {
  const ankle = l.c;
  const toeDir = l.foot ? norm(sub(l.foot, ankle)) : { x: 1, y: 0 };
  let n: Pt = { x: -toeDir.y, y: toeDir.x };
  const toKnee = sub(l.b, l.c);
  if (n.x * toKnee.x + n.y * toKnee.y < 0) n = mul(n, -1);
  const Lx = Hb * 0.1 * k;
  const Ly = Hb * 0.1;
  const at = (x: number, y: number): Pt => add(ankle, add(mul(toeDir, x * Lx), mul(n, y * Ly)));
  const path = (pts: (Pt | [Pt, Pt])[], into: Path2D[]) => {
    for (const p of into) {
      const first = pts[0] as Pt;
      p.moveTo(first.x, first.y);
      for (let i = 1; i < pts.length; i++) {
        const q = pts[i];
        if (Array.isArray(q)) p.quadraticCurveTo(q[0].x, q[0].y, q[1].x, q[1].y);
        else p.lineTo(q.x, q.y);
      }
      p.closePath();
    }
  };
  const outsole = new Path2D();
  const sole = new Path2D();
  const upper = new Path2D();
  const all = new Path2D();
  path(
    [at(-0.28, -0.3), at(0.8, -0.3), [at(0.97, -0.3), at(1.0, -0.2)], at(0.97, -0.17), [at(0.92, -0.26), at(0.78, -0.26)], at(-0.3, -0.26), [at(-0.34, -0.29), at(-0.28, -0.3)]],
    [outsole, all],
  );
  path(
    [at(-0.32, -0.26), at(0.78, -0.26), [at(0.92, -0.26), at(0.97, -0.17)], at(0.95, -0.13), [at(0.6, -0.15), at(0.2, -0.14)], at(-0.3, -0.1), [at(-0.36, -0.16), at(-0.32, -0.26)]],
    [sole, all],
  );
  path(
    [at(-0.3, -0.11), [at(-0.37, 0.06), at(-0.26, 0.16)], [at(-0.1, 0.12), at(0.06, 0.17)], [at(0.32, 0.1), at(0.62, -0.02)], [at(0.92, -0.08), at(0.96, -0.13)], at(0.2, -0.14), at(-0.3, -0.11)],
    [upper, all],
  );
  return { upper, sole, outsole, all, heel: at(-0.3, 0), tab: at(-0.28, 0.1), stripe: [at(-0.24, -0.18), at(0.72, -0.2)] };
}

/**
 * One leg of the short: a tapered panel from the waistband to the hem,
 * following the thigh. Two of these read as shorts.
 */
function shortPath(hip: Pt, leg: Limb, len: number, Hb: number, lean: number): Path2D {
  const f: Pt = { x: Math.cos(lean), y: Math.sin(lean) };
  const up: Pt = { x: Math.sin(lean), y: -Math.cos(lean) };
  const waist = add(hip, mul(up, Hb * 0.03));
  const wBack = add(waist, mul(f, -Hb * 0.074));
  const wFront = add(waist, mul(f, Hb * 0.062));
  const hem = lerp(leg.a, leg.b, len);
  const m = Math.hypot(leg.b.x - leg.a.x, leg.b.y - leg.a.y) || 1;
  let n: Pt = { x: -(leg.b.y - leg.a.y) / m, y: (leg.b.x - leg.a.x) / m };
  if (n.x * f.x + n.y * f.y < 0) n = mul(n, -1);
  const hFront = add(hem, mul(n, Hb * 0.052));
  const hBack = add(hem, mul(n, -Hb * 0.052));
  const p = new Path2D();
  p.moveTo(wBack.x, wBack.y);
  p.lineTo(wFront.x, wFront.y);
  const mf = lerp(wFront, hFront, 0.5);
  p.quadraticCurveTo(mf.x + n.x * Hb * 0.008, mf.y + n.y * Hb * 0.008, hFront.x, hFront.y);
  p.lineTo(hBack.x, hBack.y);
  const mb = lerp(hBack, wBack, 0.5);
  p.quadraticCurveTo(mb.x - n.x * Hb * 0.012, mb.y - n.y * Hb * 0.012, wBack.x, wBack.y);
  p.closePath();
  return p;
}

/** a short sleeve over the top of the arm */
function sleevePath(arm: Limb, Hb: number): Path2D {
  const p = new Path2D();
  taper(p, arm.a, lerp(arm.a, arm.b, 0.45), Hb * 0.037, Hb * 0.029);
  return p;
}

/** darker (k < 1) or lighter (k > 1) */
function tone(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [16, 8, 0].map((s) => Math.max(0, Math.min(255, Math.round(((n >> s) & 255) * k))));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function mixHex(a: string, b: string, t: number): string {
  const p = parseInt(a.slice(1), 16);
  const q = parseInt(b.slice(1), 16);
  const c = [16, 8, 0].map((s) => Math.round(((p >> s) & 255) * (1 - t) + ((q >> s) & 255) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function torsoPath(hip: Pt, sh: Pt, lean: number, Hb: number) {
  // f: toward the chest; the torso axis runs hip → shoulder
  const f: Pt = { x: Math.cos(lean), y: Math.sin(lean) };
  const at = (t: number, side: number, w: number): Pt => {
    const p = lerp(hip, sh, t);
    return add(p, mul(f, side * w * Hb));
  };

  const path = new Path2D();
  const bHip = at(-0.05, -1, 0.07);
  const bMid = at(0.5, -1, 0.05);
  const bSh = at(1.0, -1, 0.06);
  const fSh = at(1.0, 1, 0.055);
  const chest = at(0.72, 1, 0.075);
  const belly = at(0.3, 1, 0.058);
  const fHip = at(-0.05, 1, 0.06);
  path.moveTo(bHip.x, bHip.y);
  path.quadraticCurveTo(bMid.x - Hb * 0.012, bMid.y, bSh.x, bSh.y);
  path.quadraticCurveTo((bSh.x + fSh.x) / 2, Math.min(bSh.y, fSh.y) - Hb * 0.03, fSh.x, fSh.y);
  path.quadraticCurveTo(chest.x + Hb * 0.01, chest.y, belly.x, belly.y);
  path.quadraticCurveTo(fHip.x + Hb * 0.004, fHip.y - Hb * 0.02, fHip.x, fHip.y);
  path.closePath();

  // the garment: same body, hem a touch below the hip, scoop neck
  const garment = new Path2D();
  const gbHip = at(-0.1, -1, 0.074);
  const gfHip = at(-0.1, 1, 0.064);
  const gbSh = at(0.98, -1, 0.062);
  const neckF = at(0.84, 1, 0.05);
  garment.moveTo(gbHip.x, gbHip.y);
  garment.quadraticCurveTo(bMid.x - Hb * 0.014, bMid.y, gbSh.x, gbSh.y);
  garment.quadraticCurveTo(
    (gbSh.x + neckF.x) / 2,
    Math.min(gbSh.y, neckF.y) - Hb * 0.012,
    neckF.x,
    neckF.y,
  );
  garment.quadraticCurveTo(chest.x + Hb * 0.012, chest.y, belly.x + Hb * 0.002, belly.y);
  garment.quadraticCurveTo(gfHip.x + Hb * 0.006, gfHip.y - Hb * 0.02, gfHip.x, gfHip.y);
  garment.closePath();

  // emission edge: the back panel, shoulder blade to hem
  const back: Pt[] = [];
  for (let i = 0; i <= 6; i++) back.push(at(-0.05 + (i / 6) * 1.0, -1, 0.068));
  back.push(at(1.0, 0, 0)); // and the top of the shoulders

  return { path, garment, back };
}

function shortsHem(hip: Pt, near: Limb, far: Limb, Hb: number, lean: number, len: number): Pt[] {
  const nh = lerp(near.a, near.b, len);
  const fh = lerp(far.a, far.b, len);
  const back = add(hip, { x: -Math.cos(lean) * Hb * 0.08, y: Hb * 0.01 });
  // the hem of both legs plus the seat — mist rolls off all of it
  return [
    { x: fh.x - Hb * 0.045, y: fh.y },
    { x: fh.x + Hb * 0.045, y: fh.y },
    back,
    { x: nh.x - Hb * 0.05, y: nh.y },
    { x: nh.x + Hb * 0.05, y: nh.y },
  ];
}

/** fractional part, always in [0, 1) — gradient stops reject negatives */
function frac(v: number) {
  return ((v % 1) + 1) % 1;
}

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
