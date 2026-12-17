#!/usr/bin/env python3
"""
The black cat, modelled as one surface and rigged.

    python3 tools/cat/black_cat.py           writes public/models/black-cat.bin
    python3 tools/cat/black_cat.py --sheet   and a three-view silhouette sheet

The old walking cat was a capsule with four sticks and a sphere on
the front: every part a separate shape, so every joint was a seam
and the legs were pendulums. This one is how a game would do it.

The body is a signed-distance field: forty-odd ellipsoids, tapered
capsules and spheres, each tied to a bone, blended into each other
with a smooth minimum so the shoulder grows out of the chest and
the haunch out of the hip instead of being pushed through them.
That field is polygonised once, here, simplified to a few thousand
triangles, and skinned: every vertex is weighted to the bones of
the shapes it is nearest, which is exactly where the blends are, so
the skin bends where the body bends.

The room cannot do this at load time on a phone, so it is done
once, offline, and shipped as a small binary the room fetches.

Dependencies: numpy, scikit-image, fast-simplification, Pillow.
"""

from __future__ import annotations

import argparse
import math
import struct
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from skimage.measure import marching_cubes
import fast_simplification

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "public" / "models" / "black-cat.bin"

# ═══════════════════════════════════════════════════════════════
#  The rig
#
#  Bind pose: standing, facing +X, y up, z to the cat's right.
#  Every bone's rest rotation is the identity, so a bone's local
#  axes are the room's axes in this pose — which is what lets the
#  animation drive a leg with one angle about z.
# ═══════════════════════════════════════════════════════════════

L, R = -1.0, 1.0


def fore(s):
    return dict(
        scap=(0.085, 0.232, s * 0.030),
        shoulder=(0.118, 0.172, s * 0.042),
        elbow=(0.090, 0.112, s * 0.044),
        wrist=(0.104, 0.031, s * 0.041),
        tip=(0.131, 0.008, s * 0.041),
    )


HX = 0.012  # the hind quarters, brought forward: a shorter, rounder cat


def hind(s):
    return dict(
        hip=(-0.122 + HX, 0.176, s * 0.044),
        knee=(-0.082 + HX, 0.112, s * 0.047),
        hock=(-0.152 + HX, 0.061, s * 0.044),
        ball=(-0.138 + HX, 0.017, s * 0.042),
        tip=(-0.111 + HX, 0.008, s * 0.042),
    )


def tail_joints():
    """Eight segments, drooping a little more toward the tip."""
    pts = [np.array([-0.166 + HX, 0.214, 0.0])]
    for i in range(8):
        a = math.radians(-8 - i * 2.6)
        step = 0.0345
        p = pts[-1] + step * np.array([-math.cos(a), math.sin(a), 0.0])
        pts.append(p)
    return pts


TAIL = tail_joints()
TAIL_R = [0.0188 - i * (0.0188 - 0.0088) / 8 for i in range(9)]

BONES: list[tuple[str, str | None, tuple[float, float, float]]] = [
    ("hips", None, (-0.115 + HX, 0.200, 0.0)),
    ("spine", "hips", (-0.030 + HX / 2, 0.205, 0.0)),
    ("chest", "spine", (0.050, 0.205, 0.0)),
    ("neck", "chest", (0.118, 0.210, 0.0)),
    ("head", "neck", (0.178, 0.262, 0.0)),
]
for side, s in (("L", L), ("R", R)):
    f = fore(s)
    BONES += [
        (f"scap{side}", "chest", f["scap"]),
        (f"arm{side}", f"scap{side}", f["shoulder"]),
        (f"fore{side}", f"arm{side}", f["elbow"]),
        (f"hand{side}", f"fore{side}", f["wrist"]),
    ]
for side, s in (("L", L), ("R", R)):
    h = hind(s)
    BONES += [
        (f"thigh{side}", "hips", h["hip"]),
        (f"shin{side}", f"thigh{side}", h["knee"]),
        (f"foot{side}", f"shin{side}", h["hock"]),
        (f"toes{side}", f"foot{side}", h["ball"]),
    ]
for i in range(8):
    BONES.append((f"tail{i}", "hips" if i == 0 else f"tail{i-1}", tuple(TAIL[i])))

BONE_INDEX = {b[0]: i for i, b in enumerate(BONES)}
assert len(BONES) <= 32 and all(len(b[0]) <= 8 for b in BONES)

