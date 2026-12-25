"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AMBIENT_SRC } from "@/lib/assets";

type SoundName = "hover" | "click" | "whoosh";

interface SiteContextValue {
  /** True once the preloader intro has finished. */
  introDone: boolean;
  finishIntro: () => void;
  /** Sound-ready UI: off by default. */
  soundOn: boolean;
  toggleSound: () => void;
  play: (name: SoundName) => void;
}

const SiteContext = createContext<SiteContextValue | null>(null);

export function useSite(): SiteContextValue {
  const ctx = useContext(SiteContext);
  if (!ctx) throw new Error("useSite must be used within <SiteProvider>");
  return ctx;
}

const BLIP: Record<SoundName, { f: number; d: number; v: number; type: OscillatorType; up?: boolean }> = {
  hover: { f: 880, d: 0.05, v: 0.025, type: "sine" },
  click: { f: 523, d: 0.09, v: 0.05, type: "triangle" },
  whoosh: { f: 160, d: 0.28, v: 0.04, type: "sawtooth", up: true },
};

export function SiteProvider({ children }: { children: ReactNode }) {
  const [introDone, setIntroDone] = useState(false);
  const [soundOn, setSoundOn] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const ambientRef = useRef<HTMLAudioElement | null>(null);

  const finishIntro = useCallback(() => setIntroDone(true), []);

  const getAudioCtx = useCallback(() => {
    if (!audioCtxRef.current) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (Ctor) audioCtxRef.current = new Ctor();
    }
    return audioCtxRef.current;
  }, []);

  const play = useCallback(
    (name: SoundName) => {
      if (!soundOn) return;
      const ac = getAudioCtx();
      if (!ac) return;
      try {
        if (ac.state === "suspended") void ac.resume();
        const now = ac.currentTime;
        const cfg = BLIP[name];
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = cfg.type;
        osc.frequency.setValueAtTime(cfg.f, now);
        if (cfg.up)
          osc.frequency.exponentialRampToValueAtTime(cfg.f * 3.4, now + cfg.d);
        gain.gain.setValueAtTime(cfg.v, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + cfg.d);
        osc.connect(gain).connect(ac.destination);
        osc.start(now);
        osc.stop(now + cfg.d);
      } catch {
        /* audio is best-effort */
      }
    },
    [soundOn, getAudioCtx],
  );

  const toggleSound = useCallback(() => {
    setSoundOn((prev) => {
      const next = !prev;
      const ac = getAudioCtx();
      if (ac?.state === "suspended") void ac.resume();
      const ambient = ambientRef.current;
      if (ambient && AMBIENT_SRC) {
        if (next) void ambient.play().catch(() => {});
        else ambient.pause();
      }
      return next;
    });
  }, [getAudioCtx]);

  // A confirming blip when the user turns sound on.
  useEffect(() => {
    if (soundOn) play("click");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soundOn]);

  return (
    <SiteContext.Provider
      value={{ introDone, finishIntro, soundOn, toggleSound, play }}
    >
      {AMBIENT_SRC ? (
        <audio
          ref={ambientRef}
          src={AMBIENT_SRC}
          loop
          preload="none"
          aria-hidden
        />
      ) : null}
      {children}
    </SiteContext.Provider>
  );
}
