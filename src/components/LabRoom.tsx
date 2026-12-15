"use client";

import dynamic from "next/dynamic";

/**
 * A client boundary whose only job is to hold the dynamic import.
 *
 * The room is WebGL, a CSS3D layer and a post-processing chain, so
 * it cannot render on the server and should not sit in the first
 * bundle. Next 16 refuses `ssr: false` inside a Server Component,
 * and the Lab page is one because it exports metadata — so the
 * boundary lives here instead.
 */
/**
 * The placeholder wears the stage's own class rather than one of
 * its own.
 *
 * `.room3d-placeholder` had no rule anywhere in the stylesheet, so
 * for the whole of the chunk download this was an empty div with no
 * height: nothing to look at, and then the page jumping by most of
 * a screen when the real stage mounted underneath it. Borrowing
 * `.room3d-stage` means the frame, the height and the dark are
 * already correct at first paint, including the full-height mobile
 * override, and nothing moves when the room takes over.
 *
 * It carries the same "Lighting the room…" line the component shows
 * while the scene builds, so the wait reads as one continuous state
 * instead of blank, then a message, then the room. aria-busy says
 * the same thing to a screen reader.
 */
const AtelierRoom3D = dynamic(() => import("./AtelierRoom3D"), {
  ssr: false,
  loading: () => (
    <div className="room3d-stage" aria-busy="true">
      <p className="room3d-boot">Lighting the room…</p>
    </div>
  ),
});

export default function LabRoom() {
  return <AtelierRoom3D />;
}
