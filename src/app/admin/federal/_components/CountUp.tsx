"use client";

import { useEffect, useState } from "react";

/** Counts 0 -> value once per tab session (key). Reduced motion, a repeat visit, or a changed value shows the value at once.
 * The number on screen always ends at `value`: the effect re-runs when the value changes, and a cleanup never leaves it part-way (a guard that
 * ran only once left it at 0 after React's double effect run in development, and at the old figure when the value changed under a mounted page). */
export default function CountUp({ value, id, ms = 1100 }: { value: number; id: string; ms?: number }) {
  const [n, setN] = useState(value);
  useEffect(() => {
    let seen = false;
    try { seen = sessionStorage.getItem(`fed-count-${id}`) === "1"; } catch {}
    // The sync setState is intended: show the real figure at once (repeat visit, reduced motion, zero), never a part-way count.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (seen || value === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setN(value); return; }
    try { sessionStorage.setItem(`fed-count-${id}`, "1"); } catch {}
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setN(Math.round(value * (1 - Math.pow(1 - p, 4)))); // ease-out-quart
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    setN(0);
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); setN(value); };
  }, [value, id, ms]);
  return <>{n}</>;
}
