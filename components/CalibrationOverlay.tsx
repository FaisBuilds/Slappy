"use client";

import type { CalibrationPhase } from "@/lib/slap-detector";

interface CalibrationOverlayProps {
  phase: CalibrationPhase;
  baselineProgress: number;
  isMovingDuringBaseline: boolean;
  capturedSlaps: number;
  targetSlaps: number;
  liveLevel: number;
  justCalibrated: boolean;
  canCancel: boolean;
  onSkip: () => void;
  onCancel: () => void;
}

export default function CalibrationOverlay({
  phase,
  baselineProgress,
  isMovingDuringBaseline,
  capturedSlaps,
  targetSlaps,
  liveLevel,
  justCalibrated,
  canCancel,
  onSkip,
  onCancel,
}: CalibrationOverlayProps) {
  const isBaseline = phase === "baseline";
  const isCapture = phase === "capture_slaps";
  const isDone = justCalibrated && phase === "ready";

  if (!isBaseline && !isCapture && !isDone) {
    return null;
  }

  const remaining = Math.max(0, targetSlaps - capturedSlaps);
  const captureHeadline =
    capturedSlaps === 0
      ? `Slap lightly ${targetSlaps} times`
      : remaining === 1
        ? "1 more light slap!"
        : `${remaining} more…`;

  const progressPct = Math.round(Math.min(1, Math.max(0, baselineProgress)) * 100);
  const meterPct = Math.round(Math.min(1, Math.max(0.04, liveLevel)) * 100);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="calibration-title"
      className="fixed inset-0 z-40 flex items-center justify-center bg-[#141416]/90 px-6 transition-opacity duration-150"
    >
      <div className="w-full max-w-xs rounded-[2rem] border border-white/10 bg-[#1c1b1e]/95 p-7 text-center shadow-[0_24px_64px_rgba(0,0,0,0.55)]">
        {isBaseline && (
          <>
            <p className="mb-2 text-[11px] font-semibold tracking-[0.22em] text-[#f4b65f]/85 uppercase">
              Step 1 of 2
            </p>
            <h2
              id="calibration-title"
              className="mb-2 text-2xl font-black tracking-tight text-foreground"
            >
              Hold still
            </h2>
            <p
              className={`mb-6 text-sm ${
                isMovingDuringBaseline
                  ? "text-[#f5bd63]"
                  : "text-muted-foreground"
              }`}
            >
              {isMovingDuringBaseline
                ? "Keep it steady for a moment…"
                : "Reading your phone's sensor…"}
            </p>

            <div className="mx-auto mb-6 h-2.5 w-full overflow-hidden rounded-full bg-white/8">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#ff755f] via-[#ffad68] to-[#f5c46e] transition-[width] duration-100 ease-out"
                style={{ width: `${Math.max(8, progressPct)}%` }}
              />
            </div>

            <button
              type="button"
              onClick={canCancel ? onCancel : onSkip}
              className="text-xs font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
            >
              {canCancel ? "Cancel" : "Skip"}
            </button>
          </>
        )}

        {isCapture && (
          <>
            <p className="mb-2 text-[11px] font-semibold tracking-[0.22em] text-[#f4b65f]/85 uppercase">
              Step 2 of 2
            </p>
            <h2
              id="calibration-title"
              className="mb-2 text-2xl font-black tracking-tight text-foreground"
            >
              {captureHeadline}
            </h2>
            <p className="mb-6 text-sm text-muted-foreground">
              Tap or slap the back/side lightly — works with any cover
            </p>

            <div
              className="mb-6 flex items-center justify-center gap-4"
              aria-label={`${capturedSlaps} of ${targetSlaps} calibration slaps captured`}
            >
              {Array.from({ length: targetSlaps }, (_, i) => {
                const filled = i < capturedSlaps;
                const isNext = i === capturedSlaps;
                return (
                  <span
                    key={i}
                    className={`flex h-11 w-11 items-center justify-center rounded-full border-2 text-sm font-bold transition-all duration-200 ${
                      filled
                        ? "scale-105 border-[#ff927f] bg-[#ff755f] text-[#28120e] shadow-[0_0_20px_rgba(255,117,95,0.45)]"
                        : isNext
                          ? "border-[#f4b65f]/70 bg-[#f4b65f]/10 text-[#f5c46e] animate-pulse"
                          : "border-white/15 bg-white/5 text-muted-foreground/60"
                    }`}
                  >
                    {filled ? "✓" : i + 1}
                  </span>
                );
              })}
            </div>

            <div className="mx-auto mb-6">
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/8">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#f4b65f] to-[#ff755f] transition-[width] duration-75 ease-out"
                  style={{ width: `${meterPct}%` }}
                />
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground/65">
                Doesn&apos;t add to your slap count
              </p>
            </div>

            <div className="flex items-center justify-center gap-5">
              <button
                type="button"
                onClick={onSkip}
                className="text-xs font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
              >
                Use default
              </button>
              {canCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="text-xs font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
                >
                  Cancel
                </button>
              )}
            </div>
          </>
        )}

        {isDone && (
          <div className="py-2">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border-2 border-[#f4b65f]/50 bg-[#f4b65f]/15 text-2xl font-black text-[#f5c46e] shadow-[0_0_24px_rgba(244,182,95,0.3)]">
              ✓
            </div>
            <h2
              id="calibration-title"
              className="mb-1 text-2xl font-black tracking-tight text-foreground"
            >
              You&apos;re ready!
            </h2>
            <p className="text-sm text-muted-foreground">
              Tuned to your phone
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