# Where each chain ends — the length and rest angle of its last bone.
TIPS = {
    "head": (0.266, 0.273, 0.0),
    "handL": fore(L)["tip"], "handR": fore(R)["tip"],
    "toesL": hind(L)["tip"], "toesR": hind(R)["tip"],
    "tail7": tuple(TAIL[8]),
}

# ═══════════════════════════════════════════════════════════════
#  Distance functions
# ═══════════════════════════════════════════════════════════════


def rot(rz=0.0, ry=0.0):
    """World→local: a column per local axis, so q_local = q @ M."""
    cz, sz = math.cos(rz), math.sin(rz)
    cy, sy = math.cos(ry), math.sin(ry)
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    return Ry @ Rz


def sd_ellipsoid(P, c, r, M=None):
    q = P - np.asarray(c)
    if M is not None:
        q = q @ M
    r = np.asarray(r)
    k0 = np.linalg.norm(q / r, axis=1)
    k1 = np.linalg.norm(q / (r * r), axis=1)
    return k0 * (k0 - 1.0) / np.maximum(k1, 1e-12)


def sd_sphere(P, c, r):
    return np.linalg.norm(P - np.asarray(c), axis=1) - r


def sd_round_cone(P, a, b, r1, r2):
    """Inigo Quilez's tapered capsule."""
    a = np.asarray(a, float)
    b = np.asarray(b, float)
    ba = b - a
    l2 = float(ba @ ba)
    rr = r1 - r2
    a2 = l2 - rr * rr
    il2 = 1.0 / l2
    pa = P - a
    y = pa @ ba
    z = y - l2
    x = pa * l2 - np.outer(y, ba)
    x2 = np.einsum("ij,ij->i", x, x)
    y2 = y * y * l2
    z2 = z * z * l2
    k = math.copysign(1.0, rr) * rr * rr * x2 if rr != 0 else np.zeros_like(x2)
    out = (np.sqrt(np.maximum(x2 * a2 * il2, 0)) + y * rr) * il2 - r1
    m1 = np.sign(z) * a2 * z2 > k
    m2 = (np.sign(y) * a2 * y2 < k) & ~m1
    out = np.where(m1, np.sqrt(x2 + z2) * il2 - r2, out)
    out = np.where(m2, np.sqrt(x2 + y2) * il2 - r1, out)
    return out


def smin(a, b, k):
    if k <= 0:
        return np.minimum(a, b)
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * k * 0.25


@dataclass
class Prim:
    fn: object
    bone: str
    k: float  # how softly it joins what is already there
    sub: bool = False
    sigma: float = 0.0  # skinning blend width; defaults from k

    def d(self, P):
        return self.fn(P)


PRIMS: list[Prim] = []


def add(fn, bone, k, sub=False, sigma=0.0):
    PRIMS.append(Prim(fn, bone, k, sub, sigma))


def E(c, r, rz=0.0, ry=0.0):
    M = rot(rz, ry) if (rz or ry) else None
    c = tuple(c)
    r = tuple(r)
    return lambda P: sd_ellipsoid(P, c, r, M)


def S(c, r):
    c = tuple(c)
    return lambda P: sd_sphere(P, c, r)


def C(a, b, r1, r2):
    a = tuple(a)
    b = tuple(b)
    return lambda P: sd_round_cone(P, a, b, r1, r2)


def mz(p, s):
    return (p[0], p[1], p[2] * s)


# ── The torso ────────────────────────────────────────────────
# Deep at the chest, tucked at the waist, round over the hips —
# the line every cat silhouette is recognised by.
add(E((0.052, 0.190, 0), (0.090, 0.059, 0.049), rz=-0.10), "chest", 0, sigma=0.02)
add(E((0.120, 0.170, 0), (0.041, 0.050, 0.039)), "chest", 0.03, sigma=0.016)
add(E((-0.040 + HX / 2, 0.193, 0), (0.074, 0.049, 0.044)), "spine", 0.045, sigma=0.022)
add(E((-0.025 + HX / 2, 0.168, 0), (0.066, 0.033, 0.040), rz=0.06), "spine", 0.03, sigma=0.018)
add(E((-0.120 + HX, 0.199, 0), (0.062, 0.049, 0.048)), "hips", 0.045, sigma=0.022)
add(E((-0.160 + HX, 0.190, 0), (0.037, 0.042, 0.041)), "hips", 0.03, sigma=0.016)
# A soft fold of belly in front of the hind legs.
add(E((-0.075 + HX, 0.150, 0), (0.045, 0.022, 0.036)), "spine", 0.025, sigma=0.016)

