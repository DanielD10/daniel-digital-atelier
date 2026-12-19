# Window vistas

The baked scenes behind the Lab's window. Each scene is a few image
layers hung at measured depths behind the glass, over a procedural sky
that follows the room's hour.

    pip install cairocffi opencv-python numpy pillow
    python3 tools/vistas/city.py

Writes `public/images/vista/<scene>/{far,mid,near}[.aux][.lo].webp`
and a preview sheet of the scene at night, dusk and day.

- **albedo** (`far.webp`): the layer under neutral white light, alpha
  is coverage. The shader lights it for the hour.
- **aux** (`far.aux.webp`): R depth inside the layer (haze toward the
  live sky), G emitted light, B its colour (cool, warm, red).
- **`.lo`**: half size, loaded on touch devices and low-core machines.

The plane rects in `common.py` (`NEAR`, `MID`, `FAR`) must match the
ones in `src/lib/atelier-vista.ts`. They were read off a labelled grid
rendered from every camera shot, desktop and phone.
