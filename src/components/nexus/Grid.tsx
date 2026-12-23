import type { CSSProperties } from "react";

/**
 * The grid the instrument stands on.
 *
 * A horizon, a floor that runs to it in perspective, and two light
 * cycles that ride it once when the page opens and leave their trails
 * lit. Pure decoration, so it is hidden from assistive tech and from
 * print, and it renders on the server: no script, nothing to hydrate.
 *
 * The floor is a flat plane tipped back in CSS, so the trails are drawn
 * in the plane's own coordinates and the browser does the perspective:
 * they thin and close up as they near the horizon, the way a line on a
 * real floor would. The drawing is 4000 units wide and centred on the
 * vanishing point, so a phone sees the middle of the same floor a
 * desktop does; each gets a route laid out for what it can see, and
 * each route keeps to right angles and never crosses the other.
 */

type Ride = { d: string; tone: "green" | "amber"; delay: number; time: number };

// Plane units: x runs across the floor with the vanishing point at
// 2000, y runs from the horizon (0) toward the viewer. Legs along y
// race at the horizon; legs along x cross the floor.
const WIDE: Ride[] = [
  { d: "M 2131 440 V 260 H 1950 V 60", tone: "green", delay: 0.4, time: 2.2 },
  { d: "M 1100 70 H 1700 V 200 H 1880", tone: "amber", delay: 0.9, time: 2.8 },
];

const NARROW: Ride[] = [
  { d: "M 2064 440 V 170 H 1975 V 40", tone: "green", delay: 0.4, time: 2.2 },
  { d: "M 1700 40 H 1880 V 120 H 1950", tone: "amber", delay: 0.9, time: 2 },
];

function Rides({ rides, fit }: { rides: Ride[]; fit: "wide" | "narrow" }) {
  // Each drawing gets its own filter id: one hidden by a media query
  // can't lend its filter to the other in every engine.
  const blur = `nex-ride-blur-${fit}`;
  return (
    <svg
      className={`nex-trails nex-trails--${fit}`}
      viewBox="0 0 4000 440"
      width="4000"
      height="440"
      focusable="false"
    >
      <defs>
        <filter id={blur} filterUnits="userSpaceOnUse" x="0" y="-60" width="4000" height="560">
          <feGaussianBlur stdDeviation="9" />
        </filter>
      </defs>
      {rides.map((r, i) => {
        const style = {
          "--ride-delay": `${r.delay}s`,
          "--ride-time": `${r.time}s`,
        } as CSSProperties;
        return (
          <g key={i} className={`nex-ride nex-ride--${r.tone}`} style={style}>
            <path className="nex-ride-glow" d={r.d} pathLength={1} filter={`url(#${blur})`} />
            <path className="nex-ride-wall" d={r.d} pathLength={1} />
            <path className="nex-ride-tip" d={r.d} pathLength={1} />
          </g>
        );
      })}
    </svg>
  );
}

export default function Grid() {
  return (
    <div className="nex-grid" aria-hidden="true">
      <div className="nex-grid-bloom" />
      <div className="nex-grid-floor">
        <div className="nex-grid-plane">
          <Rides rides={WIDE} fit="wide" />
          <Rides rides={NARROW} fit="narrow" />
        </div>
      </div>
      <div className="nex-grid-horizon" />
    </div>
  );
}