for side, s in (("L", L), ("R", R)):
    # Shoulder blades, which roll under the skin as she walks.
    add(E(mz((0.090, 0.213, 0.031), s), (0.041, 0.037, 0.021), rz=0.35), f"scap{side}", 0.026, sigma=0.014)
    # The haunch, laid along the thigh bone.
    add(E(mz((-0.116 + HX, 0.158, 0.037), s), (0.050, 0.064, 0.027), rz=0.565), f"thigh{side}", 0.03, sigma=0.016)

# ── Neck and head ────────────────────────────────────────────
add(C((0.112, 0.204, 0), (0.183, 0.258, 0), 0.043, 0.034), "neck", 0.032, sigma=0.018)
add(E((0.146, 0.198, 0), (0.033, 0.040, 0.037)), "neck", 0.028, sigma=0.016)

HEAD_AT = np.array((0.178, 0.262, 0.0))
HS = 1.13  # head scale


def hp(p):
    return tuple(HEAD_AT + (np.asarray(p, float) - HEAD_AT) * HS)


def hr(r):
    return tuple(np.asarray(r, float) * HS) if not np.isscalar(r) else r * HS


add(E(hp((0.198, 0.283, 0)), hr((0.046, 0.041, 0.043)), rz=-0.10), "head", 0.02, sigma=0.012)
for s in (L, R):
    add(E(hp(mz((0.212, 0.266, 0.024), s)), hr((0.030, 0.025, 0.024))), "head", 0.016)
    add(E(hp(mz((0.238, 0.262, 0.011), s)), hr((0.0172, 0.0135, 0.0142))), "head", 0.008)
    # A soft brow — enough to shade the eye, not enough to scowl.
    add(E(hp(mz((0.217, 0.301, 0.019), s)), hr((0.012, 0.0055, 0.011)), rz=-0.15), "head", 0.012)
add(C(hp((0.216, 0.293, 0)), hp((0.247, 0.274, 0)), hr(0.0145), hr(0.0086)), "head", 0.012)
add(E(hp((0.231, 0.247, 0)), hr((0.016, 0.0092, 0.0128))), "head", 0.008)
EYE = [hp((0.229, 0.2845, s * 0.0228)) for s in (L, R)]
EYE_R = 0.0116 * HS
for e in EYE:
    add(S((e[0] + 0.0015 * HS, e[1], e[2]), 0.0121 * HS), "head", 0.006, sub=True)

# ── Forelegs ─────────────────────────────────────────────────
for side, s in (("L", L), ("R", R)):
    f = fore(s)
    add(C(f["shoulder"], f["elbow"], 0.0245, 0.0178), f"arm{side}", 0.026, sigma=0.012)
    add(S(np.add(f["elbow"], (-0.0065, 0.002, 0)), 0.0158), f"fore{side}", 0.008, sigma=0.008)
    add(C(f["elbow"], f["wrist"], 0.0168, 0.0118), f"fore{side}", 0.012, sigma=0.009)
    add(S(np.add(f["wrist"], (-0.0045, 0.0, 0)), 0.0112), f"hand{side}", 0.008, sigma=0.007)
    paw = (0.1175, 0.0128, s * 0.041)
    add(E(paw, (0.0212, 0.0126, 0.0165)), f"hand{side}", 0.012, sigma=0.008)
    for dz, dx in ((-0.0102, -0.0032), (-0.0034, 0.0), (0.0034, 0.0), (0.0102, -0.0032)):
        add(S((0.1325 + dx, 0.0088, s * 0.041 + dz), 0.0063), f"hand{side}", 0.004, sigma=0.006)

# ── Hind legs ────────────────────────────────────────────────
for side, s in (("L", L), ("R", R)):
    h = hind(s)
    add(C(h["hip"], h["knee"], 0.030, 0.0192), f"thigh{side}", 0.02, sigma=0.012)
    add(C(h["knee"], h["hock"], 0.0172, 0.0106), f"shin{side}", 0.012, sigma=0.009)
    add(S(np.add(h["hock"], (-0.0062, 0.0035, 0)), 0.0096), f"foot{side}", 0.006, sigma=0.007)
    add(C(h["hock"], h["ball"], 0.0106, 0.0104), f"foot{side}", 0.008, sigma=0.008)
    paw = (-0.1275 + HX, 0.0128, s * 0.042)
    add(E(paw, (0.0232, 0.0126, 0.0166)), f"toes{side}", 0.01, sigma=0.008)
    for dz, dx in ((-0.0102, -0.0032), (-0.0034, 0.0), (0.0034, 0.0), (0.0102, -0.0032)):
        add(S((-0.1085 + HX + dx, 0.0086, s * 0.042 + dz), 0.0061), f"toes{side}", 0.004, sigma=0.006)

