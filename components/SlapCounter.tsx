"use client";

import type { SlapIntensity } from "@/lib/slap-detector";

interface SlapCounterProps {
  count: number;
  impactIntensity?: SlapIntensity | null;
}

export default function SlapCounter({
  count,
  impactIntensity = null,
}: SlapCounterProps) {
  const borderClass =
    impactIntensity === "hard"
      ? "!border-[#ff2446] bg-[#ff1438]/15 shadow-[0_0_52px_rgba(255,20,56,0.75),inset_0_0_26px_rgba(255,20,56,0.35)]"
      : impactIntensity === "medium"
        ? "!border-[#c084fc]/85 shadow-[0_0_28px_rgba(168,85,247,0.45)]"
        : "";

  return (
    <div
      className={`counter-panel mb-12 text-center transition-colors duration-150 ${borderClass}`}
    >
      <p className="mb-2 text-sm font-semibold tracking-[0.24em] text-muted-foreground">
        SLAPS
      </p>
      <p
        aria-live="polite"
        className="counter-value text-7xl font-black tabular-nums"
      >
        {count}
      </p>
    </div>
  );
}
