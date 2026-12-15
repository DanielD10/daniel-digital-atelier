"use client";

import { useSyncExternalStore } from "react";

/**
 * One ambient track, one audio element, however many controls.
 *
 * The site header has a sound toggle and the Lab's desk machine has
 * a player. Each owning its own Audio would mean two copies of the
 * same loop running out of phase against each other — which sounds
 * exactly as bad as it reads. So the element lives here and the
 * controls are views onto it: press play on the desk and the header
 * toggle lights up too.
 */

const SRC = "/audio/ambient.mp3";
/** Slow in, quick out. Waiting over a second for silence after
 *  pressing pause reads as the button not having worked. */
const FADE_IN_MS = 1100;
const FADE_OUT_MS = 380;
const STEP_MS = 40;

export type AmbientState = {
  playing: boolean;
  /** False once the file has failed to load, or autoplay was refused. */
  available: boolean;
  volume: number;
};

const INITIAL: AmbientState = { playing: false, available: true, volume: 0.75 };

let state: AmbientState = INITIAL;
let audio: HTMLAudioElement | null = null;
let fade: number | null = null;

const listeners = new Set<() => void>();

function set(patch: Partial<AmbientState>) {
  const next = { ...state, ...patch };
  if (
    next.playing === state.playing &&
    next.available === state.available &&
    next.volume === state.volume
  ) {
    return; // Identity has to stay stable or every subscriber re-renders.
  }
  state = next;
  for (const notify of listeners) notify();
}

function ensure(): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  if (audio) return audio;

  /* Order matters here, and getting it wrong is invisible.
     `new Audio(SRC)` sets src in the constructor, which starts the
     fetch on the spot — setting preload="none" on the next line is
     already too late, and the whole track came down on every visit
     to the Lab whether or not anyone pressed play. On a phone that
     is half a megabyte competing with the three.js chunks for the
     same connection, to play nothing. Empty constructor, preload
     first, src last. */
  const el = new Audio();
  el.preload = "none";
  el.loop = true;
  el.src = SRC;
  el.volume = 0;
  el.addEventListener("error", () => set({ available: false, playing: false }));
  audio = el;
  return el;
}

function stopFade() {
  if (fade !== null) {
    window.clearInterval(fade);
    fade = null;
  }
}

/**
 * Every play or pause takes the next token.
 *
 * A fade owns a callback that runs up to a second later, and the
 * fade-out's callback is `el.pause()`. Press pause then play again
 * before it lands and that stale callback pauses the playback you
 * just started — the button appears to work, then the music dies a
 * beat later for no visible reason. The token means a fade can
 * only finish the job it was started for.
 */
let token = 0;

function fadeTo(el: HTMLAudioElement, to: number, ms: number, onDone?: () => void) {
  stopFade();

  const mine = ++token;
  const from = el.volume;
  const steps = Math.max(1, Math.round(ms / STEP_MS));
  let step = 0;

  fade = window.setInterval(() => {
    if (mine !== token) {
      stopFade();
      return;
    }
    step += 1;
    const t = Math.min(1, step / steps);
    el.volume = Math.max(0, Math.min(1, from + (to - from) * t));
    if (t >= 1) {
      stopFade();
      if (mine === token) onDone?.();
    }
  }, STEP_MS);
}

export async function playAmbient(): Promise<void> {
  const el = ensure();
  if (!el || !state.available) return;

  userStopped = false;
  try {
    await el.play();
    fadeTo(el, state.volume, FADE_IN_MS);
    set({ playing: true });
  } catch {
    // Autoplay refusal or a missing file. The site works in
    // silence, so this stays quiet — but it does NOT latch
    // `available` off. A refusal is usually about this particular
    // gesture, and permanently disabling the button over one of
    // them leaves someone staring at a dead control they can
    // never retry.
    set({ playing: false });
  }
}

export function pauseAmbient(): void {
  userStopped = true;
  set({ playing: false });
  const el = audio;
  if (!el) return;
  fadeTo(el, 0, FADE_OUT_MS, () => el.pause());
}

/**
 * Start the room's sound as early as the browser will allow.
 *
 * Which is later than you would like. Every current browser
 * refuses to play audible media until the page has had a real
 * user gesture — it is a platform rule, enforced above our code,
 * and there is no flag or trick that turns it off. Chrome will
 * sometimes allow it outright on a site you visit often, so the
 * first attempt is worth making and occasionally lands.
 *
 * When it does not, the next touch, key, scroll or click starts
 * it — which for anyone actually using the page is within a
 * second or two of arriving. The listener detaches after one
 * shot, and it checks `userStopped` first so that if the very
 * gesture that fires it was someone pressing the sound off, it
 * does not immediately switch it back on.
 */
let armed = false;
let userStopped = false;

const KICKERS = ["pointerdown", "keydown", "touchstart", "wheel", "scroll"] as const;

export function armAmbient(): void {
  if (armed || typeof window === "undefined") return;
  armed = true;

  /* The speculative attempt waits for an idle moment, the gesture
     listeners below do not.

     preload="none" governs the element until something asks it to
     play; play() then fetches the whole track, and it does that
     even when the browser is about to refuse the playback. So this
     one call pulled half a megabyte down the same connection as
     the three.js chunks, on every arrival, to make a sound that on
     a phone is refused every single time — iOS has no "visited
     often" exemption to land on.

     Deferring it keeps the behaviour and drops it out of the
     critical path: where the attempt would have been allowed it
     still is, a moment later. A gesture is the case that reliably
     works, and a download the user just asked for by touching the
     page is one worth making, so that path stays immediate. */
  /* Not requestIdleCallback: it fires in the first gap after parse,
     which is before the chunks have even finished arriving, so the
     fetch lands in the middle of the load exactly as before.

     And not at all where a pointer is coarse. The "visited often"
     exemption is a desktop Chrome behaviour; a touch browser
     refuses un-gestured audio every time without exception, so the
     attempt there is not a long shot, it is a guaranteed miss that
     costs half a megabyte. Those devices wait for the gesture,
     which is the one thing that does work. */
  const speculative = !window.matchMedia("(pointer: coarse)").matches;
  if (speculative) {
    const attempt = () => {
      const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 400));
      idle(() => {
        if (!state.playing && !userStopped) void playAmbient();
      });
    };
    if (document.readyState === "complete") attempt();
    else window.addEventListener("load", attempt, { once: true });
  }

  const kick = () => {
    detach();
    if (!state.playing && state.available && !userStopped) void playAmbient();
  };
  const detach = () => {
    for (const e of KICKERS) window.removeEventListener(e, kick);
  };
  for (const e of KICKERS) window.addEventListener(e, kick, { passive: true });
}

export function toggleAmbient(): void {
  if (state.playing) pauseAmbient();
  else void playAmbient();
}

export function setAmbientVolume(v: number): void {
  const volume = Math.max(0, Math.min(1, v));
  set({ volume });
  // Dragging a slider mid-fade should win: the fade is a transition
  // between two intents, and the drag is a newer one.
  if (audio && state.playing) {
    stopFade();
    audio.volume = volume;
  }
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useAmbient(): AmbientState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );
}
