"""
The natural scenes, baked the same way as the city.

Run one:      python3 scenes.py mountains
Run them all: python3 scenes.py all

Every scene is three layers on the shared planes (far 8m, mid 3.5m,
near 1.2m) and leans on the shader for its light: albedos are painted
under neutral white, and noon, dusk and night come from the room.
Scenes that are a time of day by definition — Sunset, Aurora, Deep
space — still bake neutral albedos; the driver pins their light.
"""

from __future__ import annotations

import math
import os
import sys

import cairocffi as cairo
import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from common import FAR, MID, NEAR, OUT, fbm1d, fbm2d, hexrgb, rng  # noqa: E402
from land import NLayer, cairo_cover, coverage_below, mountain_face, pine, ridgeline, treeline  # noqa: E402


def finish(name, layers, preview=True, sky_fn=None):
    """Save a scene and, optionally, a preview sheet of it."""
    out = os.path.join(OUT, name)
    sizes = {}
    for key, (L, *_rest) in zip(("far", "mid", "near"), layers):
        sizes[key] = L.save(out, key)
    if preview:
        from preview import sheet

        sheet(layers, f"/tmp/aud/{name}-preview.png", sky_fn=sky_fn, scene=name)
    tot_hi = sum(a + b for v in sizes.values() for k, (a, b) in v.items() if k == "hi")
    tot_lo = sum(a + b for v in sizes.values() for k, (a, b) in v.items() if k == ".lo")
    print(f"{name}: {tot_hi // 1024} KB full, {tot_lo // 1024} KB low")
    return sizes


# ── Mountains ────────────────────────────────────────────────────────


def mountains():
    """Alpine: three ranges into the haze, a forested ridge with a
    village at its foot, and pines close by framing the view."""
    # Far: three ranges, back to front, each a step further into the
    # haze through its depth channel.
    far = NLayer(FAR)
    f = far.frame
    ranges = [
        # (crest base v, crest height v, cells, seed, depth, snowline)
        # Bold enough to read as Alps rather than hills, and not so tall
        # that the view from the top of the room loses its sky.
        (0.262, 0.080, 4, 11, 1.00, 0.55),
        (0.250, 0.058, 6, 12, 0.62, 0.68),
        (0.238, 0.040, 8, 15, 0.30, 0.90),
    ]
    for base_v, amp_v, cells, seed, depth, snowl in ranges:
        y0 = f.y(base_v)
        amp = f.y(base_v) - f.y(base_v + amp_v)
        line = ridgeline(f.w, y0, amp, cells, seed, sharp=0.72)
        cov, _ = coverage_below(far, line)
        col = mountain_face(far, line, f.height, seed + 100,
                            rock=hexrgb("#9a948c"), rock_dark=hexrgb("#3d3f4a"),
                            snow=hexrgb("#f4f6fa"), snow_line=snowl, amp=amp,
                            forest=hexrgb("#33503b") if depth < 0.6 else None, forest_line=0.62)
        far.over(cov, col, depth=depth)

    # Mid: a forested ridge, its crest a ragged line of pines, and a
    # village in the fold at its foot.
    mid = NLayer(MID)
    m = mid.frame
    crest = ridgeline(m.w, m.y(0.250), m.y(0.250) - m.y(0.274), 4, 21, sharp=0.25, octaves=4)
    cov, d = coverage_below(mid, crest)
    speck = fbm2d(mid.h, mid.w, 60, 3, 22)
    shade = fbm2d(mid.h, mid.w, 6, 3, 23)
    forest = np.array(hexrgb("#2c4634"))[None, None, :] * (0.55 + 0.55 * speck[..., None]) * (0.75 + 0.4 * shade[..., None])
    mid.over(cov, forest, depth=0.25)
    trees = treeline(mid, crest, spacing=7, h_lo=10, h_hi=26, w_ratio=0.42, seed=24)
    mid.over(trees, np.array(hexrgb("#253c2c")), depth=0.25)
    # Meadow at the foot, lighter, and the village on it.
    meadow_top = m.y(0.242) + fbm1d(m.w, 5, 3, 25) * 10
    mcov, _ = coverage_below(mid, meadow_top)
    grass = np.array(hexrgb("#5f7a4a"))[None, None, :] * (0.75 + 0.35 * fbm2d(mid.h, mid.w, 30, 3, 26)[..., None])
    mid.over(mcov, grass, depth=0.1)
    village(mid, m.x(0.34), m.x(0.60), m.y(0.239), seed=27)

    # Near: the slope under the window and tall pines either side.
    near = NLayer(NEAR)
    n = near.frame
    ground = n.y(0.236) - 90 * (np.abs(np.linspace(-1, 1, n.w)) ** 2.0) + fbm1d(n.w, 6, 4, 31) * 16
    gcov, _ = coverage_below(near, ground)
    near.over(gcov, np.array(hexrgb("#2a3a2b")) * (0.7 + 0.4 * fbm2d(near.h, near.w, 40, 3, 32)[..., None]), depth=0.0)
    r = rng(33)

    def frame_pines(c):
        # Clustered just inside the edges of what the window shows, so
        # they frame the view from the desk and the overview alike.
        for x, top_v, wr in ((n.x(0.20), 0.70, 0.30), (n.x(0.245), 0.60, 0.32), (n.x(0.285), 0.48, 0.34),
                             (n.x(0.605), 0.46, 0.34), (n.x(0.645), 0.57, 0.31), (n.x(0.69), 0.68, 0.29)):
            base = n.y(0.21)
            hgt = base - n.y(top_v)
            pine(c, x, base, hgt, hgt * wr, r, droop=0.1)
            c.fill()

    near.over(cairo_cover(near, frame_pines), np.array(hexrgb("#1c2820")), depth=0.0)
    # Light haze: the far range should still show its snow and rock.
    finish("mountains", [(far, 0.06, 0.34), (mid, 0.06, 0.3), (near, 0.0, 0.0)])


