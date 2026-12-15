"""
Shared pieces for baking the window vistas.

Every scene is baked as a few image layers that hang at measured
depths behind the glass. Each layer is two maps:

  albedo  RGBA  the layer under neutral white light, alpha = coverage
  aux     RGB   R = emitted light (windows, beacons, lamps)
                G = depth inside the layer, 0 front .. 1 back, which
                    the shader turns into haze toward the live sky
                B = colour of the emitted light: 0 cool white,
                    0.5 warm, 1 red

The shader in atelier-vista.ts lights the albedo for the hour, hazes
it toward the sky's horizon colour and adds the emitted light on top,
so one bake covers noon, dusk and three in the morning.

Layers do not cover their whole plane. The planes are sized so no
camera in the rig can see past an edge, which makes them enormous —
only about a quarter of each is ever visible through the window.
A layer is therefore baked for a sub-rectangle of its plane, in plane
UV, and the pixels go where they can actually be seen.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass

import cairocffi as cairo
import cv2
import numpy as np
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), "..", "..", "public", "images", "vista")


def cover_w(d: float) -> float:
    return 4.8 + 6.6 * d


def cover_h(d: float) -> float:
    return 2.0 + 3.5 * d


@dataclass
class Frame:
    """Where a layer's image sits on its plane, and how big it is."""

    depth: float
    u0: float
    v0: float
    u1: float
    v1: float
    width: int

    @property
    def metres(self) -> tuple[float, float]:
        return (self.u1 - self.u0) * cover_w(self.depth), (self.v1 - self.v0) * cover_h(self.depth)

    @property
    def height(self) -> int:
        mw, mh = self.metres
        return int(round(self.width * mh / mw / 16.0)) * 16

    @property
    def size(self) -> tuple[int, int]:
        return self.width, self.height

    def y(self, v: float) -> float:
        """Plane v to image row (row 0 is the top, v grows upward)."""
        return (1.0 - (v - self.v0) / (self.v1 - self.v0)) * self.height

    def x(self, u: float) -> float:
        return (u - self.u0) / (self.u1 - self.u0) * self.width

    @property
    def px_per_m(self) -> float:
        return self.width / self.metres[0]

    def spec(self) -> list[float]:
        return [round(self.u0, 3), round(self.v0, 3), round(self.u1, 3), round(self.v1, 3)]


# The three planes every layered scene uses. Ranges come from rendering
# a labelled grid at each depth from all four shots, desktop and phone:
# the window shows v 0.18-0.6 of a near plane and 0.18-0.42 of a far
# one, and u 0.25-0.75. The margins cover pointer drift and breathing.
NEAR = Frame(1.2, 0.13, 0.05, 0.87, 0.70, 2048)
MID = Frame(3.5, 0.18, 0.07, 0.82, 0.58, 2560)
FAR = Frame(8.0, 0.21, 0.09, 0.79, 0.50, 1536)


# ── Noise ────────────────────────────────────────────────────────────


def rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(seed)


def noise1d(n: int, cells: int, seed: int) -> np.ndarray:
    """Smooth value noise, n samples spanning `cells` random knots."""
    r = rng(seed)
    knots = r.random(cells + 3)
    t = np.linspace(0, cells, n, endpoint=False)
    i = t.astype(int)
    f = t - i
    f = f * f * (3 - 2 * f)
    return knots[i] * (1 - f) + knots[i + 1] * f


def fbm1d(n: int, cells: int, octaves: int, seed: int, gain: float = 0.5) -> np.ndarray:
    total = np.zeros(n)
    amp, norm = 1.0, 0.0
    for o in range(octaves):
        total += noise1d(n, cells * (2**o), seed + o * 101) * amp
        norm += amp
        amp *= gain
    return total / norm


def noise2d(h: int, w: int, cells: tuple[int, int], seed: int) -> np.ndarray:
    r = rng(seed)
    g = r.random((cells[1] + 1, cells[0] + 1)).astype(np.float32)
    return cv2.resize(g, (w, h), interpolation=cv2.INTER_CUBIC)