# ── Tail ─────────────────────────────────────────────────────
for i in range(8):
    add(C(TAIL[i], TAIL[i + 1], TAIL_R[i], TAIL_R[i + 1]), f"tail{i}", 0.02 if i == 0 else 0.004, sigma=0.008)


def field(P: np.ndarray) -> np.ndarray:
    d = None
    for p in PRIMS:
        v = p.d(P)
        if d is None:
            d = v
        elif p.sub:
            d = -smin(-d, v, p.k)
        else:
            d = smin(d, v, p.k)
    return d


def gradient(P: np.ndarray, h=2e-4) -> np.ndarray:
    g = np.zeros_like(P)
    for i in range(3):
        o = np.zeros(3)
        o[i] = h
        g[:, i] = field(P + o) - field(P - o)
    n = np.linalg.norm(g, axis=1, keepdims=True)
    return g / np.maximum(n, 1e-12)


# ═══════════════════════════════════════════════════════════════
#  Polygonise, simplify, settle back onto the surface
# ═══════════════════════════════════════════════════════════════

LO = np.array([-0.475, -0.004, -0.078])
HI = np.array([0.280, 0.335, 0.078])
VOXEL = 0.0022


def grid_field():
    xs = np.arange(LO[0], HI[0] + VOXEL, VOXEL)
    ys = np.arange(LO[1], HI[1] + VOXEL, VOXEL)
    zs = np.arange(LO[2], HI[2] + VOXEL, VOXEL)
    out = np.empty((len(xs), len(ys), len(zs)), np.float32)
    # A slab of x at a time, to keep memory flat.
    YY, ZZ = np.meshgrid(ys, zs, indexing="ij")
    flat = np.stack([np.zeros(YY.size), YY.ravel(), ZZ.ravel()], 1)
    for i, x in enumerate(xs):
        flat[:, 0] = x
        out[i] = field(flat).reshape(YY.shape)
    return out, (xs, ys, zs)


def taubin(V, F, iters=6, lam=0.5, mu=-0.53):
    n = len(V)
    edges = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    edges = np.concatenate([edges, edges[:, ::-1]])
    deg = np.bincount(edges[:, 0], minlength=n).astype(float)
    for _ in range(iters):
        for f in (lam, mu):
            acc = np.zeros_like(V)
            np.add.at(acc, edges[:, 0], V[edges[:, 1]])
            V = V + f * (acc / np.maximum(deg, 1)[:, None] - V)
    return V


def project(V, iters=3):
    """Newton steps back onto the zero set, undoing the shrink."""
    for _ in range(iters):
        d = field(V)
        g = gradient(V)
        V = V - d[:, None] * g
    return V


def mesh(target_tris: int):
    vol, (xs, ys, zs) = grid_field()
    verts, faces, _, _ = marching_cubes(vol, 0.0, spacing=(VOXEL, VOXEL, VOXEL))
    verts = verts + LO
    print(f"marching cubes: {len(verts)} verts, {len(faces)} tris")
    verts = taubin(verts, faces, iters=4)
    reduction = 1.0 - target_tris / len(faces)
    v2, f2 = fast_simplification.simplify(verts.astype(np.float32), faces.astype(np.int32), reduction, agg=6)
    print(f"simplified: {len(v2)} verts, {len(f2)} tris")
    v2 = project(v2.astype(np.float64))
    f2 = f2.astype(np.int64)
    # Counter-clockwise seen from outside, which is what three.js
    # treats as the front. Checked against the field's own normals
    # so the skin can never ship inside out.
    fn = np.cross(v2[f2[:, 1]] - v2[f2[:, 0]], v2[f2[:, 2]] - v2[f2[:, 0]])
    out = np.einsum("ij,ij->i", fn, gradient(v2[f2].mean(1)))
    if (out > 0).mean() < 0.5:
        f2 = f2[:, ::-1]
    assert (np.einsum("ij,ij->i", np.cross(v2[f2[:, 1]] - v2[f2[:, 0]], v2[f2[:, 2]] - v2[f2[:, 0]]), gradient(v2[f2].mean(1))) > 0).mean() > 0.99
    return v2, f2


