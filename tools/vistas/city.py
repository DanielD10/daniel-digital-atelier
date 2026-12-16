"""
City — a skyline seen from a high floor.

What was wrong with the old one is the brief for this one. It was a
wall of single-pixel windows in pink, cyan and green, every tower the
same brightness, edge to edge with no sky. Real night cities are
almost entirely warm light with a minority of cool office white; they
light up in runs along a floor, not as an even sprinkle; the towers
have a lit face and a shaded side; and distance dissolves everything
toward the glow of the sky.

Three planes. The far one is the city going on to the horizon, in
several ranks that each step further into the haze. The mid one holds
the towers that give the skyline its shape. The near one is the
rooftops just below the window, close enough to slide hard against
the frame when the camera moves.
"""

from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass, field

import cairocffi as cairo
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from common import FAR, MID, NEAR, OUT, Layer, fbm1d, hexrgb, rng, sized  # noqa: E402

# Facade palettes, as (front, side) in sRGB. Side faces sit in shade.
GLASS = [("#5d7088", "#3e4c5e"), ("#6a7f97", "#45556a"), ("#526479", "#36424f"), ("#73879c", "#4b5a6c")]
STONE = [("#a39c90", "#787268"), ("#b4ab9c", "#857d70"), ("#8c877f", "#66625c"), ("#9a8f80", "#6e665b")]
DARK = [("#3f4855", "#2a313b"), ("#454b52", "#2e3238")]
BRICK = [("#80604f", "#5c4438"), ("#73574a", "#523f35")]
ROOF = "#4a4d54"


@dataclass
class Box:
    x0: float
    x1: float
    top: float
    base: float


@dataclass
class Tower:
    boxes: list  # bottom to top
    style: str  # glass | stone | dark | brick
    palette: tuple
    office: bool
    floor_h: float
    win_w: float
    win_gap: float
    crown: str = "flat"
    side: float = 0.12  # fraction of width that is the shaded side
    g: float = 0.0  # depth inside the layer, for haze
    lit: float = 0.3
    warmth: float = 0.5
    seed: int = 0
    extras: list = field(default_factory=list)


def path_box(c, b: Box):
    c.rectangle(b.x0, b.top, b.x1 - b.x0, b.base - b.top)


def draw_tower(L: Layer, t: Tower, beacon_r: float):
    """Silhouette, faces, windows and emitted light for one tower."""
    ca, cx = L.ca, L.cx
    front, sidec = (hexrgb(t.palette[0]), hexrgb(t.palette[1]))
    for b in t.boxes:
        w = b.x1 - b.x0
        sw = max(1.0, w * t.side)
        # Front face with a vertical gradient: glass picks up more sky
        # higher up, stone just darkens a little toward the street.
        grad = cairo.LinearGradient(0, b.top, 0, b.base)
        lift = 1.10 if t.style == "glass" else 1.04
        grad.add_color_stop_rgb(0, *(min(1, ch * lift) for ch in front))
        grad.add_color_stop_rgb(1, *(ch * 0.86 for ch in front))
        ca.set_source(grad)
        ca.rectangle(b.x0, b.top, w - sw, b.base - b.top)
        ca.fill()
        ca.set_source_rgb(*sidec)
        ca.rectangle(b.x1 - sw, b.top, sw, b.base - b.top)
        ca.fill()
        # A lip at the top of each box reads as a parapet.
        ca.set_source_rgb(*(ch * 0.72 for ch in front))
        ca.rectangle(b.x0, b.top, w, max(1.0, t.floor_h * 0.35))
        ca.fill()
        cx.set_source_rgb(0, t.g, 0)
        path_box(cx, b)
        cx.fill()
        windows(L, t, b, sw)
    crown(L, t, beacon_r)


