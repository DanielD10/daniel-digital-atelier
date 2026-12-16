"""
Terrain for the natural scenes: ridges, rock, snow, dunes, trees.

Drawn in numpy rather than cairo, because a mountain face is shading
over a heightfield, not a set of shapes. Anything with a crisp outline
— a pine, an acacia, a cabin — is drawn with cairo onto a scratch
surface and composited in, so its edges stay antialiased.

A layer here holds straight colour, coverage and the aux channels
(light, depth, hue) as float arrays, and saves through the same path
as the city's.
"""

from __future__ import annotations

import math

import cairocffi as cairo
import cv2
import numpy as np

from common import Frame, fbm1d, fbm2d, hexrgb, rng, save_maps


class NLayer:
    def __init__(self, frame: Frame):
        self.frame = frame
        self.w, self.h = frame.size
        self.rgb = np.zeros((self.h, self.w, 3), np.float32)
        self.a = np.zeros((self.h, self.w), np.float32)
        # (light, depth, hue) — the generator's order; save_maps reorders
        # for the file.
        self.aux = np.zeros((self.h, self.w, 3), np.float32)
        self.Y = np.arange(self.h, dtype=np.float32)[:, None]
        self.X = np.arange(self.w, dtype=np.float32)[None, :]

    def over(self, cov, rgb, depth=None, light=None, hue=None):
        """Porter-Duff over: paint `rgb` with coverage `cov` on top."""
        cov = np.clip(cov, 0, 1).astype(np.float32)
        rgb = np.asarray(rgb, np.float32)
        if rgb.ndim == 1:
            rgb = rgb[None, None, :]
        na = cov + self.a * (1 - cov)
        num = rgb * cov[..., None] + self.rgb * (self.a * (1 - cov))[..., None]
        self.rgb = np.where(na[..., None] > 1e-5, num / np.maximum(na, 1e-5)[..., None], self.rgb)
        self.a = na
        k = cov
        if depth is not None:
            self.aux[..., 1] = self.aux[..., 1] * (1 - k) + np.asarray(depth, np.float32) * k
        # A solid shape covers whatever light was behind it.
        lv = 0.0 if light is None else np.asarray(light, np.float32)
        self.aux[..., 0] = self.aux[..., 0] * (1 - k) + lv * k
        if hue is not None:
            self.aux[..., 2] = self.aux[..., 2] * (1 - k) + np.asarray(hue, np.float32) * k

    def glow(self, mask, level, hue):
        """Add emitted light without covering anything."""
        m = np.clip(mask, 0, 1).astype(np.float32)
        self.aux[..., 0] = np.maximum(self.aux[..., 0], m * level)
        self.aux[..., 2] = np.where(m > 0.05, hue, self.aux[..., 2])

    def save(self, folder, name, lo=True):
        rgba = np.concatenate([np.clip(self.rgb, 0, 1), self.a[..., None]], axis=-1)
        return save_maps(rgba, np.clip(self.aux, 0, 1), folder, name, lo)

    # The preview reads these, the same as from a cairo Layer.
    def rgba(self):
        return np.concatenate([np.clip(self.rgb, 0, 1), self.a[..., None]], axis=-1)

    def aux_rgb(self):
        return np.clip(self.aux, 0, 1)


# ── Lines ────────────────────────────────────────────────────────────


def ridgeline(w: int, y_base: float, amp: float, cells: int, seed: int, sharp: float = 0.6,
              octaves: int = 6) -> np.ndarray:
    """A mountain crest: ridged noise, so peaks are sharp and valleys round."""
    n = fbm1d(w, cells, octaves, seed, gain=0.52)
    ridged = 1 - np.abs(2 * n - 1)
    shape = n * (1 - sharp) + ridged * sharp
    shape = (shape - shape.min()) / max(1e-6, shape.max() - shape.min())
    return y_base - shape * amp