# ═══════════════════════════════════════════════════════════════
#  Skinning
# ═══════════════════════════════════════════════════════════════


def weights(V, F):
    nb = len(BONES)
    W = np.zeros((len(V), nb))
    ds = []
    for p in PRIMS:
        if p.sub:
            continue
        ds.append((p, p.d(V)))
    dmin = np.min(np.stack([d for _, d in ds]), axis=0)
    for p, d in ds:
        sig = p.sigma or max(0.004, 0.5 * p.k)
        w = np.exp(-np.maximum(d - dmin, 0) / sig)
        W[:, BONE_INDEX[p.bone]] += w
    W /= W.sum(1, keepdims=True)
    # Relax over the surface so no edge carries a step.
    edges = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    edges = np.concatenate([edges, edges[:, ::-1]])
    deg = np.bincount(edges[:, 0], minlength=len(V)).astype(float)
    for _ in range(3):
        acc = np.zeros_like(W)
        np.add.at(acc, edges[:, 0], W[edges[:, 1]])
        W = 0.5 * W + 0.5 * acc / np.maximum(deg, 1)[:, None]
    # Four influences, the most the shader takes.
    idx = np.argsort(-W, axis=1)[:, :4]
    top = np.take_along_axis(W, idx, 1)
    top[top < 0.02] = 0
    top /= top.sum(1, keepdims=True)
    return idx, top


def bone_dir(name):
    i = BONE_INDEX[name]
    j = np.array(BONES[i][2])
    kids = [b for b in BONES if b[1] == name and not b[0].startswith(("scap", "thigh", "tail", "neck"))]
    if name in TIPS:
        end = np.array(TIPS[name])
    elif name == "chest":
        end = np.array(BONES[BONE_INDEX["spine"]][2])  # fur runs tailward
    elif name in ("hips", "spine"):
        end = j + np.array([-0.1, -0.02, 0])
    elif name == "neck":
        end = j + np.array([-0.07, -0.05, 0])
    elif kids:
        end = np.array(kids[0][2])
    else:
        end = j + np.array([-0.1, 0, 0])
    if name == "head":
        end = j + np.array([-0.1, -0.01, 0])  # back over the skull
    v = end - j
    return v / np.linalg.norm(v)


def comb(V, N, idx, W):
    dirs = np.array([bone_dir(b[0]) for b in BONES])
    c = np.einsum("vk,vkj->vj", W, dirs[idx])
    c -= np.einsum("vj,vj->v", c, N)[:, None] * N
    n = np.linalg.norm(c, axis=1, keepdims=True)
    return c / np.maximum(n, 1e-9)


# ═══════════════════════════════════════════════════════════════
#  Output
# ═══════════════════════════════════════════════════════════════


def tip_of(name):
    if name in TIPS:
        return np.array(TIPS[name], float)
    kids = [b for b in BONES if b[1] == name]
    # The chain child, not the side branches off the chest or hips.
    order = {"hips": "spine", "spine": "chest", "chest": "neck", "neck": "head"}
    want = order.get(name)
    for b in kids:
        if want is None or b[0] == want:
            return np.array(b[2], float)
    return np.array(BONES[BONE_INDEX[name]][2], float)


def sites():
    """Points the room needs on the body, in the bind pose."""
    out = []
    for side, s in (("L", L), ("R", R)):
        out.append((f"paw{side}", f"hand{side}", (0.1175, 0.0, s * 0.041), 0.0))
        out.append((f"hpaw{side}", f"toes{side}", (-0.1155 + HX, 0.0, s * 0.042), 0.0))
    for side, e in zip(("L", "R"), EYE):
        out.append((f"eye{side}", "head", e, EYE_R))
    out.append(("nose", "head", hp((0.2545, 0.2775, 0.0)), 0.0068 * HS))
    for side, s in (("L", L), ("R", R)):
        out.append((f"ear{side}", "head", hp(mz((0.190, 0.312, 0.030), s)), 0.040 * HS))
        out.append((f"whisk{side}", "head", hp(mz((0.247, 0.2615, 0.0175), s)), 0.0))
        out.append((f"brow{side}", "head", hp(mz((0.226, 0.303, 0.019), s)), 0.0))
    return out


