# The black cat

The Lab's walking cat is one skinned mesh, generated here and shipped as
`public/models/black-cat.bin`. The room fetches it after it has loaded,
compiles its shaders off the main path, then lets him in.

```sh
pip install --break-system-packages numpy scikit-image fast-simplification pillow
python3 tools/cat/black_cat.py            # writes public/models/black-cat.bin (6k triangles)
python3 tools/cat/black_cat.py --sheet    # and a three-view silhouette at /tmp/cat-sheet.png
python3 tools/cat/black_cat.py --tris 9000  # a denser body, if a close-up ever needs it
```

## How it is made

- **Body.** A signed-distance field of about forty ellipsoids, tapered
  capsules and spheres (chest, waist, haunches, shoulder blades, two-jointed
  forelegs, three-jointed hind legs with a hock, toes, an eight-segment tail),
  joined with a smooth minimum so the shoulder grows out of the chest instead of
  being pushed through it. Marching cubes, a light Taubin smooth, then
  simplified and settled back onto the field. Normals come from the field
  itself, so they are smooth.
- **Rig.** 29 bones in a standing bind pose, every rest rotation the identity.
  A vertex is weighted to the bones of the shapes it is nearest, which is
  exactly where the blends are, then relaxed over the surface and cut to four
  influences.
- **Fur direction.** Each vertex carries `comb`, the way short fur lies (back
  along the body, down the legs, out along the tail), projected onto the skin.
  The shell fur in `src/lib/atelier-cat.ts` leans its strands along it.
- **Sites.** Named points the room hangs parts on: paw contacts, eye centres
  and radius, nose, ear bases, whisker and brow roots. Change the head here and
  the face follows.

## The file

Little-endian. `BCAT`, version (u16), bone count, vertex count, triangle
count, the position bounds, then per bone an 8-byte name, parent, joint and
tip; per site an 8-byte name, bone, position and radius; then positions as
16-bit fractions of the bounds, normals and `comb` as signed bytes, four bone
indices and four byte weights per vertex (summing to 255), and 16-bit indices.
`parseCatModel` reads it; `src/lib/atelier-cat.test.ts` checks the shipped file.

Edit the shapes, re-run, and look at him in the room — the animation reads
lengths, rest angles and sites from the file, so nothing on the TypeScript side
needs to change unless a bone is renamed.
