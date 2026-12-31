# Slappy — Project Context & Architecture

Slappy is a local-only mobile/web app that maps physical device slaps or
a manual tap to a single-voice sound effect, reactive neon visual feedback,
and a locally stored slap total.

## Interface

- Dark background (`#141416`) with warm coral and amber accents.
- A sensor and sound readiness pill appears at the top; once the accelerometer
  is ready, tapping the pill lets the user recalibrate anytime.
- The main area contains the slap counter and `SlapZone` manual tap target,
  with GPU-composited floating emoji artwork behind the controls.
- Impact feedback scales by slap intensity: warm coral on light slaps,
  neon purple glow + screen-edge flash on medium slaps, and blazing neon red
  flash + micro screen-shake + double-beat haptic on hard slaps.

## Calibration, slap detection, and sound

- On startup, `usePlayer.ts` loads the slap total from device `localStorage`.
- `lib/slap-detector.ts` deduplicates repeated browser sensor readings, separates
  high-frequency slap shocks from low-frequency wrist shaking (pure 3-axis
  accelerometer, no gyroscope required), and normalizes per phone (`1g` scale
  and refresh rate).
- First install runs a quick 2-step guided calibration (`CalibrationOverlay.tsx`):
  1.2 s stillness baseline + 3 light slaps (which do not increment the counter),
  saved locally to `localStorage` so returning launches start immediately.
- `useSlap.ts` loads bundled MP3s in staggered batches, cuts off any playing
  clip immediately on the next slap (single-voice playback), and applies a
  550 ms cooldown between slaps.
- Tapping `SlapZone` manually triggers the same slap flow.

## Platform

- The Android app wraps the static Next.js export (`out/`) with Capacitor.
- Browser interaction is available as a development and manual-input fallback.
- Motion detection falls back cleanly to `"Sensor unavailable"` if no
  accelerometer events arrive; the manual button remains available.
