"use client";

import { useSlap } from "@/hooks/useSlap";
import { usePlayer } from "@/hooks/usePlayer";
import type { SlapIntensity } from "@/lib/slap-detector";

import FloatingEmojis from "@/components/FloatingEmojis";
import SlapZone from "@/components/SlapZone";
import SlapCounter from "@/components/SlapCounter";
import CalibrationOverlay from "@/components/CalibrationOverlay";
import { useCallback, useEffect, useRef, useState } from "react";

export default function Home() {
  const { totalSlaps, isLoaded, addSlap } = usePlayer();
  const [impactIntensity, setImpactIntensity] = useState<SlapIntensity | null>(
    null
  );
  const [lastNeonTone, setLastNeonTone] = useState<SlapIntensity>("light");
  const [hardShakeKey, setHardShakeKey] = useState(0);
  const impactTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (impactTimerRef.current != null) {
        window.clearTimeout(impactTimerRef.current);
      }
    };
  }, []);

  const triggerImpact = useCallback((intensity: SlapIntensity) => {
    if (impactTimerRef.current != null) {
      window.clearTimeout(impactTimerRef.current);
    }

    setLastNeonTone(intensity);
    setImpactIntensity(intensity);
    if (intensity === "hard") {
      setHardShakeKey((k) => k + 1);
    }

    const holdMs =
      intensity === "hard" ? 440 : intensity === "medium" ? 300 : 230;
    impactTimerRef.current = window.setTimeout(() => {
      impactTimerRef.current = null;
      setImpactIntensity(null);
    }, holdMs);
  }, []);

  const handleSlap = useCallback(() => {
    addSlap();
  }, [addSlap]);

  const {
    phase,
    soundsReady,
    soundLoadFailed,
    baselineProgress,
    isMovingDuringBaseline,
    capturedSlaps,
    targetSlaps,
    liveLevel,
    justCalibrated,
    canCancelCalibration,
    registerManualSlap,
    startRecalibration,
    skipCalibration,
    cancelCalibration,
  } = useSlap({
    isEnabled: isLoaded,
    onImpact: triggerImpact,
    onSlap: handleSlap,
  });

  const isCalibrationOverlayOpen =
    phase === "baseline" ||
    phase === "capture_slaps" ||
    (justCalibrated && phase === "ready");

  const handleManualSlap = () => {
    registerManualSlap();
  };

  const readiness = !soundsReady
    ? soundLoadFailed
      ? { label: "Sounds unavailable", tone: "unavailable" as const }
      : { label: "Loading sounds…", tone: "pending" as const }
    : phase === "ready"
      ? { label: "Accelerometer ready", tone: "ready" as const }
      : phase === "unavailable"
        ? { label: "Sensor unavailable", tone: "unavailable" as const }
        : phase === "detecting"
          ? { label: "Checking sensor…", tone: "pending" as const }
          : phase === "settling"
            ? { label: "Waking sensor…", tone: "pending" as const }
            : phase === "capture_slaps"
              ? {
                  label: `Calibrating (${capturedSlaps}/${targetSlaps})`,
                  tone: "pending" as const,
                }
              : { label: "Calibrating… hold still", tone: "pending" as const };

  const pillClasses = `inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-xs font-semibold shadow-lg transition-colors ${
    readiness.tone === "ready"
      ? "border-amber-300/25 bg-[#23201b] text-amber-200 hover:border-amber-300/40 hover:bg-[#2b2720]"
      : readiness.tone === "pending"
        ? "border-amber-300/20 bg-[#1e1d1c] text-amber-100"
        : "border-[#ff806b]/30 bg-[#261b1a] text-[#ffab9d]"
  }`;

  const canRecalibrate = soundsReady && phase === "ready";
  const isGlowActive = impactIntensity != null;

  const counterGlowGradient =
    lastNeonTone === "hard"
      ? "radial-gradient(circle, rgba(255,14,48,0.85) 0%, rgba(255,24,62,0.38) 42%, rgba(255,14,48,0) 74%)"
      : lastNeonTone === "medium"
        ? "radial-gradient(circle, rgba(168,85,247,0.52) 0%, rgba(192,132,252,0.18) 45%, rgba(168,85,247,0) 72%)"
        : "radial-gradient(circle, rgba(255,117,95,0.32) 0%, rgba(255,117,95,0) 70%)";

  const counterScaleClass =
    impactIntensity === "hard"
      ? "scale-120"
      : isGlowActive
        ? "scale-110"
        : "scale-100";

  return (
    <div className="app-shell relative min-h-[100svh] w-full overflow-hidden select-none text-foreground">
      {/* GPU-composited neon screen-edge flashes (opacity-only transitions, zero blur lag) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 z-20 transition-opacity duration-200 ease-out will-change-[opacity] ${
          impactIntensity === "medium" ? "opacity-100" : "opacity-0"
        }`}
        style={{
          boxShadow:
            "inset 0 0 72px 12px rgba(168, 85, 247, 0.55), inset 0 0 18px 2px rgba(216, 180, 254, 0.5)",
        }}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 z-20 transition-opacity duration-300 ease-out will-change-[opacity] ${
          impactIntensity === "hard" ? "opacity-100" : "opacity-0"
        }`}
        style={{
          background:
            "radial-gradient(circle at 50% 45%, rgba(255, 14, 48, 0.24) 0%, rgba(255, 10, 42, 0.36) 100%)",
          boxShadow:
            "inset 0 0 140px 34px rgba(255, 12, 46, 0.92), inset 0 0 36px 8px rgba(255, 110, 130, 0.85)",
        }}
      />

      {!isCalibrationOverlayOpen && (
        <div className="absolute top-6 left-1/2 z-50 -translate-x-1/2">
          {canRecalibrate ? (
            <button
              type="button"
              onClick={startRecalibration}
              aria-label="Accelerometer ready. Tap to recalibrate."
              title="Tap to recalibrate"
              className={`${pillClasses} cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f4b65f]`}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[#f5bd63]"
              />
              <span>{readiness.label}</span>
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="ml-0.5 h-3.5 w-3.5 opacity-70"
              >
                <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
                <path d="M13.5 2.5v2.75H10.75" />
              </svg>
            </button>
          ) : (
            <span role="status" aria-live="polite" className={pillClasses}>
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${
                  readiness.tone === "unavailable"
                    ? "bg-[#ff806b]"
                    : "bg-[#f5bd63]"
                } ${readiness.tone === "pending" ? "animate-pulse" : ""}`}
              />
              {readiness.label}
            </span>
          )}
        </div>
      )}

      <FloatingEmojis paused={isCalibrationOverlayOpen} />

      <div
        className={`relative z-10 flex min-h-[100svh] flex-col items-center justify-center ${
          hardShakeKey === 0
            ? ""
            : hardShakeKey % 2 === 1
              ? "hard-slap-shake-a"
              : "hard-slap-shake-b"
        }`}
      >
        <div
          className={`relative transition-transform duration-150 ease-out will-change-transform ${counterScaleClass}`}
        >
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute -inset-24 rounded-full transition-opacity duration-200 ${
              isGlowActive ? "opacity-100" : "opacity-0"
            }`}
            style={{ background: counterGlowGradient }}
          />
          <div className="relative">
            <SlapCounter count={totalSlaps} impactIntensity={impactIntensity} />
          </div>
        </div>

        <SlapZone
          onSlap={handleManualSlap}
          disabled={!isLoaded || isCalibrationOverlayOpen}
        />
      </div>

      <CalibrationOverlay
        phase={phase}
        baselineProgress={baselineProgress}
        isMovingDuringBaseline={isMovingDuringBaseline}
        capturedSlaps={capturedSlaps}
        targetSlaps={targetSlaps}
        liveLevel={liveLevel}
        justCalibrated={justCalibrated}
        canCancel={canCancelCalibration}
        onSkip={skipCalibration}
        onCancel={cancelCalibration}
      />
    </div>
  );
}