def pack(V, F, N, Cb, idx, W):
    lo = V.min(0)
    size = V.max(0) - lo
    q = np.round((V - lo) / size * 65535).astype("<u2")
    n8 = np.clip(np.round(N * 127), -127, 127).astype("i1")
    c8 = np.clip(np.round(Cb * 127), -127, 127).astype("i1")
    w8 = np.round(W * 255).astype(int)
    # Make every row sum to exactly 255.
    w8[:, 0] += 255 - w8.sum(1)
    w8 = w8.astype("u1")
    i8 = idx.astype("u1")
    out = bytearray()
    out += b"BCAT"
    st = sites()
    out += struct.pack("<HHII", 2, len(BONES), len(V), len(F))
    out += struct.pack("<3f3f", *lo, *size)
    for name, parent, j in BONES:
        out += name.encode().ljust(8, b"\0")
        out += struct.pack("<hh3f3f", -1 if parent is None else BONE_INDEX[parent], 0, *j, *tip_of(name))
    out += struct.pack("<HH", len(st), 0)
    for name, bone, at, r in st:
        out += name.encode().ljust(8, b"\0")
        out += struct.pack("<HH4f", BONE_INDEX[bone], 0, *at, r)
    out += q.tobytes()
    if len(out) % 4:
        out += b"\0" * (4 - len(out) % 4)
    pad = np.zeros((len(V), 1), "i1")
    out += np.hstack([n8, pad]).tobytes()
    out += np.hstack([c8, pad]).tobytes()
    out += i8.tobytes()
    out += w8.tobytes()
    out += F.astype("<u2").tobytes()
    return bytes(out)


def sheet(path):
    from PIL import Image

    def view(axis_drop, flip_rows=True):
        vol, (xs, ys, zs) = grid_field_coarse()
        inside = vol < 0
        # depth from the viewer's side
        if axis_drop == 2:  # side view, looking along -z from +z
            hit = inside.any(2)
            depth = np.argmax(inside[:, :, ::-1], axis=2) / inside.shape[2]
            img = (1 - depth) * hit
            img = img.T[::-1]
        elif axis_drop == 1:  # top view
            hit = inside.any(1)
            depth = np.argmax(inside[:, ::-1, :], axis=1) / inside.shape[1]
            img = (1 - depth) * hit
            img = img.T
        else:  # front view, from +x
            hit = inside.any(0)
            depth = np.argmax(inside[::-1, :, :], axis=0) / inside.shape[0]
            img = (1 - depth) * hit
            img = img[:, ::-1].T[::-1]
        return (np.clip(img * 1.6 - 0.2, 0, 1) * 255).astype(np.uint8)

    a = view(2)
    b = view(1)
    c = view(0)
    H = a.shape[0] + b.shape[0] + 8
    W = max(a.shape[1], b.shape[1]) + c.shape[1] + 8
    canvas = np.full((H, W), 40, np.uint8)
    canvas[: a.shape[0], : a.shape[1]] = np.maximum(canvas[: a.shape[0], : a.shape[1]], a)
    canvas[a.shape[0] + 8 :, : b.shape[1]] = np.maximum(canvas[a.shape[0] + 8 :, : b.shape[1]], b)
    canvas[: c.shape[0], a.shape[1] + 8 : a.shape[1] + 8 + c.shape[1]] = c
    Image.fromarray(canvas).resize((W * 2, H * 2), Image.NEAREST).save(path)
    print("sheet", path)


def grid_field_coarse():
    global VOXEL
    keep = VOXEL
    VOXEL = 0.0018
    try:
        return grid_field()
    finally:
        VOXEL = keep


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheet", action="store_true")
    ap.add_argument("--tris", type=int, default=9000)
    ap.add_argument("--only-sheet", action="store_true")
    a = ap.parse_args()
    if a.sheet or a.only_sheet:
        sheet("/tmp/cat-sheet.png")
        if a.only_sheet:
            return
    V, F = mesh(a.tris)
    N = gradient(V)
    idx, W = weights(V, F)
    Cb = comb(V, N, idx, W)
    data = pack(V, F, N, Cb, idx, W)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(data)
    print(f"wrote {OUT.relative_to(REPO)}: {len(data)/1024:.1f} KB, {len(V)} verts, {len(F)} tris, {len(BONES)} bones")


if __name__ == "__main__":
    main()