def village(L: NLayer, x0, x1, ground_y, seed):
    """A scatter of chalets: wood, steep roofs, warm windows."""
    r = rng(seed)
    x = x0
    while x < x1:
        w = r.uniform(14, 26)
        h = w * r.uniform(0.55, 0.8)
        gy = ground_y + r.uniform(-6, 6)

        def body(c, x=x, w=w, h=h, gy=gy):
            c.rectangle(x, gy - h, w, h)

        def roof(c, x=x, w=w, h=h, gy=gy):
            c.move_to(x - w * 0.12, gy - h)
            c.line_to(x + w / 2, gy - h - w * 0.55)
            c.line_to(x + w * 1.12, gy - h)
            c.close_path()

        L.over(cairo_cover(L, lambda c: (body(c), c.fill())), np.array(hexrgb("#7a5a40")), depth=0.1)
        L.over(cairo_cover(L, lambda c: (roof(c), c.fill())), np.array(hexrgb("#3e3434")), depth=0.1)
        # Two or three small windows, most of them lit after dark.
        for k in range(int(r.integers(1, 4))):
            wx = x + w * (0.18 + 0.27 * k)
            wy = gy - h * 0.62
            if wx + 4 > x + w:
                break
            win = cairo_cover(L, lambda c, wx=wx, wy=wy: (c.rectangle(wx, wy, 3.6, 4.2), c.fill()))
            L.over(win, np.array(hexrgb("#2c2a30")), depth=0.1)
            if r.random() < 0.8:
                L.glow(win, r.uniform(0.75, 1.0), 0.47)
        x += w * r.uniform(1.25, 2.2)


# ── Desert ───────────────────────────────────────────────────────────


def mesa_path(c, cx, width, top_y, ground_y, cliff_frac, r, skirt=0.55):
    """A butte: a flat cap, near-vertical cliffs, and a talus skirt."""
    xl, xr = cx - width / 2, cx + width / 2
    cliff_bot = top_y + (ground_y - top_y) * cliff_frac
    sk = width * skirt
    c.move_to(xl - sk, ground_y + 2)
    # Talus: concave, steep near the cliff and flattening out.
    c.curve_to(xl - sk * 0.4, ground_y, xl - width * 0.04, cliff_bot + (ground_y - cliff_bot) * 0.25, xl, cliff_bot)
    c.line_to(xl + width * 0.015, top_y + 2)
    # A ragged cap.
    n = 9
    for i in range(n + 1):
        t = i / n
        c.line_to(xl + width * 0.015 + (width * 0.97) * t, top_y + r.uniform(-1.2, 1.4))
    c.line_to(xr, cliff_bot)
    c.curve_to(xr + width * 0.04, cliff_bot + (ground_y - cliff_bot) * 0.25, xr + sk * 0.4, ground_y, xr + sk, ground_y + 2)
    c.close_path()