def windows(L: Layer, t: Tower, b: Box, sw: float):
    """Window grid in the albedo, lights in the aux, vectorised."""
    r = rng(t.seed)
    alb = L.alb_array()
    aux = L.aux_array()
    fw = (b.x1 - sw) - b.x0
    margin = max(1.0, t.win_gap * 0.8)
    pitch = t.win_w + t.win_gap
    ncol = int((fw - 2 * margin) // pitch)
    nrow = int((b.base - b.top - t.floor_h * 0.9) // t.floor_h)
    if ncol < 1 or nrow < 1:
        return
    x_start = b.x0 + margin + ((fw - 2 * margin) - ncol * pitch + t.win_gap) / 2
    win_h = max(1.0, t.floor_h * (0.62 if t.style != "glass" else 0.78))
    # Light pattern. Offices light whole runs of a floor and leave whole
    # floors dark; homes light scattered rooms with a bias toward the
    # lower floors and evenings. Both get a little per-window noise.
    if t.office:
        floor_on = r.random(nrow) < t.lit * 1.6
        run = np.zeros((nrow, ncol), bool)
        for i in range(nrow):
            if floor_on[i]:
                a = r.integers(0, max(1, ncol // 2))
                e = r.integers(a + 1, ncol + 1)
                run[i, a:e] = True
        on = (run & (r.random((nrow, ncol)) < 0.86)) | (r.random((nrow, ncol)) < 0.04)
    else:
        base = r.random((nrow, ncol))
        row_bias = np.linspace(0.85, 1.15, nrow)[:, None]
        on = base < t.lit * row_bias
    # Few distinct levels and colours, not a continuum: a lit room is
    # one of a handful of brightnesses anyway, and random per-window
    # noise is entropy the image compressor has to pay for.
    level = np.array([0.6, 0.75, 0.9, 1.0])[r.integers(0, 4, (nrow, ncol))]
    warm = np.full((nrow, ncol), 0.08 if t.warmth < 0.3 else 0.47)
    # Some lit offices are warm (a desk lamp) and some homes cool (a TV).
    flip = r.random((nrow, ncol)) < 0.12
    warm = np.where(flip, np.where(warm < 0.3, 0.47, 0.08), warm)
    warm = np.where(r.random((nrow, ncol)) < 0.15, 0.3, warm)
    # Daylight look of the glazing: glass towers mirror the sky, punched
    # windows in stone are dark holes with the odd bright reflection.
    if t.style == "glass":
        day = np.array(hexrgb("#8fa6bf")) * (0.86 + 0.24 * r.random((nrow, ncol, 1)))
    else:
        day = np.array(hexrgb("#2e3742")) * (0.8 + 0.7 * (r.random((nrow, ncol, 1)) ** 4))
    H, W = alb.shape[:2]
    for i in range(nrow):
        y0 = int(round(b.base - (i + 1) * t.floor_h))
        y1 = min(H, max(y0 + 1, int(round(y0 + win_h))))
        if y0 < int(b.top + t.floor_h * 0.6) or y0 < 0:
            continue
        for j in range(ncol):
            x0 = int(round(x_start + j * pitch))
            x1 = min(W, max(x0 + 1, int(round(x0 + t.win_w))))
            if x0 < 0:
                continue
            col = day[i, j]
            alb[y0:y1, x0:x1, 2] = int(col[0] * 255)
            alb[y0:y1, x0:x1, 1] = int(col[1] * 255)
            alb[y0:y1, x0:x1, 0] = int(col[2] * 255)
            if on[i, j]:
                aux[y0:y1, x0:x1, 2] = int(level[i, j] * 255)
                aux[y0:y1, x0:x1, 0] = int(warm[i, j] * 255)
    L.alb.mark_dirty()
    L.aux.mark_dirty()


def beacon(L: Layer, x: float, y: float, rad: float, g: float):
    ca, cx = L.ca, L.cx
    ca.set_source_rgb(0.55, 0.12, 0.1)
    ca.arc(x, y, rad, 0, 2 * math.pi)
    ca.fill()
    cx.set_source_rgb(1.0, g, 1.0)  # R = light, B = 1 is the red end
    cx.arc(x, y, rad * 1.15, 0, 2 * math.pi)
    cx.fill()


def crown(L: Layer, t: Tower, beacon_r: float):
    ca, cx = L.ca, L.cx
    top = t.boxes[-1]
    w = top.x1 - top.x0
    mid = (top.x0 + top.x1) / 2
    front = hexrgb(t.palette[0])
    darker = tuple(ch * 0.62 for ch in front)
    g = t.g
    if t.crown == "spire":
        h = w * 1.6
        ca.set_source_rgb(*darker)
        ca.move_to(mid - w * 0.09, top.top)
        ca.line_to(mid, top.top - h)
        ca.line_to(mid + w * 0.09, top.top)
        ca.close_path()
        ca.fill()
        cx.set_source_rgb(0, g, 0)
        cx.move_to(mid - w * 0.09, top.top)
        cx.line_to(mid, top.top - h)
        cx.line_to(mid + w * 0.09, top.top)
        cx.close_path()
        cx.fill()
        beacon(L, mid, top.top - h, beacon_r, g)
    elif t.crown == "antenna":
        h = w * 0.9
        ca.set_source_rgb(*darker)
        ca.set_line_width(max(0.8, w * 0.025))
        ca.move_to(mid + w * 0.15, top.top)
        ca.line_to(mid + w * 0.15, top.top - h)
        ca.stroke()
        beacon(L, mid + w * 0.15, top.top - h, beacon_r, g)
    elif t.crown == "crown":
        # Stepped crown, washed with light from below at night — the
        # way a city marks its tallest buildings. A wash, not a lit
        # slab: bright at the foot of each step and gone by the top.
        steps = 3
        for s in range(steps):
            sx = w * (0.16 + 0.12 * s)
            sh = w * 0.22
            y = top.top - sh * (s + 1)
            ca.set_source_rgb(*tuple(ch * (0.95 - s * 0.08) for ch in front))
            ca.rectangle(top.x0 + sx, y, w - 2 * sx, sh + 0.5)
            ca.fill()
            gr = cairo.LinearGradient(0, y + sh, 0, y)
            gr.add_color_stop_rgb(0, 0.62 - s * 0.1, g, 0.40)
            gr.add_color_stop_rgb(0.7, 0.10, g, 0.40)
            gr.add_color_stop_rgb(1, 0.0, g, 0.40)
            cx.set_source(gr)
            cx.rectangle(top.x0 + sx, y, w - 2 * sx, sh + 0.5)
            cx.fill()
        beacon(L, mid, top.top - w * 0.22 * steps - beacon_r, beacon_r, g)
    elif t.crown == "slant":
        ca.set_source_rgb(*tuple(ch * 1.05 for ch in front))
        ca.move_to(top.x0, top.top)
        ca.line_to(top.x1, top.top - w * 0.45)
        ca.line_to(top.x1, top.top)
        ca.close_path()
        ca.fill()
        cx.set_source_rgb(0, g, 0)
        cx.move_to(top.x0, top.top)
        cx.line_to(top.x1, top.top - w * 0.45)
        cx.line_to(top.x1, top.top)
        cx.close_path()
        cx.fill()
    else:
        # Flat roof with plant: a box or two and maybe a water tank.
        r = rng(t.seed + 9)
        for _ in range(r.integers(0, 3)):
            bw = w * (0.12 + 0.18 * r.random())
            bh = bw * (0.4 + 0.5 * r.random())
            bx = top.x0 + w * 0.1 + (w * 0.8 - bw) * r.random()
            ca.set_source_rgb(*hexrgb(ROOF))
            ca.rectangle(bx, top.top - bh, bw, bh + 0.5)
            ca.fill()
            cx.set_source_rgb(0, g, 0)
            cx.rectangle(bx, top.top - bh, bw, bh + 0.5)
            cx.fill()


def make_tower(r, x0, x1, top, base, ph, g, style=None, crown_kind=None, seed=0, lit=None):
    """A tower between x0..x1 whose roof is at `top`, with setbacks."""
    style = style or r.choice(["glass", "glass", "stone", "stone", "dark"], p=[0.3, 0.15, 0.25, 0.15, 0.15])
    pal = {"glass": GLASS, "stone": STONE, "dark": DARK, "brick": BRICK}[style]
    palette = pal[r.integers(0, len(pal))]
    w = x1 - x0
    boxes = []
    # Setbacks: the taller the tower, the more likely it steps in.
    h = base - top
    nset = 0 if h < w * 1.4 else int(r.integers(0, 3))
    cur_x0, cur_x1, cur_base = x0, x1, base
    tiers = sorted(r.uniform(0.45, 0.85, nset), reverse=False)
    for k in range(nset):
        y = base - h * tiers[k]
        boxes.append(Box(cur_x0, cur_x1, y, cur_base))
        inset = (cur_x1 - cur_x0) * r.uniform(0.07, 0.16)
        cur_x0 += inset
        cur_x1 -= inset * r.uniform(0.6, 1.0)
        cur_base = y
    boxes.append(Box(cur_x0, cur_x1, top, cur_base))
    office = style in ("glass", "dark") or r.random() < 0.3
    floor_h = ph * r.uniform(0.9, 1.15)
    return Tower(
        boxes=boxes,
        style=style,
        palette=palette,
        office=office,
        floor_h=floor_h,
        win_w=floor_h * (r.uniform(0.75, 1.1) if style == "glass" else r.uniform(0.45, 0.7)),
        win_gap=floor_h * (r.uniform(0.18, 0.3) if style == "glass" else r.uniform(0.55, 0.9)),
        crown=crown_kind or r.choice(["flat", "flat", "flat", "antenna", "slant"], p=[0.4, 0.2, 0.1, 0.2, 0.1]),
        side=r.uniform(0.08, 0.16),
        g=g,
        lit=lit if lit is not None else (r.uniform(0.18, 0.4) if office else r.uniform(0.25, 0.45)),
        warmth=r.uniform(0.02, 0.18) if office else r.uniform(0.42, 0.5),
        seed=seed,
    )


# ── Layers ───────────────────────────────────────────────────────────


def far_layer(seed=7) -> Layer:
    """The city to the horizon, in ranks that step back into the haze.

    Narrower than the shared far plane: this layer is all haze and
    pin-prick windows, and at full width it carried twice the bytes of
    any other far layer for detail nobody can resolve that far out."""
    L = Layer(sized(FAR, 1536))
    f = L.frame
    r = rng(seed)
    # (base v, roof v low..high, floor px, haze g, density)
    ranks = [
        (0.232, (0.244, 0.272), 1.6, 1.00, 1.0),
        (0.205, (0.226, 0.258), 2.0, 0.78, 1.0),
        (0.175, (0.200, 0.236), 2.6, 0.56, 0.95),
        (0.140, (0.170, 0.210), 3.4, 0.36, 0.9),
        (0.090, (0.135, 0.180), 4.4, 0.18, 0.9),
    ]
    for k, (bv, (lo, hi), ph, g, dens) in enumerate(ranks):
        x = -20.0
        base = f.y(bv) if k < len(ranks) - 1 else f.height + 2
        while x < f.width + 20:
            bw = ph * r.uniform(5, 16)
            # Heights cluster, as real districts do, instead of being
            # an even sprinkle between two limits: a slow wave decides
            # whether this stretch is downtown or low-rise.
            wave = 0.5 + 0.5 * math.sin(x / f.width * 7.0 + k * 1.7 + seed)
            roof = f.y(lo + (hi - lo) * min(1.0, r.random() ** 1.6 * (0.55 + 0.75 * wave)))
            # The odd landmark pokes well above its rank.
            if r.random() < 0.07:
                roof = f.y(hi + (hi - lo) * r.uniform(0.5, 1.5))
            if r.random() < dens:
                t = make_tower(r, x, x + bw, roof, base, ph, g, seed=int(r.integers(1 << 30)))
                draw_tower(L, t, beacon_r=max(0.9, ph * 0.5))
            x += bw * r.uniform(0.75, 1.02)
        # Streets: a row of warm lamps along the foot of the rank in
        # front, the grid that makes a city read as a city at night.
        if 1 <= k <= 3:
            sy = f.y(ranks[k][0]) + ph * 0.5
            xs = np.arange(0, f.width, ph * 2.4)
            for sx in xs:
                if r.random() < 0.75:
                    L.cx.set_source_rgb(0.5 + 0.3 * r.random(), g, 0.48)
                    L.cx.arc(sx, sy, max(0.7, ph * 0.28), 0, 2 * math.pi)
                    L.cx.fill()
    return L


def mid_layer(seed=21) -> Layer:
    """The towers that give the skyline its shape.

    Scale is the whole game here. About seven metres of this plane
    shows through the window from the desk, so a skyline that reads
    as a skyline wants a dozen and more towers across it, the tallest
    only a few percent of the frame wide each. The first bake had them
    at two metres and one tower ate a third of the view.
    """
    L = Layer(MID)
    f = L.frame
    r = rng(seed)
    ph = 4.6  # floor height in px at this depth
    base = f.height + 2
    # A back band of mid-rises that the heroes rise out of.
    x = -20.0
    while x < f.width + 20:
        bw = ph * r.uniform(4.5, 10)
        roof = f.y(r.uniform(0.238, 0.272))
        t = make_tower(r, x, x + bw, roof, base, ph * 0.9, 0.62, seed=int(r.integers(1 << 30)))
        draw_tower(L, t, beacon_r=1.6)
        x += bw * r.uniform(0.82, 1.04)
    # Heroes, placed by hand so the skyline has a centre of gravity
    # instead of an even comb: a tall cluster left of centre, a second
    # one right, and a gap between them where the sky comes through.
    # (u, width m, roof v, crown, style)
    heroes = [
        (0.262, 0.42, 0.318, "antenna", "glass"),
        (0.301, 0.55, 0.352, "spire", "glass"),
        (0.338, 0.40, 0.296, "flat", "stone"),
        (0.378, 0.62, 0.372, "crown", "stone"),
        (0.418, 0.45, 0.322, "slant", "dark"),
        (0.452, 0.36, 0.288, "flat", "glass"),
        (0.540, 0.38, 0.292, "antenna", "stone"),
        (0.578, 0.58, 0.344, "flat", "glass"),
        (0.616, 0.44, 0.312, "spire", "dark"),
        (0.655, 0.36, 0.286, "slant", "glass"),
        (0.700, 0.50, 0.326, "antenna", "stone"),
        (0.742, 0.40, 0.300, "flat", "dark"),
    ]
    for i, (u, wm, rv, ck, st) in enumerate(heroes):
        wpx = wm * f.px_per_m
        cxp = f.x(u)
        t = make_tower(r, cxp - wpx / 2, cxp + wpx / 2, f.y(rv), base, ph, 0.32,
                       style=st, crown_kind=ck, seed=1000 + i)
        draw_tower(L, t, beacon_r=1.9)
    # A front band of mid-rises crossing the feet of the heroes.
    x = -20.0
    while x < f.width + 20:
        bw = ph * r.uniform(6, 13)
        roof = f.y(r.uniform(0.206, 0.236))
        t = make_tower(r, x, x + bw, roof, base, ph * 1.05, 0.12, seed=int(r.integers(1 << 30)))
        draw_tower(L, t, beacon_r=1.6)
        x += bw * r.uniform(0.9, 1.06)
    return L


def water_tank(L: Layer, x: float, y: float, w: float, g: float):
    """The wooden tank on legs that every old roof has."""
    ca, cx = L.ca, L.cx
    h = w * 0.95
    leg = w * 0.55
    ca.set_source_rgb(*hexrgb("#3d3a38"))
    ca.set_line_width(max(1.0, w * 0.06))
    for lx in (x + w * 0.12, x + w * 0.5, x + w * 0.88):
        ca.move_to(lx, y)
        ca.line_to(lx, y - leg)
        ca.stroke()
    ca.set_source_rgb(*hexrgb("#6b5848"))
    ca.rectangle(x, y - leg - h, w, h)
    ca.fill()
    ca.set_source_rgb(*hexrgb("#4f4036"))
    ca.move_to(x - w * 0.04, y - leg - h)
    ca.line_to(x + w / 2, y - leg - h - w * 0.38)
    ca.line_to(x + w * 1.04, y - leg - h)
    ca.close_path()
    ca.fill()
    cx.set_source_rgb(0, g, 0)
    cx.rectangle(x, y - leg - h - w * 0.38, w, h + leg + w * 0.38)
    cx.fill()


def string_lights(L: Layer, x0: float, x1: float, y: float, sag: float, n: int, g: float, r):
    ca, cx = L.ca, L.cx
    ca.set_source_rgb(0.12, 0.11, 0.1)
    ca.set_line_width(1.2)
    ca.move_to(x0, y)
    ca.curve_to(x0 + (x1 - x0) * 0.33, y + sag, x0 + (x1 - x0) * 0.66, y + sag, x1, y)
    ca.stroke()
    for i in range(n):
        t = (i + 0.5) / n
        px = x0 + (x1 - x0) * t
        py = y + sag * 4 * t * (1 - t) * 0.75
        ca.set_source_rgb(0.55, 0.48, 0.36)
        ca.arc(px, py, 2.0, 0, 2 * math.pi)
        ca.fill()
        cx.set_source_rgb(0.75 + 0.25 * r.random(), g, 0.47)
        cx.arc(px, py, 2.6, 0, 2 * math.pi)
        cx.fill()


def near_layer(seed=33) -> Layer:
    """Rooftops just below the window, and one tower close on the left."""
    L = Layer(NEAR)
    f = L.frame
    r = rng(seed)
    ph = 14.0
    base = f.height + 2
    # The rooftops: a run of older buildings, brick and stone, tops well
    # below eye level so the street drops away under the window.
    x = -30.0
    roofs = []
    while x < f.width + 30:
        bw = ph * r.uniform(10, 22)
        rv = r.uniform(0.200, 0.245)
        style = r.choice(["brick", "stone", "brick", "dark"])
        t = make_tower(r, x, x + bw, f.y(rv), base, ph, 0.0, style=style, crown_kind="flat",
                       seed=int(r.integers(1 << 30)), lit=r.uniform(0.2, 0.4))
        # Old brick and stone walk-ups: homes, so warm light.
        t.office = False
        t.warmth = r.uniform(0.44, 0.5)
        t.side = 0.05
        draw_tower(L, t, beacon_r=3.0)
        roofs.append((x, x + bw, f.y(rv)))
        x += bw * r.uniform(0.96, 1.04)
    # Roof furniture: tanks, plant boxes, a terrace with string lights.
    for i, (x0, x1, y) in enumerate(roofs):
        w = x1 - x0
        if r.random() < 0.45:
            water_tank(L, x0 + w * r.uniform(0.15, 0.6), y, w * r.uniform(0.12, 0.18), 0.0)
        if r.random() < 0.35:
            string_lights(L, x0 + w * 0.1, x1 - w * 0.1, y - ph * 1.2, ph * 0.9, int(w / 26), 0.0, r)
    # The tower across the street, close and on the left, so the view
    # has a frame and the parallax has something big to work with.
    u0, u1 = 0.17, 0.27
    t = make_tower(r, f.x(u0), f.x(u1), f.y(0.62), base, ph * 1.05, 0.0, style="dark",
                   crown_kind="flat", seed=4242, lit=0.34)
    t.side = 0.18
    draw_tower(L, t, beacon_r=3.0)
    return L


def build(out_dir: str, preview_path: str | None = None):
    far, mid, near = far_layer(), mid_layer(), near_layer()
    layers = [(far, 0.32, 0.55), (mid, 0.12, 0.45), (near, 0.02, 0.0)]
    if preview_path:
        from preview import sheet

        sheet(layers, preview_path)
    sizes = {}
    for name, L in (("far", far), ("mid", mid), ("near", near)):
        sizes[name] = L.save(out_dir, name)
    return sizes, layers


if __name__ == "__main__":
    import time

    t0 = time.time()
    sizes, _ = build(os.path.join(OUT, "city"), "/tmp/aud/city-preview.png")
    print("built in", round(time.time() - t0, 1), "s")
    for k, v in sizes.items():
        print(k, {s: (round(a / 1024), round(b / 1024)) for s, (a, b) in v.items()})
