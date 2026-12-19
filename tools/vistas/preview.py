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

from common import HOURS, aces, env_for, hexrgb, lin_to_srgb, shade, srgb_to_lin

# Visible (u0, u1, v0, v1) by depth, per shot.
SHOTS = {
    # Re-read from zoomed grid renders. The bottom is the sill; the top
    # of the desk shot is cut by the viewport, not the window frame.
    "desk": {1.0: (0.25, 0.66, 0.200, 0.565), 3.0: (0.30, 0.58, 0.215, 0.450),
             7.0: (0.31, 0.53, 0.208, 0.396), 14.0: (0.31, 0.50, 0.200, 0.387)},
    "studio": {1.0: (0.25, 0.62, 0.220, 0.500), 3.0: (0.33, 0.53, 0.200, 0.380),
               7.0: (0.35, 0.49, 0.195, 0.305), 14.0: (0.35, 0.46, 0.200, 0.300)},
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


def sky(hour: str, W: int, H: int, shot: str, horizon_v: float = 0.25, env=None):
    Hh = env or env_for(None, hour)
    u0, u1, v0, v1 = visible(shot, 16.0)
    v = np.linspace(v1, v0, H)[:, None]
    t = np.clip((v - 0.235) / 0.17, 0, 1)
    bot, mid, top = (np.array(Hh[k + "_lin"], np.float32) for k in ("bot", "mid", "top"))
    a = np.clip(t / 0.5, 0, 1)[..., None]
    a = a * a * (3 - 2 * a)
    b = np.clip((t - 0.38) / 0.62, 0, 1)[..., None]
    b = b * b * (3 - 2 * b)
    c = bot * (1 - a) + mid * a
    c = c * (1 - b) + top * b
    return np.broadcast_to(c, (H, W, 3)).copy()


def render(layers, hour: str, shot: str, W: int = 1200, H: int = 450, sky_fn=None, scene=None):
    """layers: list of (Layer, haze_base, haze_scale), back to front."""
    env = env_for(scene, hour)
    out = sky_fn(hour, W, H, shot, env) if sky_fn else sky(hour, W, H, shot, env=env)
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
        c, a = shade(rgba, aux, hour, hb, hs, env=env)
        out = out * (1 - a) + c * a
    exposure = {"day": 0.82, "dusk": 1.05, "dawn": 1.05, "night": 1.2}[hour]
    img = lin_to_srgb(aces(out * exposure))
    return (np.clip(img, 0, 1) * 255).astype(np.uint8)[..., ::-1]


SCENE_INDEX = {"city": 0, "space": 1, "mountains": 2, "ocean": 3, "forest": 4, "desert": 5,
               "aurora": 6, "snowfield": 7, "sunset": 8, "storm": 9}


def gpu_skies(scene: str, hours, shots, W=1200, H=450, time=37.0):
    """Render the real sky shader for each (hour, shot), in linear light.

    Runs atelier-vista's SKY_FRAG through three.js into a float target
    over the exact part of the sky plane each shot sees, so the preview
    composites the bakes over the actual sky and not a stand-in.
    """
    import json
    import subprocess
    import tempfile

    jobs, keys = [], []
    for hour in hours:
        env = env_for(scene, hour)
        for shot in shots:
            u0, u1, v0, v1 = visible(shot, 16.0)
            out = tempfile.mktemp(suffix=".f32")
            jobs.append(dict(scene=SCENE_INDEX[scene], W=W, H=H, time=time, out=out,
                             horizon={"ocean": 0.255, "storm": 0.255}.get(scene, 0.235),
                             top=list(env["top_lin"]), mid=list(env["mid_lin"]), bot=list(env["bot_lin"]),
                             stars={"night": 1.0, "dusk": 0.45, "dawn": 0.3, "day": 0.0}[hour] if "fixed" not in _mood(scene) else _fixed_stars(scene),
                             day=env.get("day", 0.0), range=[u0, v0, u1, v1]))
            keys.append((hour, shot))
    jf = tempfile.mktemp(suffix=".json")
    with open(jf, "w") as fh:
        json.dump(jobs, fh)
    res = subprocess.run(["node", "/tmp/skyh/serve.mjs", jf], capture_output=True, text=True, timeout=600)
    if res.returncode != 0 or "PAGE" in res.stdout:
        print(res.stdout[-3000:], res.stderr[-2000:])
    out = {}
    for key, job in zip(keys, jobs):
        a = np.fromfile(job["out"], np.float32).reshape(H, W, 4)[::-1, :, :3]
        out[key] = a.copy()
    return out


def _mood(scene):
    from common import SCENE_MOODS

    return SCENE_MOODS.get(scene, {})


def _fixed_stars(scene):
    return {"space": 1.0, "aurora": 1.0, "sunset": 0.0, "storm": 0.0}.get(scene, 0.0)


def sheet(layers, path: str, sky_fn=None, hours=("night", "dusk", "day"), shots=("desk", "studio"), scene=None):
    if scene in SCENE_INDEX and sky_fn is None:
        skies = gpu_skies(scene, hours, shots)
        sky_fn = lambda hour, W, H, shot, env: skies[(hour, shot)]  # noqa: E731
    rows = []
    for hour in hours:
        tiles = []
        for shot in shots:
            im = render(layers, hour, shot, sky_fn=sky_fn, scene=scene)
            im = cv2.resize(im, (800, 300), interpolation=cv2.INTER_AREA)
            cv2.rectangle(im, (0, 0), (170, 22), (0, 0, 0), -1)
            cv2.putText(im, f"{hour} / {shot}", (6, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
            tiles.append(im)
        rows.append(np.hstack(tiles))
    cv2.imwrite(path, np.vstack(rows))