def coverage_below(L: NLayer, yline: np.ndarray):
    """Coverage of everything under a line, antialiased by distance to it."""
    dy = np.gradient(yline)
    d = (L.Y - yline[None, :]) / np.sqrt(1 + dy[None, :] ** 2)
    return np.clip(d + 0.5, 0, 1), d


# ── Rock and snow ────────────────────────────────────────────────────


def mountain_face(L: NLayer, yline, base_y, seed, rock, rock_dark, snow, snow_line, sun=(-0.7, -0.5),
                  detail=1.0, forest=None, forest_line=None, amp=None, snow_shadow=None):
    """Shade the face below a ridge.

    A mountain reads as a mountain through big planes of light and
    shadow along the ridges that run down from each summit. Those are
    made here from the crest itself: the crest, smoothed more and more
    the further down the face you go (mountains broaden toward their
    feet), gives each point a slope, and a slope rising to the right
    faces the sun on the left. Peaks therefore throw aretes down the
    face, lit on one side and shadowed on the other. Rock texture and
    gullies are noise on top of that.

    Snow is measured against the mountain's own height, not the image:
    it lies near the crest and thins on the steep faces it slides off.
    """
    h, w = L.h, L.w
    amp = amp or max(8.0, float(base_y - yline.min()) * 0.5)
    depth_px = np.clip(L.Y - yline[None, :], 0, None)
    # Slope of the crest smoothed by depth: a stack of blurred profiles.
    # Coarse from the start: fine jaggies in the crest would each cast
    # a thin stripe straight down the face, which reads as curtains.
    levels = [4.0, 8.0, 16.0, 32.0, 64.0]
    slopes = []
    for sg in levels:
        k = int(sg * 3) * 2 + 1
        prof = cv2.GaussianBlur(yline.astype(np.float32)[None, :], (k, 1), sg)[0]
        slopes.append(np.gradient(prof))
    slopes = np.stack(slopes)  # (levels, w)
    # Which smoothing level each pixel takes, by how far down it is.
    lev = np.clip(np.log2(1 + depth_px / max(2.0, amp * 0.12)), 0, len(levels) - 1.001)
    i0 = lev.astype(int)
    fr = lev - i0
    cols = np.broadcast_to(np.arange(w)[None, :], (h, w))
    s0 = slopes[i0, cols]
    s1 = slopes[np.minimum(i0 + 1, len(levels) - 1), cols]
    slope = s0 * (1 - fr) + s1 * fr
    # Rock texture: gullies running down the slope, and finer grain.
    cells = max(4, int(16 * detail))
    gully = fbm2d(h, w, cells * 2, 5, seed)
    # Squash vertically then stretch back: features run down the slope.
    gully = cv2.resize(cv2.resize(gully, (w, max(8, h // 7))), (w, h), interpolation=cv2.INTER_CUBIC)
    grain = fbm2d(h, w, cells * 4, 3, seed + 5)
    # Facing: a crest rising to the right (y falling) faces left, to the sun.
    facing = np.tanh((-slope * 2.4 + (gully - 0.5) * 1.5) * 1.9)
    lit = np.clip(0.5 + 0.5 * facing * (1 if sun[0] < 0 else -1), 0, 1) ** 1.25
    lit = np.clip(lit * (0.78 + 0.36 * grain), 0, 1)
    rock_c = np.array(rock, np.float32)[None, None, :]
    dark_c = np.array(rock_dark, np.float32)[None, None, :]
    col = dark_c * (1 - lit[..., None]) + rock_c * lit[..., None]
    # Bedding: rock is laid down in layers, and the bands show where
    # the face is bare. Warped so they follow the mountain, not a ruler.
    warp = fbm2d(h, w, cells, 3, seed + 17) * amp * 0.9
    strata = 0.5 + 0.5 * np.sin((L.Y + warp) / max(2.0, amp * 0.07))
    col *= (0.84 + 0.12 * strata[..., None] + 0.12 * grain[..., None])
    # Snow: near the crest, within a share of the mountain's height that
    # wanders with the rock, and thinning where the face is steep.
    alt = 1 - np.clip(depth_px / (amp * 1.8), 0, 1)
    steep = np.clip(np.abs(slope) * 0.9, 0, 1)
    fine = fbm2d(h, w, cells * 10, 3, seed + 41)
    sn = np.clip((alt - snow_line + (gully - 0.5) * 0.25 + (fine - 0.5) * 0.22) * 8 - steep * 0.9, 0, 1)
    sshade = np.array(snow_shadow or tuple(c * 0.62 for c in (snow[0] * 0.92, snow[1] * 0.96, snow[2] * 1.06)),
                      np.float32)[None, None, :]
    snow_c = sshade * (1 - lit[..., None]) + np.array(snow, np.float32)[None, None, :] * lit[..., None]
    col = col * (1 - sn[..., None]) + snow_c * sn[..., None]
    if forest is not None:
        low = 1 - alt
        fl = np.clip((low - forest_line + (gully - 0.5) * 0.4) * 6, 0, 1)
        speck = fbm2d(h, w, cells * 8, 3, seed + 31)
        fc = np.array(forest, np.float32)[None, None, :] * (0.6 + 0.6 * speck[..., None]) * (0.65 + 0.45 * lit[..., None])
        col = col * (1 - fl[..., None]) + fc * fl[..., None]
    return np.clip(col, 0, 1)


# ── Shapes via cairo ─────────────────────────────────────────────────


def cairo_cover(L: NLayer, draw) -> np.ndarray:
    """Render a path with cairo, return its coverage as a float mask."""
    surf = cairo.ImageSurface(cairo.FORMAT_A8, L.w, L.h)
    c = cairo.Context(surf)
    c.set_antialias(cairo.ANTIALIAS_BEST)
    c.set_source_rgba(0, 0, 0, 1)
    draw(c)
    surf.flush()
    stride = surf.get_stride()
    buf = np.ndarray((L.h, stride), np.uint8, surf.get_data())[:, : L.w]
    return buf.astype(np.float32) / 255.0


def pine(c, x, y, height, width, r, droop=0.0):
    """A conifer silhouette: tiers of ragged boughs narrowing to a tip."""
    tiers = max(4, int(height / max(2.5, width * 0.35)))
    c.move_to(x, y - height)
    pts_r, pts_l = [], []
    for i in range(1, tiers + 1):
        t = i / tiers
        ty = y - height + height * t
        tw = width * 0.5 * (0.15 + 0.85 * t) * (0.85 + 0.3 * r.random())
        out_y = ty + height / tiers * (0.15 + droop)
        in_x = tw * 0.45
        pts_r += [(x + tw, out_y), (x + in_x, ty + height / tiers * 0.35)]
        pts_l += [(x - in_x, ty + height / tiers * 0.35), (x - tw, out_y)]
    for px, py in pts_r:
        c.line_to(px, py)
    c.line_to(x + width * 0.05, y)
    c.line_to(x - width * 0.05, y)
    for px, py in reversed(pts_l):
        c.line_to(px, py)
    c.close_path()


def treeline(L: NLayer, yline, spacing, h_lo, h_hi, w_ratio, seed, jitter=0.6):
    """Pines along a line, base on it. Returns coverage."""
    r = rng(seed)

    def draw(c):
        x = -spacing
        while x < L.w + spacing:
            xi = int(np.clip(x, 0, L.w - 1))
            hgt = r.uniform(h_lo, h_hi)
            pine(c, x, yline[xi] + hgt * 0.08, hgt, hgt * w_ratio * r.uniform(0.8, 1.2), r)
            c.fill()
            x += spacing * (1 - jitter / 2 + jitter * r.random())

    return cairo_cover(L, draw)


def tint(col, k):
    return tuple(min(1.0, ch * k) for ch in col)


__all__ = [
    "NLayer", "ridgeline", "coverage_below", "mountain_face", "cairo_cover", "pine", "treeline",
    "hexrgb", "rng", "fbm1d", "fbm2d", "tint",
]
