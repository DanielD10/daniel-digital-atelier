"""
See a bake through the window without the browser.

Each layer is mapped through the part of its plane the window shows
from a given shot, lit and hazed the way the shader will, and stacked
over a stand-in sky. The visible ranges were read off grid renders
from the room itself; they are approximate, which is fine for judging
a composition and is not a substitute for looking in the room.
"""

from __future__ import annotations

import cv2
import numpy as np

from common import HOURS, aces, lin_to_srgb, shade, srgb_to_lin

# Visible (u0, u1, v0, v1) by depth, per shot.
SHOTS = {
    "desk": {1.0: (0.25, 0.65, 0.20, 0.60), 3.0: (0.30, 0.57, 0.20, 0.50),
             7.0: (0.31, 0.52, 0.20, 0.42), 14.0: (0.31, 0.50, 0.20, 0.40)},
    "studio": {1.0: (0.27, 0.62, 0.20, 0.58), 3.0: (0.33, 0.52, 0.20, 0.40),
               7.0: (0.35, 0.48, 0.21, 0.32), 14.0: (0.35, 0.45, 0.22, 0.30)},
}


def visible(shot: str, depth: float):
    table = SHOTS[shot]
    ds = sorted(table)
    if depth <= ds[0]:
        return table[ds[0]]
    if depth >= ds[-1]:
        return table[ds[-1]]
    for a, b in zip(ds, ds[1:]):
        if a <= depth <= b:
            t = (depth - a) / (b - a)
            return tuple(table[a][i] * (1 - t) + table[b][i] * t for i in range(4))


def sky(hour: str, W: int, H: int, shot: str, horizon_v: float = 0.25):
    Hh = HOURS[hour]
    u0, u1, v0, v1 = visible(shot, 16.0)
    v = np.linspace(v1, v0, H)[:, None]
    t = np.clip((v - horizon_v) / 0.2, 0, 1)
    bot, mid, top = (srgb_to_lin(np.array(Hh[k])) for k in ("bot", "mid", "top"))
    a = np.clip(t / 0.35, 0, 1)[..., None]
    b = np.clip((t - 0.3) / 0.7, 0, 1)[..., None]
    c = bot * (1 - a) + mid * a
    c = c * (1 - b) + top * b
    return np.broadcast_to(c, (H, W, 3)).copy()


def render(layers, hour: str, shot: str, W: int = 1200, H: int = 450, sky_fn=None):
    """layers: list of (Layer, haze_base, haze_scale), back to front."""
    out = sky_fn(hour, W, H, shot) if sky_fn else sky(hour, W, H, shot)
    for layer, hb, hs in layers:
        f = layer.frame
        u0, u1, v0, v1 = visible(shot, f.depth)
        xs = np.linspace(u0, u1, W)
        ys = np.linspace(v1, v0, H)
        mapx = np.broadcast_to(np.array([f.x(u) for u in xs], np.float32)[None, :], (H, W)).copy()
        mapy = np.broadcast_to(np.array([f.y(v) for v in ys], np.float32)[:, None], (H, W)).copy()
        rgba = cv2.remap(layer.rgba().astype(np.float32), mapx, mapy, cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
        aux = cv2.remap(layer.aux_rgb().astype(np.float32), mapx, mapy, cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
        c, a = shade(rgba, aux, hour, hb, hs)
        out = out * (1 - a) + c * a
    img = lin_to_srgb(aces(out * 1.05))
    return (np.clip(img, 0, 1) * 255).astype(np.uint8)[..., ::-1]


def sheet(layers, path: str, sky_fn=None, hours=("night", "dusk", "day"), shots=("desk", "studio")):
    rows = []
    for hour in hours:
        tiles = []
        for shot in shots:
            im = render(layers, hour, shot, sky_fn=sky_fn)
            im = cv2.resize(im, (800, 300), interpolation=cv2.INTER_AREA)
            cv2.rectangle(im, (0, 0), (170, 22), (0, 0, 0), -1)
            cv2.putText(im, f"{hour} / {shot}", (6, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
            tiles.append(im)
        rows.append(np.hstack(tiles))
    cv2.imwrite(path, np.vstack(rows))