def fbm2d(h: int, w: int, cells: int, octaves: int, seed: int, gain: float = 0.5) -> np.ndarray:
    aspect = w / h
    total = np.zeros((h, w), np.float32)
    amp, norm = 1.0, 0.0
    for o in range(octaves):
        c = cells * (2**o)
        total += noise2d(h, w, (max(1, int(c * aspect)), c), seed + o * 37) * amp
        norm += amp
        amp *= gain
    return np.clip(total / norm, 0, 1)


# ── Canvas ───────────────────────────────────────────────────────────


class Layer:
    """One baked layer: an albedo canvas and an aux canvas, same size."""

    def __init__(self, frame: Frame):
        self.frame = frame
        w, h = frame.size
        self.w, self.h = w, h
        self.alb = cairo.ImageSurface(cairo.FORMAT_ARGB32, w, h)
        self.aux = cairo.ImageSurface(cairo.FORMAT_ARGB32, w, h)
        self.ca = cairo.Context(self.alb)
        self.cx = cairo.Context(self.aux)
        for c in (self.ca, self.cx):
            c.set_antialias(cairo.ANTIALIAS_BEST)
        # aux starts black and opaque; alpha is unused there.
        self.cx.set_source_rgb(0, 0, 0)
        self.cx.paint()

    # Arrays view cairo's premultiplied BGRA directly.
    def alb_array(self) -> np.ndarray:
        self.alb.flush()
        return np.ndarray((self.h, self.w, 4), np.uint8, self.alb.get_data())

    def aux_array(self) -> np.ndarray:
        self.aux.flush()
        return np.ndarray((self.h, self.w, 4), np.uint8, self.aux.get_data())

    def rgba(self) -> np.ndarray:
        """Straight (non-premultiplied) RGBA float 0..1."""
        a = self.alb_array().astype(np.float32) / 255.0
        alpha = a[..., 3:4]
        rgb = np.where(alpha > 1e-4, a[..., :3] / np.maximum(alpha, 1e-4), 0.0)
        return np.concatenate([rgb[..., ::-1], alpha], axis=-1)

    def aux_rgb(self) -> np.ndarray:
        a = self.aux_array().astype(np.float32) / 255.0
        return a[..., :3][..., ::-1]

    def save(self, folder: str, name: str, lo: bool = True) -> dict:
        os.makedirs(folder, exist_ok=True)
        rgba = np.clip(bleed(self.rgba()) * 255 + 0.5, 0, 255).astype(np.uint8)
        aux = np.clip(self.aux_rgb() * 255 + 0.5, 0, 255).astype(np.uint8)
        out = {}
        for suffix, scale in (("", 1), (".lo", 2)) if lo else (("", 1),):
            a_img, x_img = rgba, aux
            if scale > 1:
                a_img = cv2.resize(rgba, (self.w // scale, self.h // scale), interpolation=cv2.INTER_AREA)
                # Bright points vanish when averaged down; keep most of
                # their peak so a lit window survives the halving.
                x_img = cv2.resize(aux, (self.w // scale, self.h // scale), interpolation=cv2.INTER_AREA)
                peak = cv2.resize(cv2.dilate(aux, np.ones((scale, scale), np.uint8)),
                                  (self.w // scale, self.h // scale), interpolation=cv2.INTER_NEAREST)
                x_img[..., 0] = np.maximum(x_img[..., 0], (peak[..., 0] * 0.8).astype(np.uint8))
                x_img[..., 2] = np.where(x_img[..., 0] > 8, peak[..., 2], x_img[..., 2])
            ap = os.path.join(folder, f"{name}{suffix}.webp")
            xp = os.path.join(folder, f"{name}.aux{suffix}.webp")
            Image.fromarray(a_img, "RGBA").save(ap, "WEBP", quality=86, method=6, alpha_quality=90)
            # On disk the channels are reordered: light in G, depth in R,
            # hue in B. Lossy WebP keeps colour at half resolution and
            # green carries most of the luma, so the one signal that has
            # to stay sharp — which windows are lit — goes there. Depth is
            # smooth and hue only matters where light is, so both survive
            # the softer channels.
            disk = np.stack([x_img[..., 1], x_img[..., 0], x_img[..., 2]], axis=-1)
            Image.fromarray(disk, "RGB").save(xp, "WEBP", quality=90, method=6)
            out[suffix or "hi"] = (os.path.getsize(ap), os.path.getsize(xp))
        return out


def bleed(rgba: np.ndarray) -> np.ndarray:
    """Carry edge colour out into the empty pixels.

    Transparent pixels still have a colour, and mipmapping averages it
    in: left black, every silhouette gets a dark rim as it shrinks
    into the distance, which by day reads as an outline drawn round
    the skyline. Filling them with the colour of the nearest solid
    pixel (push-pull over a few scales) makes the averaging harmless.
    Alpha is untouched.
    """
    a = rgba[..., 3:4]
    rgb = rgba[..., :3]
    solid = (a > 0.5).astype(np.float32)
    acc = rgb * solid
    w = solid.copy()
    out = rgb.copy()
    hole = solid[..., 0] < 0.5
    for k in (3, 9, 27, 81, 243):
        num = cv2.blur(acc, (k, k))
        den = cv2.blur(w, (k, k))[..., None] if w.ndim == 2 else cv2.blur(w, (k, k))
        if den.ndim == 2:
            den = den[..., None]
        fill = num / np.maximum(den, 1e-6)
        take = hole & (den[..., 0] > 1e-4)
        out[take] = fill[take]
        hole &= ~take
        if not hole.any():
            break
    return np.concatenate([out, a], axis=-1)


def hexrgb(h: str) -> tuple[float, float, float]:
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))


def mix(a, b, t):
    return tuple(a[i] * (1 - t) + b[i] * t for i in range(3))


# ── Preview ──────────────────────────────────────────────────────────

# Rough stand-ins for the hour's light, so a bake can be judged without
# the browser. The real values come from the room's mood table.
HOURS = {
    "day": dict(day=1.0, sun=(1.0, 0.98, 0.94), amb=(0.18, 0.22, 0.32), haze=hexrgb("#b9cbe0"),
                top=hexrgb("#4f7fbf"), mid=hexrgb("#8fb3dc"), bot=hexrgb("#d6e2ee"), lights=0.0),
    "dusk": dict(day=0.45, sun=(1.0, 0.62, 0.38), amb=(0.16, 0.12, 0.22), haze=hexrgb("#e59a74"),
                 top=hexrgb("#2a2a5c"), mid=hexrgb("#8a4f7a"), bot=hexrgb("#f0a070"), lights=0.75),
    "night": dict(day=0.0, sun=(1, 1, 1), amb=(0.075, 0.085, 0.15), haze=hexrgb("#3a2350"),
                  top=hexrgb("#07061a"), mid=hexrgb("#241048"), bot=hexrgb("#5a2058"), lights=1.0),
}


def srgb_to_lin(c):
    c = np.asarray(c, np.float32)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(c, 0, None)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def shade(layer_rgba, aux, hour, haze_base, haze_scale, t=0.0):
    """What atelier-vista's layer shader does, in numpy (linear light)."""
    H = HOURS[hour]
    alb = srgb_to_lin(layer_rgba[..., :3])
    light = srgb_to_lin(np.array(mix(H["amb"], H["sun"], H["day"])))
    c = alb * light
    hz = np.clip(haze_base + aux[..., 1:2] * haze_scale, 0, 1)
    c = c * (1 - hz) + srgb_to_lin(np.array(H["haze"])) * hz
    b = aux[..., 2:3]
    cool, warm, red = srgb_to_lin(np.array([0.66, 0.80, 1.0])), srgb_to_lin(np.array([1.0, 0.70, 0.36])), srgb_to_lin(np.array([1.0, 0.12, 0.08]))
    lc = np.where(b < 0.5, cool * (1 - b * 2) + warm * (b * 2), warm * (1 - (b - 0.5) * 2) + red * ((b - 0.5) * 2))
    gain = np.where(b > 0.9, 3.6, 1.25)
    c = c + lc * aux[..., 0:1] * gain * H["lights"] * (1 - hz * 0.6)
    return c, layer_rgba[..., 3:4]


def aces(x):
    a, b, c, d, e = 2.51, 0.03, 2.43, 0.59, 0.14
    return np.clip((x * (a * x + b)) / (x * (c * x + d) + e), 0, 1)
