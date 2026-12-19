import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCatModel } from "./atelier-cat";

/* The shipped model, read the way the room reads it. */
const file = readFileSync(resolve(__dirname, "../../public/models/black-cat.bin"));
const buf = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
const cat = parseCatModel(buf);

describe("black cat model", () => {
  it("has the skeleton the animation drives", () => {
    const names = cat.bones.map((b) => b.name);
    for (const n of ["hips", "spine", "chest", "neck", "head", "tail0", "tail7"]) expect(names).toContain(n);
    for (const side of ["L", "R"]) {
      for (const n of ["scap", "arm", "fore", "hand", "thigh", "shin", "foot", "toes"]) {
        expect(names).toContain(`${n}${side}`);
      }
    }
    // One root, and every parent comes before its child.
    expect(cat.bones.filter((b) => b.parent < 0)).toHaveLength(1);
    cat.bones.forEach((b, i) => expect(b.parent).toBeLessThan(i));
  });

  it("names every point the room hangs a part on", () => {
    for (const s of ["pawL", "pawR", "hpawL", "hpawR", "eyeL", "eyeR", "nose", "earL", "earR", "whiskL", "whiskR", "browL", "browR"]) {
      expect(cat.sites.has(s)).toBe(true);
    }
    expect(cat.sites.get("eyeL")!.r).toBeGreaterThan(0.005);
  });

  it("is a sound skinned mesh", () => {
    const g = cat.geometry;
    const pos = g.getAttribute("position");
    const idx = g.getIndex()!;
    const si = g.getAttribute("skinIndex");
    const sw = g.getAttribute("skinWeight");
    expect(pos.count).toBeGreaterThan(1000);
    expect(idx.count % 3).toBe(0);
    for (let i = 0; i < idx.count; i++) expect(idx.getX(i)).toBeLessThan(pos.count);
    for (let v = 0; v < pos.count; v++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        expect(si.getComponent(v, k)).toBeLessThan(cat.bones.length);
        sum += (sw.array as Uint8Array)[v * 4 + k];
      }
      // Weights are bytes and always add up to the whole.
      expect(sum).toBe(255);
    }
  });

  it("stands on the floor and faces the way the room expects", () => {
    const g = cat.geometry;
    g.computeBoundingBox();
    const box = g.boundingBox!;
    // Paws at the floor, not under it or floating over it.
    expect(box.min.y).toBeGreaterThan(-0.004);
    expect(box.min.y).toBeLessThan(0.004);
    // Nose toward +x, tail toward -x.
    expect(box.max.x).toBeGreaterThan(0.25);
    expect(box.min.x).toBeLessThan(-0.35);
  });

  it("is wound with its faces outward", () => {
    const g = cat.geometry;
    const p = g.getAttribute("position");
    const n = g.getAttribute("normal");
    const idx = g.getIndex()!;
    let out = 0;
    const tris = idx.count / 3;
    for (let t = 0; t < tris; t++) {
      const [a, b, c] = [idx.getX(t * 3), idx.getX(t * 3 + 1), idx.getX(t * 3 + 2)];
      const ux = p.getX(b) - p.getX(a), uy = p.getY(b) - p.getY(a), uz = p.getZ(b) - p.getZ(a);
      const vx = p.getX(c) - p.getX(a), vy = p.getY(c) - p.getY(a), vz = p.getZ(c) - p.getZ(a);
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const nx = n.getX(a) + n.getX(b) + n.getX(c);
      const ny = n.getY(a) + n.getY(b) + n.getY(c);
      const nz = n.getZ(a) + n.getZ(b) + n.getZ(c);
      if (cx * nx + cy * ny + cz * nz > 0) out++;
    }
    // Inside out, the renderer culls the outside and shows the far wall.
    expect(out / tris).toBeGreaterThan(0.99);
  });

  it("refuses a file that is not one", () => {
    expect(() => parseCatModel(new ArrayBuffer(64))).toThrow();
  });
});
