# Slappy

Slappy is a playful, local-only app that turns device slaps or a manual tap
into a sound effect, reactive neon impact feedback, and a locally saved counter
increment. Avoid hitting or damaging your device.

## Features

- Per-phone first-install calibration (stillness baseline + 3 light slaps) saved locally, with one-tap recalibration from the status pill.
- Slap-vs-shake filtering across covered and bare phones without requiring a gyroscope.
- Reactive intensity visuals & haptics (warm coral on light slaps, neon purple on medium slaps, neon red flash + screen-shake on hard slaps).
- Single-voice non-repeating bundled sound effects and a manual **SLAP** fallback.
- Android packaging with Capacitor and a static Next.js export.

## Development

```bash
pnpm install
pnpm dev
```

Build the static web export with `pnpm build`, or build and sync directly into
the Android project with `pnpm cap:sync`. The Android project lives in
`android/`.