def rock_colour(L, cov_bbox, base, shadow, cx, width, top_y, ground_y, seed, varnish=True):
    """Sandstone: lit face, shaded side, bedding, and desert varnish."""
    h, w = L.h, L.w
    X, Y = L.X, L.Y
    # Left of the face takes the sun; the right fifth is the side wall.
    side = np.clip((X - (cx + width * 0.28)) / max(2.0, width * 0.12), 0, 1)
    lit = 1 - side * 0.62
    span = max(4.0, ground_y - top_y)
    bands = 0.5 + 0.5 * np.sin((Y - top_y) / span * 26 + fbm2d(h, w, 8, 2, seed) * 3)
    col = np.array(base, np.float32)[None, None, :] * (0.86 + 0.16 * bands[..., None])
    col = col * lit[..., None] + np.array(shadow, np.float32)[None, None, :] * (1 - lit[..., None]) * 0.0 + col * 0.0
    col = col * (0.62 + 0.38 * lit[..., None])
    if varnish:
        # Dark streaks where water runs down the cliff: the desert's
        # own signature, and what makes a butte read as rock.
        streak = fbm2d(h, w, 40, 2, seed + 3)
        streak = cv2.resize(cv2.resize(streak, (w, max(8, h // 14))), (w, h), interpolation=cv2.INTER_CUBIC)
        cliffzone = np.clip((Y - top_y) / span * 3, 0, 1) * np.clip(1 - (Y - top_y) / span * 1.3, 0, 1)
        col = col * (1 - np.clip((streak - 0.55) * 3, 0, 0.45)[..., None] * cliffzone[..., None])
    return col


def dune_face(L, crest, seed, sand, sand_dark, slip_side=1):
    """Sand under a crest: the windward side lit, the slip face in shade,
    and ripples across the lit side."""
    h, w = L.h, L.w
    prof = cv2.GaussianBlur(crest.astype(np.float32)[None, :], (61, 1), 10)[0]
    slope = np.gradient(prof)[None, :]
    depth = np.clip(L.Y - crest[None, :], 0, None)
    fade = np.exp(-depth / 90.0)
    lit = np.clip(0.55 + np.tanh(-slope * 2.2 * slip_side) * 0.45 * fade + (1 - fade) * 0.15, 0, 1)
    ripple = 0.5 + 0.5 * np.sin((L.Y * 0.9 + L.X * 0.22 + fbm2d(h, w, 10, 3, seed) * 40) * 0.55)
    col = np.array(sand_dark, np.float32)[None, None, :] * (1 - lit[..., None]) + np.array(sand, np.float32)[None, None, :] * lit[..., None]
    col = col * (0.93 + 0.08 * ripple[..., None] * lit[..., None])
    return np.clip(col, 0, 1)


def saguaro(c, x, base, height, r):
    w = height * 0.09
    c.rectangle(x - w / 2, base - height, w, height)
    c.arc(x, base - height, w / 2, 0, 2 * math.pi)
    for side in (-1, 1):
        if r.random() < 0.8:
            ay = base - height * r.uniform(0.35, 0.6)
            ah = height * r.uniform(0.25, 0.45)
            ax = x + side * w * 1.7
            c.rectangle(min(x, ax), ay - w * 0.42, abs(ax - x), w * 0.84)
            c.rectangle(ax - w * 0.42, ay - ah, w * 0.84, ah)
            c.arc(ax, ay - ah, w * 0.42, 0, 2 * math.pi)


def desert():
    """Monument Valley: buttes to the horizon, one close, dunes in front."""
    import cv2  # noqa: F401  (rock_colour uses it via module scope)

    far = NLayer(FAR)
    f = far.frame
    r = rng(51)
    # The flat floor of the valley to the horizon, and distant buttes on it.
    floor_y = f.y(0.244)
    fcov, _ = coverage_below(far, np.full(f.w, floor_y) + fbm1d(f.w, 30, 2, 52) * 1.5)
    far.over(fcov, np.array(hexrgb("#c98a5c")) * (0.9 + 0.12 * fbm2d(far.h, far.w, 50, 3, 53)[..., None]), depth=0.75)
    for k in range(9):
        cx = f.x(r.uniform(0.27, 0.71))
        width = r.uniform(30, 110)
        top = f.y(r.uniform(0.256, 0.288))
        gy = floor_y + r.uniform(-2, 3)
        depth = r.uniform(0.6, 1.0)
        cov = cairo_cover(far, lambda c, cx=cx, width=width, top=top, gy=gy: (mesa_path(c, cx, width, top, gy, 0.62, r), c.fill()))
        col = rock_colour(far, None, hexrgb("#b4673d"), hexrgb("#5b2d1c"), cx, width, top, gy, 54 + k)
        far.over(cov, col, depth=depth)

    mid = NLayer(MID)
    m = mid.frame
    mfloor = m.y(0.256)
    mcov, _ = coverage_below(mid, np.full(m.w, mfloor) + fbm1d(m.w, 12, 3, 61) * 4)
    mid.over(mcov, np.array(hexrgb("#c58457")) * (0.88 + 0.14 * fbm2d(mid.h, mid.w, 60, 3, 62)[..., None]), depth=0.2)
    # The Mittens: two buttes close together, and a mesa beyond.
    for cx_u, width_m, top_v, seed in ((0.40, 0.55, 0.335, 63), (0.465, 0.42, 0.324, 64), (0.60, 1.25, 0.298, 65)):
        cx = m.x(cx_u)
        width = width_m * m.px_per_m
        top = m.y(top_v)
        cov = cairo_cover(mid, lambda c, cx=cx, width=width, top=top: (mesa_path(c, cx, width, top, mfloor + 4, 0.7, rng(seed), skirt=0.7), c.fill()))
        col = rock_colour(mid, None, hexrgb("#b05f35"), hexrgb("#5a2b19"), cx, width, top, mfloor, seed)
        mid.over(cov, col, depth=0.25 if seed != 65 else 0.45)
    # Scrub on the floor.
    rs = rng(66)
    scrub = cairo_cover(mid, lambda c: [(c.arc(rs.uniform(0, m.w), mfloor + rs.uniform(6, mid.h - mfloor), rs.uniform(1.2, 3.2), 0, 2 * math.pi), c.fill()) for _ in range(900)])
    mid.over(scrub * 0.85, np.array(hexrgb("#5d5a3a")), depth=0.15)

    near = NLayer(NEAR)
    n = near.frame
    # Two dune crests, the nearer one lower, each lit on its windward side.
    for base_v, amp_v, seed, d in ((0.244, 0.012, 71, 0.08), (0.226, 0.016, 72, 0.0)):
        y0 = n.y(base_v)
        amp = n.y(base_v) - n.y(base_v + amp_v)
        raw = fbm1d(n.w, 3, 3, seed)
        # Asymmetric dunes: a long gentle rise and a sharp drop.
        saw = np.abs(np.sin(np.linspace(0, 3.2 * math.pi, n.w) + raw * 2.0)) ** 1.6
        crest = y0 - (saw * 0.7 + raw * 0.3) * amp
        cov, _ = coverage_below(near, crest)
        near.over(cov, dune_face(near, crest, seed, hexrgb("#e0a46a"), hexrgb("#8e5a3a")), depth=d)
    rr = rng(73)
    cact = cairo_cover(near, lambda c: [(saguaro(c, n.x(u), n.y(bv), n.y(bv) - n.y(tv), rr), c.fill())
                                         for u, bv, tv in ((0.62, 0.232, 0.33), (0.655, 0.228, 0.29), (0.33, 0.238, 0.29))])
    near.over(cact, np.array(hexrgb("#3b4a2c")), depth=0.0)
    finish("desert", [(far, 0.10, 0.30), (mid, 0.04, 0.22), (near, 0.0, 0.0)])


# ── Shared shapes ────────────────────────────────────────────────────


def acacia(c, x, base, height, r):
    """Umbrella thorn: a short trunk forking into a few stout limbs
    under a flat, wide crown."""
    tw = height * 0.075
    crown_w = height * r.uniform(1.5, 1.9)
    crown_y = base - height
    fork_y = base - height * 0.42
    c.move_to(x - tw * 0.6, base)
    c.line_to(x - tw * 0.45, fork_y)
    c.line_to(x + tw * 0.45, fork_y)
    c.line_to(x + tw * 0.6, base)
    c.close_path()
    c.fill()
    # Limbs: each a tapering quad from the fork out under the crown.
    for frac in (-0.36, -0.12, 0.14, 0.38):
        ex = x + crown_w * frac
        ey = crown_y + height * 0.1
        wl = tw * 0.42
        c.move_to(x - wl, fork_y + 2)
        c.line_to(ex - wl * 0.45, ey)
        c.line_to(ex + wl * 0.45, ey)
        c.line_to(x + wl, fork_y + 2)
        c.close_path()
        c.fill()
    n = 16
    c.move_to(x - crown_w / 2, crown_y + height * 0.07)
    for i in range(n + 1):
        t = i / n
        c.line_to(x - crown_w / 2 + crown_w * t, crown_y - math.sin(t * math.pi) * height * 0.1 + r.uniform(-1, 1) * height * 0.018)
    for i in range(n, -1, -1):
        t = i / n
        c.line_to(x - crown_w / 2 + crown_w * t, crown_y + height * (0.1 + 0.05 * r.random()))
    c.close_path()
    c.fill()


def giraffe(c, x, base, h):
    """Side-on giraffe, walking left: sloping back, long tapered neck."""
    leg = h * 0.46
    sh_x, sh_y = x - h * 0.13, base - leg - h * 0.03   # shoulder
    rp_x, rp_y = x + h * 0.17, base - leg + h * 0.03   # rump
    # Body: a sloping lozenge from shoulder down to rump.
    c.move_to(sh_x - h * 0.04, sh_y - h * 0.09)
    c.curve_to(x, sh_y - h * 0.1, rp_x, rp_y - h * 0.1, rp_x + h * 0.05, rp_y - h * 0.04)
    c.curve_to(rp_x + h * 0.06, rp_y + h * 0.06, x, base - leg + h * 0.08, sh_x - h * 0.02, sh_y + h * 0.08)
    c.close_path()
    c.fill()
    # Legs, slightly apart and splayed for a walking pose.
    lw = h * 0.032
    for lx, top_y, lean in ((sh_x - h * 0.01, sh_y + h * 0.05, -0.02), (sh_x + h * 0.06, sh_y + h * 0.05, 0.03),
                            (rp_x - h * 0.05, rp_y + h * 0.03, -0.03), (rp_x + h * 0.02, rp_y + h * 0.03, 0.04)):
        c.move_to(lx - lw / 2, top_y)
        c.line_to(lx + lean * h - lw * 0.35, base)
        c.line_to(lx + lean * h + lw * 0.35, base)
        c.line_to(lx + lw / 2, top_y)
        c.close_path()
        c.fill()
    # Neck: wide at the shoulder, narrowing as it rises forward.
    hx, hy = sh_x - h * 0.2, base - h * 0.97
    c.move_to(sh_x - h * 0.05, sh_y - h * 0.05)
    c.line_to(hx - h * 0.015, hy + h * 0.02)
    c.line_to(hx + h * 0.03, hy + h * 0.03)
    c.line_to(sh_x + h * 0.06, sh_y - h * 0.04)
    c.close_path()
    c.fill()
    # Head, pointing down and forward, with ossicones.
    c.save()
    c.translate(hx - h * 0.02, hy + h * 0.025)
    c.rotate(0.55)
    c.scale(h * 0.075, h * 0.03)
    c.arc(0, 0, 1, 0, 2 * math.pi)
    c.restore()
    c.fill()
    c.set_line_width(max(0.8, h * 0.012))
    c.move_to(hx + h * 0.01, hy + h * 0.005)
    c.line_to(hx + h * 0.012, hy - h * 0.035)
    c.stroke()


def bare_tree(c, x, base, height, r, depth=7, angle=-math.pi / 2, width=None):
    """A leafless deciduous tree.

    Real trees keep a leader going roughly upward and throw side
    branches off it; a tree that forks symmetrically at every node
    reads as a dandelion. Each node continues near its own heading and
    sends one or two side shoots out, thinner and shorter.
    """
    width = width or height * 0.05
    c.set_line_cap(cairo.LINE_CAP_ROUND)

    def branch(px, py, ang, length, wdt, d):
        # A slight bend along each limb.
        mid_a = ang + r.uniform(-0.18, 0.18)
        mx, my = px + math.cos(mid_a) * length * 0.5, py + math.sin(mid_a) * length * 0.5
        ex, ey = mx + math.cos(ang) * length * 0.5, my + math.sin(ang) * length * 0.5
        c.set_line_width(max(0.5, wdt))
        c.move_to(px, py)
        c.curve_to(mx, my, mx, my, ex, ey)
        c.stroke()
        if d <= 0 or length < 1.6:
            return
        # Leader: drifts back toward vertical.
        lead = ang + r.uniform(-0.25, 0.25) + (-math.pi / 2 - ang) * 0.25
        branch(ex, ey, lead, length * r.uniform(0.72, 0.84), wdt * 0.72, d - 1)
        for _ in range(1 if r.random() < 0.45 else 2):
            side = ang + r.choice([-1, 1]) * r.uniform(0.45, 0.95)
            branch(ex, ey, side, length * r.uniform(0.5, 0.7), wdt * 0.55, d - 1)

    branch(x, base, angle, height * 0.3, width, depth)


def snowy_spruce(c, x, base, height, r):
    pine(c, x, base, height, height * 0.36, r, droop=0.25)


def flat_ground(L, v, wobble, seed, colour, depth=0.0, tex=None):
    f = L.frame
    line = np.full(f.w, f.y(v)) + fbm1d(f.w, 6, 3, seed) * wobble
    cov, _ = coverage_below(L, line)
    col = np.array(colour, np.float32)[None, None, :]
    if tex is not None:
        col = col * (tex[0] + tex[1] * fbm2d(L.h, L.w, 40, 3, seed + 1)[..., None])
    L.over(cov, col, depth=depth)
    return line


# ── Sunset ───────────────────────────────────────────────────────────


def sunset():
    """The savanna at sundown: everything against the light."""
    far = NLayer(FAR)
    f = far.frame
    # Distant low hills on the horizon, and a line of tiny acacias.
    hills = ridgeline(f.w, f.y(0.246), f.y(0.246) - f.y(0.258), 3, 81, sharp=0.15, octaves=4)
    far.over(coverage_below(far, hills)[0], np.array(hexrgb("#6a4434")), depth=1.0)
    flat_ground(far, 0.243, 1.5, 82, hexrgb("#7a5034"), depth=0.7, tex=(0.85, 0.2))
    r = rng(83)
    far.over(cairo_cover(far, lambda c: [acacia(c, f.x(r.uniform(0.27, 0.71)), f.y(0.2435), r.uniform(5, 11), r) for _ in range(9)]),
             np.array(hexrgb("#3e2a22")), depth=0.65)

    mid = NLayer(MID)
    m = mid.frame
    flat_ground(mid, 0.254, 3, 84, hexrgb("#6e4a2c"), depth=0.2, tex=(0.8, 0.3))
    r = rng(85)
    trees = cairo_cover(mid, lambda c: [acacia(c, m.x(u), m.y(0.252), m.y(0.252) - m.y(tv), r)
                                         for u, tv in ((0.33, 0.325), (0.66, 0.300), (0.73, 0.287))])
    mid.over(trees, np.array(hexrgb("#2a1c18")), depth=0.15)
    raffes = cairo_cover(mid, lambda c: [giraffe(c, m.x(u), m.y(0.2535), m.y(0.2535) - m.y(tv)) for u, tv in ((0.50, 0.300), (0.535, 0.292), (0.565, 0.285))])
    mid.over(raffes, np.array(hexrgb("#2a1c18")), depth=0.15)

    near = NLayer(NEAR)
    n = near.frame
    ground = flat_ground(near, 0.262, 6, 86, hexrgb("#4a3020"), depth=0.0)
    # Tall grass, backlit, the tips catching the sun.
    r = rng(87)

    def grass(c):
        c.set_line_cap(cairo.LINE_CAP_ROUND)
        for _ in range(2600):
            x = r.uniform(0, n.w)
            gy = ground[int(np.clip(x, 0, n.w - 1))] + r.uniform(0, 6)
            hh = r.uniform(10, 46) * (1.25 if (x < n.x(0.3) or x > n.x(0.62)) else 0.8)
            lean = r.uniform(-0.35, 0.35)
            c.set_line_width(r.uniform(0.8, 1.6))
            c.move_to(x, gy)
            c.curve_to(x + lean * hh * 0.3, gy - hh * 0.5, x + lean * hh * 0.7, gy - hh * 0.8, x + lean * hh, gy - hh)
            c.stroke()

    near.over(cairo_cover(near, grass), np.array(hexrgb("#3a2618")), depth=0.0)
    finish("sunset", [(far, 0.18, 0.5), (mid, 0.06, 0.3), (near, 0.0, 0.0)])


# ── Aurora ───────────────────────────────────────────────────────────


def aurora():
    """The Arctic under the lights: peaks, a frozen lake, a cabin."""
    far = NLayer(FAR)
    f = far.frame
    for base_v, amp_v, cells, seed, depth in ((0.256, 0.050, 5, 91, 1.0), (0.247, 0.032, 8, 92, 0.6)):
        y0 = f.y(base_v)
        amp = f.y(base_v) - f.y(base_v + amp_v)
        line = ridgeline(f.w, y0, amp, cells, seed, sharp=0.6)
        col = mountain_face(far, line, f.height, seed + 5, rock=hexrgb("#7d8290"), rock_dark=hexrgb("#3a404e"),
                            snow=hexrgb("#eef3fa"), snow_line=0.15, amp=amp)
        far.over(coverage_below(far, line)[0], col, depth=depth)

    mid = NLayer(MID)
    m = mid.frame
    # Far shore: a dark band of spruce.
    shore = np.full(m.w, m.y(0.252)) + fbm1d(m.w, 8, 3, 93) * 3
    mid.over(coverage_below(mid, shore)[0], np.array(hexrgb("#1b2a28")), depth=0.35)
    mid.over(treeline(mid, shore, spacing=5, h_lo=8, h_hi=20, w_ratio=0.38, seed=94), np.array(hexrgb("#16221f")), depth=0.35)
    # The frozen lake: pale, smooth, with faint pressure lines.
    lake = np.full(m.w, m.y(0.249))
    lcov, _ = coverage_below(mid, lake)
    streak = fbm2d(mid.h, mid.w, 30, 3, 95)
    streak = cv2.resize(cv2.resize(streak, (mid.w, max(8, mid.h // 10))), (mid.w, mid.h))
    ice = np.array(hexrgb("#c9d6e6"), np.float32)[None, None, :] * (0.82 + 0.16 * streak[..., None])
    mid.over(lcov, ice, depth=0.2)
    # A cabin on the near shore, warm windows lit.
    cx, gy = m.x(0.47), m.y(0.247)
    mid.over(cairo_cover(mid, lambda c: (c.rectangle(cx - 22, gy - 16, 44, 16), c.fill())), np.array(hexrgb("#4a3628")), depth=0.1)
    mid.over(cairo_cover(mid, lambda c: (c.move_to(cx - 27, gy - 15), c.line_to(cx, gy - 31), c.line_to(cx + 27, gy - 15), c.close_path(), c.fill())),
             np.array(hexrgb("#e6edf5")), depth=0.1)
    for wx in (cx - 14, cx + 6):
        win = cairo_cover(mid, lambda c, wx=wx: (c.rectangle(wx, gy - 11, 7, 6), c.fill()))
        mid.over(win, np.array(hexrgb("#2a2420")), depth=0.1)
        mid.glow(win, 1.0, 0.48)
    # Smoke would be nice; a chimney will do.
    mid.over(cairo_cover(mid, lambda c: (c.rectangle(cx + 12, gy - 32, 5, 9), c.fill())), np.array(hexrgb("#3a2c24")), depth=0.1)

    near = NLayer(NEAR)
    n = near.frame
    flat_ground(near, 0.258, 8, 96, hexrgb("#dde6f0"), depth=0.0, tex=(0.85, 0.18))
    r = rng(97)
    spr = cairo_cover(near, lambda c: [(snowy_spruce(c, n.x(u), n.y(0.24), n.y(0.24) - n.y(tv), r), c.fill())
                                        for u, tv in ((0.22, 0.62), (0.265, 0.50), (0.30, 0.41), (0.625, 0.44), (0.665, 0.56), (0.71, 0.66))])
    near.over(spr, np.array(hexrgb("#1a2a26")), depth=0.0)
    # Snow lying on the boughs: the same trees, offset down, masked to
    # their upper edges.
    snow_on = np.clip(spr - np.roll(spr, 5, axis=0), 0, 1)
    near.over(snow_on * 0.9, np.array(hexrgb("#e8eef6")), depth=0.0)
    finish("aurora", [(far, 0.10, 0.35), (mid, 0.04, 0.25), (near, 0.0, 0.0)])


# ── Snowfield ────────────────────────────────────────────────────────


def snowfield():
    """Farmland under snow: hills, a red barn, bare trees, a fence."""
    snow = hexrgb("#dfe6ee")
    far = NLayer(FAR)
    f = far.frame
    for base_v, amp_v, seed, depth in ((0.258, 0.018, 101, 1.0), (0.250, 0.014, 102, 0.65)):
        line = ridgeline(f.w, f.y(base_v), f.y(base_v) - f.y(base_v + amp_v), 3, seed, sharp=0.1, octaves=3)
        cov, d = coverage_below(far, line)
        # Hollows hold blue shadow; crests catch the light.
        shade = np.clip(0.82 + 0.18 * np.tanh(-np.gradient(cv2.GaussianBlur(line.astype(np.float32)[None, :], (81, 1), 20)[0])[None, :] * 3), 0.6, 1)
        col = np.array(snow, np.float32)[None, None, :] * shade[..., None]
        far.over(cov, col, depth=depth)
        # A line of woodland along the crest, in place of shaded bands
        # that read as smudges from across the room.
        trees = treeline(far, line + 1.5, spacing=4, h_lo=3, h_hi=9, w_ratio=0.45, seed=seed + 7)
        gate = (fbm1d(f.w, 7, 3, seed + 8) > 0.48).astype(np.float32)[None, :]
        far.over(trees * gate, np.array(hexrgb("#3f464c")), depth=depth)

    mid = NLayer(MID)
    m = mid.frame
    flat_ground(mid, 0.257, 4, 103, snow, depth=0.2, tex=(0.9, 0.1))
    r = rng(104)
    # A row of bare trees along a field boundary.
    trees = cairo_cover(mid, lambda c: [bare_tree(c, m.x(u), m.y(0.2565), m.y(0.2565) - m.y(r.uniform(0.29, 0.31)), r) for u in np.linspace(0.30, 0.42, 6)])
    mid.over(trees, np.array(hexrgb("#3a3430")), depth=0.2)
    # Barn and farmhouse.
    bx, gy = m.x(0.455), m.y(0.2575)
    mid.over(cairo_cover(mid, lambda c: (c.rectangle(bx - 34, gy - 30, 68, 30), c.fill())), np.array(hexrgb("#8a2c22")), depth=0.15)
    mid.over(cairo_cover(mid, lambda c: (c.move_to(bx - 40, gy - 29), c.line_to(bx - 22, gy - 46), c.line_to(bx + 22, gy - 46),
                                          c.line_to(bx + 40, gy - 29), c.close_path(), c.fill())), np.array(hexrgb("#e9eef4")), depth=0.15)
    mid.over(cairo_cover(mid, lambda c: (c.rectangle(bx - 9, gy - 22, 18, 22), c.fill())), np.array(hexrgb("#5a1c16")), depth=0.15)
    hx = bx + 70
    mid.over(cairo_cover(mid, lambda c: (c.rectangle(hx - 22, gy - 24, 44, 24), c.fill())), np.array(hexrgb("#c9c2b4")), depth=0.15)
    mid.over(cairo_cover(mid, lambda c: (c.move_to(hx - 27, gy - 23), c.line_to(hx, gy - 40), c.line_to(hx + 27, gy - 23), c.close_path(), c.fill())),
             np.array(hexrgb("#e9eef4")), depth=0.15)
    for wx in (hx - 14, hx + 6):
        win = cairo_cover(mid, lambda c, wx=wx: (c.rectangle(wx, gy - 17, 7, 7), c.fill()))
        mid.over(win, np.array(hexrgb("#4a4a52")), depth=0.15)
        mid.glow(win, 0.95, 0.47)

    near = NLayer(NEAR)
    n = near.frame
    ground = flat_ground(near, 0.268, 10, 105, snow, depth=0.0, tex=(0.88, 0.12))
    # A post-and-rail fence running across the foreground, snow on top.
    r = rng(106)

    def fence(c):
        xs = np.arange(-20, n.w + 40, 92)
        for x in xs:
            gy = ground[int(np.clip(x, 0, n.w - 1))] + 4
            c.rectangle(x - 4, gy - 58, 8, 58)
        c.fill()
        for k, hh in enumerate((44, 24)):
            c.move_to(-20, ground[0] - hh)
            for x in xs:
                gy = ground[int(np.clip(x, 0, n.w - 1))] + 4
                c.line_to(x, gy - hh + r.uniform(-1, 1))
            c.set_line_width(5)
            c.stroke()

    fcov = cairo_cover(near, fence)
    near.over(fcov, np.array(hexrgb("#4a3c32")), depth=0.0)
    near.over(np.clip(fcov - np.roll(fcov, 3, axis=0), 0, 1), np.array(snow), depth=0.0)
    finish("snowfield", [(far, 0.12, 0.35), (mid, 0.05, 0.2), (near, 0.0, 0.0)])


# ── Ocean ────────────────────────────────────────────────────────────


def ocean():
    """The coast: the sea itself is live in the sky shader; these are
    the headland, the cliffs and a boat."""
    far = NLayer(FAR)
    f = far.frame
    # The sea's horizon, as seen on this plane from the desk.
    wl_far = 0.271
    head = ridgeline(f.w, f.y(wl_far + 0.002), f.y(wl_far + 0.002) - f.y(wl_far + 0.014), 2, 111, sharp=0.2, octaves=3)
    mask = (np.clip((far.X - f.x(0.55)) / 40, 0, 1) * np.clip((f.x(0.72) - far.X) / 40, 0, 1))[0]
    head = head * mask + f.y(wl_far) * (1 - mask)
    hcov, _ = coverage_below(far, head)
    hcov = hcov * (far.Y < f.y(wl_far - 0.0008)) * (mask[None, :] > 0.02)
    far.over(hcov, np.array(hexrgb("#55615a")), depth=0.8)
    # A sloop, far enough out to stay on the water as the camera moves:
    # on the far plane it sits within a few centimetres of the sky's own
    # horizon, where on the mid plane it floated off it.
    bx, wl = f.x(0.45), f.y(wl_far - 0.0006)
    s_ = 0.55
    far.over(cairo_cover(far, lambda c: (c.move_to(bx - 20 * s_, wl - 5 * s_), c.line_to(bx + 22 * s_, wl - 5 * s_), c.line_to(bx + 16 * s_, wl), c.line_to(bx - 15 * s_, wl), c.close_path(), c.fill())),
             np.array(hexrgb("#2c3138")), depth=0.2)
    far.over(cairo_cover(far, lambda c: (c.move_to(bx + 1 * s_, wl - 7 * s_), c.line_to(bx + 1 * s_, wl - 52 * s_), c.line_to(bx + 21 * s_, wl - 8 * s_), c.close_path(), c.fill())),
             np.array(hexrgb("#efeae0")), depth=0.2)
    far.over(cairo_cover(far, lambda c: (c.move_to(bx - 2 * s_, wl - 8 * s_), c.line_to(bx - 2 * s_, wl - 44 * s_), c.line_to(bx - 17 * s_, wl - 8 * s_), c.close_path(), c.fill())),
             np.array(hexrgb("#e4ded2")), depth=0.2)
    far.glow(cairo_cover(far, lambda c: (c.arc(bx + 1 * s_, wl - 53 * s_, 1.4, 0, 2 * math.pi), c.fill())), 0.9, 0.47)

    mid = NLayer(MID)
    m = mid.frame
    # Cliffs coming down to the water on the left.
    cl = np.full(m.w, 1e6, np.float32)
    xs = np.arange(m.w)
    edge = m.x(0.37)
    wl_mid = 0.292
    top = m.y(0.345)
    prof = top + (np.clip((xs - m.x(0.24)) / (edge - m.x(0.24)), 0, 1) ** 2.2) * (m.y(wl_mid) - top)
    prof += fbm1d(m.w, 18, 4, 112) * 10
    # Coverage from the profile, cut at the cliff's edge with a soft
    # mask — a "no cliff here" sentinel in the line itself makes the
    # slope explode at the jump and leaves a hairline down the image.
    ccov, d = coverage_below(mid, prof)
    ccov *= (mid.Y < m.y(wl_mid - 0.001)) * np.clip((edge - mid.X) / 3, 0, 1)
    rock = mountain_face(mid, np.where(xs < edge, prof, prof.min()), mid.h, 113, rock=hexrgb("#8a7f70"), rock_dark=hexrgb("#3e3a36"),
                         snow=hexrgb("#7c8a5a"), snow_line=0.75, amp=float(m.y(wl_mid) - top))
    mid.over(ccov, rock, depth=0.1)
    near = NLayer(NEAR)
    n = near.frame
    # Dunes and marram grass at the corners, open in the middle so the
    # sea shows.
    ground = n.y(0.212) - 150 * (np.abs(np.linspace(-1, 1, n.w)) ** 2.6) + fbm1d(n.w, 5, 3, 114) * 8
    gcov, _ = coverage_below(near, ground)
    near.over(gcov, np.array(hexrgb("#c9b48e")) * (0.85 + 0.15 * fbm2d(near.h, near.w, 50, 3, 115)[..., None]), depth=0.0)
    r = rng(116)

    def marram(c):
        c.set_line_cap(cairo.LINE_CAP_ROUND)
        for _ in range(1500):
            x = r.uniform(0, n.w)
            edge_w = abs(x / n.w * 2 - 1)
            if r.random() > edge_w ** 0.8:
                continue
            gy = ground[int(np.clip(x, 0, n.w - 1))] + r.uniform(0, 8)
            hh = r.uniform(14, 52) * (0.4 + edge_w)
            lean = r.uniform(-0.2, 0.5)
            c.set_line_width(r.uniform(0.9, 1.8))
            c.move_to(x, gy)
            c.curve_to(x + lean * hh * 0.2, gy - hh * 0.5, x + lean * hh * 0.6, gy - hh * 0.85, x + lean * hh, gy - hh)
            c.stroke()

    near.over(cairo_cover(near, marram), np.array(hexrgb("#7a7a4a")), depth=0.0)
    finish("ocean", [(far, 0.25, 0.4), (mid, 0.05, 0.2), (near, 0.0, 0.0)])


# ── Storm ────────────────────────────────────────────────────────────


def storm():
    """A lighthouse off a black coast, the weather doing the rest."""
    far = NLayer(FAR)
    f = far.frame
    wl_far = 0.271
    head = ridgeline(f.w, f.y(wl_far + 0.001), f.y(wl_far + 0.001) - f.y(wl_far + 0.018), 3, 121, sharp=0.4, octaves=4)
    mask = np.clip((f.x(0.42) - far.X) / 60, 0, 1)[0]
    head = head * mask + f.y(wl_far) * (1 - mask)
    hcov, _ = coverage_below(far, head)
    hcov = hcov * (far.Y < f.y(wl_far - 0.0008)) * (mask[None, :] > 0.02)
    far.over(hcov, np.array(hexrgb("#2c3236")), depth=0.6)

    mid = NLayer(MID)
    m = mid.frame
    # The islet: a low black rock, the tower on it.
    ix, wl = m.x(0.47), m.y(0.2915)
    isl = cairo_cover(mid, lambda c: (c.move_to(ix - 70, wl + 2), c.curve_to(ix - 50, wl - 22, ix - 20, wl - 30, ix, wl - 30),
                                      c.curve_to(ix + 26, wl - 30, ix + 48, wl - 16, ix + 66, wl + 2), c.close_path(), c.fill()))
    mid.over(isl, np.array(hexrgb("#262a2e")), depth=0.15)
    tb, tt = wl - 28, wl - 118
    tower = cairo_cover(mid, lambda c: (c.move_to(ix - 11, tb), c.line_to(ix - 7, tt), c.line_to(ix + 7, tt), c.line_to(ix + 11, tb), c.close_path(), c.fill()))
    stripes = (np.sin(mid.Y / 9.0) > 0).astype(np.float32)
    tcol = np.where(stripes[..., None] > 0, np.array(hexrgb("#e6e2da")), np.array(hexrgb("#8a2a24")))
    mid.over(tower, tcol, depth=0.15)
    mid.over(cairo_cover(mid, lambda c: (c.rectangle(ix - 10, tt - 4, 20, 4), c.fill())), np.array(hexrgb("#2a2a2a")), depth=0.15)
    lamp = cairo_cover(mid, lambda c: (c.rectangle(ix - 6, tt - 14, 12, 10), c.fill()))
    mid.over(lamp, np.array(hexrgb("#f4e6c0")), depth=0.15)
    # Lamp hue 0.75: the shader's slow lighthouse flash.
    mid.glow(cairo_cover(mid, lambda c: (c.arc(ix, tt - 9, 9, 0, 2 * math.pi), c.fill())), 1.0, 0.75)
    mid.over(cairo_cover(mid, lambda c: (c.move_to(ix - 9, tt - 14), c.line_to(ix, tt - 22), c.line_to(ix + 9, tt - 14), c.close_path(), c.fill())),
             np.array(hexrgb("#2a2a2a")), depth=0.15)

    near = NLayer(NEAR)
    n = near.frame
    rocks = n.y(0.226) - np.clip((n.x(0.36) - np.arange(n.w)) / (n.x(0.36) - n.x(0.2)), 0, 1) ** 1.5 * (n.y(0.226) - n.y(0.31))
    rocks += fbm1d(n.w, 14, 4, 122) * 14
    rcov = coverage_below(near, rocks)[0] * np.clip((n.x(0.38) - near.X) / 3, 0, 1)
    near.over(rcov,
              mountain_face(near, rocks, near.h, 123, rock=hexrgb("#4a4e52"),
                            rock_dark=hexrgb("#1c1e22"), snow=hexrgb("#6a7078"), snow_line=0.9, amp=float(n.y(0.226) - n.y(0.31))), depth=0.0)
    finish("storm", [(far, 0.3, 0.4), (mid, 0.08, 0.2), (near, 0.0, 0.0)])


# ── Deep space ───────────────────────────────────────────────────────


def deep_space():
    """From a station: a ringed giant, a moon, and the station's truss."""
    far = NLayer(FAR)
    f = far.frame
    cx, cy, R = f.x(0.475), f.y(0.302), (f.y(0.25) - f.y(0.35)) * 0.5
    dx, dy = (far.X - cx) / R, (far.Y - cy) / R
    rr = np.sqrt(dx * dx + dy * dy)
    disk = np.clip((1 - rr) * R + 0.5, 0, 1)
    # Bands, bent by the sphere, with storms in them.
    lat = np.arcsin(np.clip(dy, -1, 1))
    bands = 0.5 + 0.5 * np.sin(lat * 13 + fbm2d(far.h, far.w, 12, 4, 131) * 2.4)
    pal_a, pal_b = np.array(hexrgb("#d9b98e"), np.float32), np.array(hexrgb("#9a6a4a"), np.float32)
    col = pal_a * bands[..., None] + pal_b * (1 - bands[..., None])
    # Lit from the left: a soft terminator, and limb darkening.
    nz = np.sqrt(np.clip(1 - rr * rr, 0, 1))
    lam = np.clip(-dx * 0.75 + nz * 0.55 - dy * 0.15, 0, 1)
    col = col * (0.05 + 0.95 * lam[..., None]) * (0.55 + 0.45 * nz[..., None])
    # Rings: an ellipse, tilted; the back half hidden by the planet.
    tilt = -0.18
    rx = dx * math.cos(tilt) - dy * math.sin(tilt)
    ry = (dx * math.sin(tilt) + dy * math.cos(tilt)) / 0.22
    rd = np.sqrt(rx * rx + ry * ry)
    ring = np.clip((rd - 1.35) * 30, 0, 1) * np.clip((2.25 - rd) * 30, 0, 1)
    gaps = 0.55 + 0.45 * np.sin(rd * 44) * np.sin(rd * 17 + 1)
    ring = ring * np.clip(gaps, 0, 1)
    front = ry > 0
    rcol = np.array(hexrgb("#cdb89a"), np.float32)[None, None, :] * (0.4 + 0.6 * np.clip(-dx * 0.4 + 0.6, 0, 1))[..., None]
    behind = ring * (~front) * (1 - disk)
    far.over(behind, rcol, depth=0.0)
    far.over(disk, col, depth=0.0)
    far.over(ring * front, rcol, depth=0.0)
    # The ring's shadow across the planet.
    shadow = np.clip(1 - np.abs(ry + 0.6) * 4, 0, 1) * disk * (rd > 1.0)
    far.rgb *= (1 - shadow * 0.55)[..., None]

    mid = NLayer(MID)
    m = mid.frame
    mx, my, mR = m.x(0.37), m.y(0.345), m.px_per_m * 0.34
    ddx, ddy = (mid.X - mx) / mR, (mid.Y - my) / mR
    mr = np.sqrt(ddx * ddx + ddy * ddy)
    mdisk = np.clip((1 - mr) * mR + 0.5, 0, 1)
    mnz = np.sqrt(np.clip(1 - mr * mr, 0, 1))
    mlam = np.clip(-ddx * 0.8 + mnz * 0.5, 0, 1)
    craters = fbm2d(mid.h, mid.w, 60, 4, 132)
    maria = fbm2d(mid.h, mid.w, 8, 3, 133)
    mcol = np.array(hexrgb("#b4b0a8"), np.float32)[None, None, :] * (0.75 + 0.35 * craters[..., None]) * (0.7 + 0.3 * (maria[..., None] > 0.5))
    mid.over(mdisk, mcol * (0.03 + 0.97 * mlam[..., None]), depth=0.0)

    near = NLayer(NEAR)
    n = near.frame
    # A girder truss across the bottom of the view, and a strut up one
    # side, with running lights.
    r = rng(134)

    def truss(c):
        y0, y1 = n.y(0.272), n.y(0.244)
        c.rectangle(-10, y0 - 11, n.w + 20, 11)
        c.rectangle(-10, y1, n.w + 20, 11)
        x = -10
        k = 0
        while x < n.w + 20:
            c.rectangle(x, y1, 9, y0 - y1)
            c.move_to(x, y0)
            c.line_to(x + 70, y1 + 6) if k % 2 == 0 else c.line_to(x + 70, y0)
            c.move_to(x, y1 + 6)
            if k % 2:
                c.line_to(x + 70, y0)
            x += 70
            k += 1
        c.fill()
        c.set_line_width(6)
        x = -10
        k = 0
        while x < n.w + 20:
            c.move_to(x, y0 - 3)
            c.line_to(x + 70, y1 + 4)
            c.move_to(x, y1 + 4)
            c.line_to(x + 70, y0 - 3)
            x += 70
        c.stroke()
        c.rectangle(0, y1 - 2, n.w, near.h)
        c.fill()
        # A strut up the right.
        for sx in (n.x(0.30), n.x(0.62)):
            c.rectangle(sx, n.y(0.66), 24, y1 - n.y(0.66))
        c.fill()

    tcov = cairo_cover(near, truss)
    near.over(tcov, np.array(hexrgb("#4a4e56")) * (0.75 + 0.3 * fbm2d(near.h, near.w, 60, 2, 135)[..., None]), depth=0.0)
    lights = cairo_cover(near, lambda c: [(c.arc(x, n.y(0.272) - 6, 3.4, 0, 2 * math.pi), c.fill()) for x in np.arange(30, n.w, 140)])
    near.glow(lights, 1.0, 0.95)
    lights2 = cairo_cover(near, lambda c: [(c.arc(x + 70, n.y(0.244) + 6, 2.8, 0, 2 * math.pi), c.fill()) for x in np.arange(30, n.w, 140)])
    near.glow(lights2, 0.8, 0.0)
    finish("space", [(far, 0.0, 0.0), (mid, 0.0, 0.0), (near, 0.0, 0.0)])


SCENES = {
    "mountains": mountains,
    "desert": desert,
    "sunset": sunset,
    "aurora": aurora,
    "snowfield": snowfield,
    "ocean": ocean,
    "storm": storm,
    "space": deep_space,
}

if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    for name, fn in SCENES.items():
        if which in ("all", name):
            fn()
