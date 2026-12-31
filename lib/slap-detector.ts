export type CalibrationPhase =
  | 'detecting'
  | 'unavailable'
  | 'settling'
  | 'baseline'
  | 'capture_slaps'
  | 'ready'

export type CalibrationQuality = 'great' | 'good' | 'noisy'

export type SlapIntensity = 'light' | 'medium' | 'hard'

/**
 * Classify slap strength relative to the phone's calibrated profile so
 * medium (Neon Purple) and hard (Neon Red) feel crisp on BOTH jelly-covered
 * phones (damped peaks ~0.4-1.1g) and bare phones (higher peaks ~0.8-2.5g).
 */
export function classifySlapIntensity(
  peakG: number,
  profile?: CalibrationProfile | null
): SlapIntensity {
  const ref = profile?.typicalSlapG ?? 0.5
  const mediumCutoff = clamp(ref * 0.85, 0.34, 0.60)
  const hardCutoff = clamp(ref * 1.60, 0.68, 1.35)

  if (peakG >= hardCutoff) return 'hard'
  if (peakG >= mediumCutoff) return 'medium'
  return 'light'
}

export interface CalibrationProfile {
  version: 8
  gravityScale: number
  includesGravity: boolean
  restNoiseG: number
  restShockNoiseG: number
  typicalSlapG: number
  typicalShockG: number
  triggerThresholdG: number
  triggerShockG: number
  sampleRateHz: number
  quality: CalibrationQuality
  source: 'guided' | 'default'
  calibratedAt: number
}

export interface AccelSample {
  x: number
  y: number
  z: number
  includesGravity: boolean
  timestampMs: number
}

export interface DetectorEvent {
  type: 'phase_change' | 'baseline_progress' | 'calibration_slap' | 'calibrated' | 'slap'
  phase?: CalibrationPhase
  progress?: number
  isMoving?: boolean
  slapIndex?: number
  slapTarget?: number
  peakG?: number
  profile?: CalibrationProfile
  liveLevel?: number
}

export interface DetectorSnapshot {
  phase: CalibrationPhase
  baselineProgress: number
  isMovingDuringBaseline: boolean
  capturedSlaps: number
  targetSlaps: number
  liveLevel: number
  profile: CalibrationProfile | null
}

export const CALIBRATION_STORAGE_KEY = 'slapdroid_calibration_v8'
export const CALIBRATION_SLAP_TARGET = 3
export const BASELINE_DURATION_MS = 1200
export const BASELINE_MAX_WAIT_MS = 5500
export const BASELINE_MIN_SAMPLES = 10
export const SETTLING_DURATION_MS = 350

/**
 * Post-peak verification window (~85ms after the peak sample) — fast enough to
 * feel instant while confirming the impact is not a multi-cycle shake wave.
 */
export const POST_PEAK_VERIFY_MS = 85
export const CANDIDATE_MAX_MS = 165
export const CALIBRATION_REFRACTORY_MS = 450
export const CALIBRATION_POST_CAPTURE_GUARD_MS = 260
export const SLAP_COOLDOWN_MS = 550

const GRAVITY_TAU_SEC = 0.16
const SHAKE_BAND_TAU_SEC = 0.032 // ~5.0 Hz split between wrist shakes (2-5.5 Hz) and slap shocks (>8 Hz)
const DEFAULT_GRAVITY_SCALE = 9.81
const MIN_DT_SEC = 0.002
const MAX_DT_SEC = 0.2
const DEFAULT_DT_SEC = 1 / 60
const STILLNESS_P90_MAX_SHOCK_G = 0.18
const HISTORY_WINDOW_MS = 460
const SHAKE_LOCKOUT_RELEASE_MS = 220
const DEDUP_EPSILON = 1e-4
const DEDUP_MAX_HOLD_MS = 80

export function magnitude3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid]
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1)
  return sorted[idx]
}

/**
 * Robust standard deviation estimate via Median Absolute Deviation (MAD).
 */
export function robustSpread(values: number[]): number {
  if (values.length < 2) return 0
  const med = median(values)
  const deviations = values.map((v) => Math.abs(v - med))
  return 1.4826 * median(deviations)
}

/**
 * Infer a safe 1g normalization scale from observed resting acceleration magnitudes.
 * Supports standard m/s² (~9.81) as well as OEMs/APIs that report in g (~1.0).
 */
export function inferGravityScale(
  rawMagnitudes: number[],
  includesGravity: boolean
): number {
  if (!includesGravity || rawMagnitudes.length === 0) {
    return DEFAULT_GRAVITY_SCALE
  }

  const medMag = median(rawMagnitudes)

  if (medMag >= 7.0 && medMag <= 13.0) {
    return medMag
  }

  if (medMag >= 0.65 && medMag <= 1.4) {
    return medMag
  }

  return DEFAULT_GRAVITY_SCALE
}

/**
 * Compute personalized thresholds pushed right down to each phone's safe hardware
 * noise floor so even a feather-light finger touch registers through thick jelly covers,
 * while hard slaps also register and shaking stays rejected.
 * Bounded to real MEMS noise limits so moving the phone during Step 1 can never
 * poison sensitivity.
 */
export function computePersonalizedThreshold(
  restNoiseG: number,
  restShockNoiseG: number,
  capturedPeaksG: number[],
  capturedShocksG: number[]
): {
  typicalSlapG: number
  typicalShockG: number
  triggerThresholdG: number
  triggerShockG: number
  quality: CalibrationQuality
} {
  const typicalSlapG = median(capturedPeaksG)
  const typicalShockG =
    capturedShocksG.length > 0 ? median(capturedShocksG) : typicalSlapG * 0.85

  // Real MEMS sensor shock noise is <= 0.035g; capping prevents handheld movement
  // during Step 1 from ever poisoning sensitivity.
  const boundedShockNoise = clamp(restShockNoiseG, 0.008, 0.030)

  // Absolute lightest safe hair-trigger floor right above hardware stillness noise
  const minShockFloor = clamp(boundedShockNoise * 1.9 + 0.022, 0.045, 0.062)
  const minLinearFloor = clamp(boundedShockNoise * 1.7 + 0.018, 0.040, 0.056)

  const triggerShockG = clamp(
    typicalShockG * 0.16,
    minShockFloor,
    Math.max(minShockFloor, Math.min(0.064, typicalShockG * 0.50))
  )

  const triggerThresholdG = clamp(
    typicalSlapG * 0.15,
    minLinearFloor,
    Math.max(minLinearFloor, Math.min(0.058, typicalSlapG * 0.48))
  )

  const signalToNoise = typicalShockG / Math.max(boundedShockNoise, 0.012)
  const quality: CalibrationQuality =
    signalToNoise >= 5 ? 'great' : signalToNoise >= 3 ? 'good' : 'noisy'

  return {
    typicalSlapG,
    typicalShockG,
    triggerThresholdG,
    triggerShockG,
    quality,
  }
}

export function createDefaultProfile(
  gravityScale = DEFAULT_GRAVITY_SCALE,
  includesGravity = true,
  restNoiseG = 0.025,
  restShockNoiseG = 0.018,
  sampleRateHz = 60
): CalibrationProfile {
  const boundedShockNoise = clamp(restShockNoiseG, 0.008, 0.030)
  const triggerShockG = clamp(boundedShockNoise * 2.0 + 0.024, 0.050, 0.065)
  const triggerThresholdG = clamp(triggerShockG * 0.88, 0.044, 0.058)

  return {
    version: 8,
    gravityScale,
    includesGravity,
    restNoiseG,
    restShockNoiseG: boundedShockNoise,
    typicalSlapG: triggerThresholdG / 0.15,
    typicalShockG: triggerShockG / 0.16,
    triggerThresholdG,
    triggerShockG,
    sampleRateHz,
    quality: 'good',
    source: 'default',
    calibratedAt: Date.now(),
  }
}

export function isValidCalibrationProfile(
  value: unknown
): value is CalibrationProfile {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>

  return (
    p.version === 8 &&
    typeof p.gravityScale === 'number' &&
    Number.isFinite(p.gravityScale) &&
    p.gravityScale > 0.5 &&
    p.gravityScale < 20 &&
    typeof p.includesGravity === 'boolean' &&
    typeof p.restNoiseG === 'number' &&
    Number.isFinite(p.restNoiseG) &&
    p.restNoiseG >= 0 &&
    p.restNoiseG < 5 &&
    typeof p.restShockNoiseG === 'number' &&
    Number.isFinite(p.restShockNoiseG) &&
    p.restShockNoiseG >= 0 &&
    p.restShockNoiseG < 5 &&
    typeof p.typicalSlapG === 'number' &&
    Number.isFinite(p.typicalSlapG) &&
    p.typicalSlapG > 0.04 &&
    typeof p.typicalShockG === 'number' &&
    Number.isFinite(p.typicalShockG) &&
    p.typicalShockG > 0.04 &&
    typeof p.triggerThresholdG === 'number' &&
    Number.isFinite(p.triggerThresholdG) &&
    p.triggerThresholdG >= 0.035 &&
    p.triggerThresholdG <= 3.0 &&
    typeof p.triggerShockG === 'number' &&
    Number.isFinite(p.triggerShockG) &&
    p.triggerShockG >= 0.038 &&
    p.triggerShockG <= 2.5 &&
    typeof p.sampleRateHz === 'number' &&
    Number.isFinite(p.sampleRateHz) &&
    p.sampleRateHz > 0
  )
}

export function loadSavedCalibration(): CalibrationProfile | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(CALIBRATION_STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isValidCalibrationProfile(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function saveCalibrationProfile(profile: CalibrationProfile): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      CALIBRATION_STORAGE_KEY,
      JSON.stringify(profile)
    )
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

interface BaselineEntry {
  timestampMs: number
  rawMag: number
  linearRaw: number
  shockRaw: number
  dtSec: number
}

interface HistorySample {
  timestampMs: number
  linX: number
  linY: number
  linZ: number
  linearG: number
  lowG: number
  shockG: number
}

interface CandidateImpact {
  startMs: number
  peakTimeMs: number
  peakLinearG: number
  peakShockG: number
  peakUnitX: number
  peakUnitY: number
  peakUnitZ: number
  preMeanShockG: number
  samples: HistorySample[]
}

/**
 * Pure 3-axis accelerometer Slap-vs-Shake detector & light-slap calibrator.
 * Deduplicates repeated browser sensor readings, works across 20-200+ Hz
 * covered and bare phones without requiring a gyroscope.
 */
export class SlapDetector {
  private phase: CalibrationPhase = 'detecting'
  private profile: CalibrationProfile | null = null
  private previousProfile: CalibrationProfile | null = null

  // Raw deduplication state (handles 60Hz browsers polling 25-30Hz hardware chips)
  private lastRaw: { x: number; y: number; z: number; timestampMs: number } | null =
    null

  // Filter states
  private gravity: { x: number; y: number; z: number } | null = null
  private lowBand: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }
  private lastTimestampMs: number | null = null
  private includesGravity = true

  // Settling state
  private settlingStartMs: number | null = null

  // Phase 1: Baseline state
  private baselineStartMs: number | null = null
  private baselineEntries: BaselineEntry[] = []
  private isMovingDuringBaseline = false
  private baselineProgress = 0

  // Working measurements carried from Phase 1 into Phase 2
  private workingGravityScale = DEFAULT_GRAVITY_SCALE
  private workingRestNoiseG = 0.04
  private workingRestShockNoiseG = 0.025
  private workingSampleRateHz = 60

  // Phase 2: Guided light-slap capture state
  private capturedPeaksG: number[] = []
  private capturedShocksG: number[] = []
  private calibrationRefractoryUntilMs = 0

  // Shared Slap-vs-Shake state
  private history: HistorySample[] = []
  private candidate: CandidateImpact | null = null
  private shakeLockoutActive = false
  private calmSinceMs: number | null = null
  private cooldownUntilMs = 0
  private liveLevel = 0

  constructor(initialProfile: CalibrationProfile | null = null) {
    this.profile = initialProfile
  }

  public getSnapshot(): DetectorSnapshot {
    return {
      phase: this.phase,
      baselineProgress: this.baselineProgress,
      isMovingDuringBaseline: this.isMovingDuringBaseline,
      capturedSlaps: this.capturedPeaksG.length,
      targetSlaps: CALIBRATION_SLAP_TARGET,
      liveLevel: this.liveLevel,
      profile: this.profile,
    }
  }

  public getPhase(): CalibrationPhase {
    return this.phase
  }

  public getProfile(): CalibrationProfile | null {
    return this.profile
  }

  public markUnavailable(): DetectorEvent | null {
    if (this.phase === 'unavailable') return null
    this.phase = 'unavailable'
    return { type: 'phase_change', phase: 'unavailable' }
  }

  public resetFilterForResume(): DetectorEvent | null {
    this.lastRaw = null
    this.gravity = null
    this.lowBand = { x: 0, y: 0, z: 0 }
    this.lastTimestampMs = null
    this.history = []
    this.candidate = null
    this.shakeLockoutActive = false
    this.calmSinceMs = null
    this.liveLevel = 0

    if (this.phase === 'ready' && this.profile) {
      this.phase = 'settling'
      this.settlingStartMs = null
      return { type: 'phase_change', phase: 'settling' }
    }

    if (this.phase === 'baseline') {
      this.baselineStartMs = null
      this.baselineEntries = []
      this.baselineProgress = 0
      this.isMovingDuringBaseline = false
    }

    return null
  }

  public startCalibration(): DetectorEvent {
    if (this.profile) {
      this.previousProfile = this.profile
    }
    this.lastRaw = null
    this.gravity = null
    this.lowBand = { x: 0, y: 0, z: 0 }
    this.lastTimestampMs = null
    this.history = []
    this.candidate = null
    this.shakeLockoutActive = false
    this.calmSinceMs = null
    this.baselineStartMs = null
    this.baselineEntries = []
    this.baselineProgress = 0
    this.isMovingDuringBaseline = false
    this.capturedPeaksG = []
    this.capturedShocksG = []
    this.calibrationRefractoryUntilMs = 0
    this.liveLevel = 0
    this.phase = 'baseline'

    return { type: 'phase_change', phase: 'baseline' }
  }

  public cancelCalibration(): DetectorEvent | null {
    if (!this.previousProfile) return null
    this.profile = this.previousProfile
    this.previousProfile = null
    this.phase = 'settling'
    this.settlingStartMs = null
    this.lastRaw = null
    this.gravity = null
    this.lowBand = { x: 0, y: 0, z: 0 }
    this.history = []
    this.candidate = null
    return { type: 'phase_change', phase: 'settling' }
  }

  public skipCalibration(): DetectorEvent {
    const profile = createDefaultProfile(
      this.workingGravityScale,
      this.includesGravity,
      this.workingRestNoiseG,
      this.workingRestShockNoiseG,
      this.workingSampleRateHz
    )
    this.profile = profile
    this.previousProfile = null
    this.phase = 'ready'
    this.candidate = null
    this.cooldownUntilMs = 0
    return {
      type: 'calibrated',
      phase: 'ready',
      profile,
    }
  }

  /**
   * Detect true sustained multi-cycle shaking (3+ strong alternating swings in 420ms).
   * Single slaps (light or hard, even with hand-catch rebound or rapid 5-slap bursts)
   * never trip shake lockout.
   */
  private updateShakeLockout(timestampMs: number, restShockNoiseG: number): void {
    const recentCutoff = timestampMs - 420
    let lowSumSq = 0
    let count = 0
    let sustainedHighMs = 0
    let maxRecentG = 0
    let lastTs: number | null = null

    const activeFloor = Math.max(0.32, restShockNoiseG * 5.0 + 0.18)

    for (let i = 0; i < this.history.length; i++) {
      const h = this.history[i]
      if (h.timestampMs < recentCutoff) continue

      lowSumSq += h.lowG * h.lowG
      count++
      if (h.linearG > maxRecentG) maxRecentG = h.linearG

      if (lastTs != null && h.linearG > activeFloor) {
        sustainedHighMs += h.timestampMs - lastTs
      }
      lastTs = h.timestampMs
    }

    const reversalFloor = Math.max(0.55, activeFloor * 1.6, maxRecentG * 0.45)
    let reversals = 0
    let lastStrongDir: { x: number; y: number; z: number } | null = null

    for (let i = 0; i < this.history.length; i++) {
      const h = this.history[i]
      if (h.timestampMs < recentCutoff) continue
      if (h.linearG < reversalFloor) continue

      const inv = 1 / h.linearG
      const ux = h.linX * inv
      const uy = h.linY * inv
      const uz = h.linZ * inv
      if (!lastStrongDir) {
        lastStrongDir = { x: ux, y: uy, z: uz }
      } else {
        const dot =
          ux * lastStrongDir.x + uy * lastStrongDir.y + uz * lastStrongDir.z
        if (dot < -0.45) {
          reversals++
          lastStrongDir = { x: ux, y: uy, z: uz }
        }
      }
    }

    const rollingLowRMS = count > 0 ? Math.sqrt(lowSumSq / count) : 0
    const latest = this.history[this.history.length - 1]
    const calmGate = Math.max(0.28, restShockNoiseG * 4.5 + 0.15)
    const currentlyActive =
      latest != null && (latest.linearG >= calmGate || latest.lowG >= calmGate)

    const isShakingNow =
      currentlyActive &&
      ((reversals >= 3 && sustainedHighMs > 200) ||
        (reversals >= 2 && rollingLowRMS > 0.55 && sustainedHighMs > 260))

    if (isShakingNow) {
      this.shakeLockoutActive = true
      this.calmSinceMs = null
      this.candidate = null
      return
    }

    if (this.shakeLockoutActive) {
      if (!currentlyActive) {
        if (this.calmSinceMs == null) {
          this.calmSinceMs = timestampMs
        } else if (timestampMs - this.calmSinceMs >= SHAKE_LOCKOUT_RELEASE_MS) {
          this.shakeLockoutActive = false
          this.calmSinceMs = null
        }
      } else {
        this.calmSinceMs = null
      }
    }
  }

  /**
   * Compute average high-frequency shock in [-160ms, -30ms] before onset.
   * Uses shockG (not linearG) so normal hand swaying between slaps never
   * disqualifies the next slap in a 5-slap streak.
   */
  private computePreShockMean(onsetMs: number): number {
    const start = onsetMs - 160
    const end = onsetMs - 30
    let sum = 0
    let count = 0

    for (let i = 0; i < this.history.length; i++) {
      const h = this.history[i]
      if (h.timestampMs >= start && h.timestampMs <= end) {
        sum += h.shockG
        count++
      }
    }

    return count > 0 ? sum / count : 0
  }

  /**
   * Classify a completed candidate window as a real SLAP (light, medium, or hard)
   * vs a SHAKE / slow wave. Designed for 100% slap recall while rejecting shakes.
   */
  private evaluateCandidate(
    cand: CandidateImpact,
    restShockNoiseG: number
  ): { isSlap: boolean; isConfirmedShake: boolean } {
    const {
      peakLinearG,
      peakShockG,
      peakTimeMs,
      peakUnitX,
      peakUnitY,
      peakUnitZ,
      preMeanShockG,
      samples,
    } = cand

    // 1. Shock Crest Factor: a real tap/slap spikes cleanly above recent shock baseline
    const shockCrest =
      peakShockG / Math.max(preMeanShockG, restShockNoiseG, 0.015)
    if (shockCrest < 2.4) {
      return { isSlap: false, isConfirmedShake: false }
    }

    // 2. Crispness ratio: real slaps (even light jelly-covered ones) produce strong shock
    //    relative to linearG (typically 0.70 - 2.0 on real phones), whereas slow waves /
    //    walking / 2.5Hz shakes have low shock-to-linear ratio.
    const shockRatio = peakShockG / Math.max(peakLinearG, 0.001)
    if (shockRatio < 0.56) {
      return { isSlap: false, isConfirmedShake: peakLinearG >= 0.75 }
    }

    // 3. Measure primary lobe width & true oscillation around peak
    let primaryAboveHalfMs = 0
    let sawPreOpposite = false
    let sawStrongOpposite = false
    let secondForwardPeakG = 0
    let postPeakPeakLinearG = 0
    let postPeakTailSum = 0
    let postPeakTailCount = 0

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]
      const proj =
        s.linX * peakUnitX + s.linY * peakUnitY + s.linZ * peakUnitZ

      if (i > 0 && proj >= peakLinearG * 0.5 && !sawStrongOpposite) {
        primaryAboveHalfMs += s.timestampMs - samples[i - 1].timestampMs
      }

      if (s.timestampMs < peakTimeMs && proj <= -peakLinearG * 0.60) {
        sawPreOpposite = true
      }

      if (s.timestampMs > peakTimeMs) {
        if (s.linearG > postPeakPeakLinearG) {
          postPeakPeakLinearG = s.linearG
        }
        if (proj < 0 && -proj >= peakLinearG * 0.55) {
          sawStrongOpposite = true
        } else if (sawStrongOpposite && proj > secondForwardPeakG) {
          secondForwardPeakG = proj
        }

        if (s.timestampMs >= peakTimeMs + 55) {
          postPeakTailSum += s.linearG
          postPeakTailCount++
        }
      }
    }

    const tailMeanG =
      postPeakTailCount > 0 ? postPeakTailSum / postPeakTailCount : 0
    const endSample = samples[samples.length - 1]
    const endG = endSample ? endSample.linearG : 0

    // A) True back-and-forth oscillation inside window (+ -> - -> +): fast shake!
    if (sawStrongOpposite && secondForwardPeakG >= peakLinearG * 0.50) {
      return { isSlap: false, isConfirmedShake: true }
    }

    // A2) Large shake that already completed a full opposite swing BEFORE a late peak (- -> +)
    if (sawPreOpposite && peakLinearG >= 1.2 && peakTimeMs - cand.startMs >= 75) {
      return { isSlap: false, isConfirmedShake: true }
    }

    // B) Wide smooth sinusoidal shake lobe (slow 2-3.5Hz shake: wide AND low shockRatio)
    if (primaryAboveHalfMs > 72 && shockRatio < 0.90) {
      return { isSlap: false, isConfirmedShake: peakLinearG >= 0.7 }
    }

    // C) Large sustained shake wave (>= 0.9g) that is STILL huge and non-decaying at
    //    the end of the post-peak window (real hard slaps settle cleanly by +85ms).
    if (
      peakLinearG >= 0.9 &&
      (endG > peakLinearG * 0.60 ||
        (postPeakTailCount >= 1 && tailMeanG > peakLinearG * 0.56) ||
        (sawStrongOpposite &&
          postPeakPeakLinearG >= peakLinearG * 0.85 &&
          tailMeanG > peakLinearG * 0.42))
    ) {
      return { isSlap: false, isConfirmedShake: true }
    }

    return { isSlap: true, isConfirmedShake: false }
  }

  public processSample(sample: AccelSample): DetectorEvent[] {
    const events: DetectorEvent[] = []
    const { x, y, z, includesGravity, timestampMs } = sample
    this.includesGravity = includesGravity

    // Transition out of 'detecting' / 'unavailable' immediately on first valid reading
    if (this.phase === 'detecting' || this.phase === 'unavailable') {
      if (this.profile) {
        this.phase = 'settling'
        this.settlingStartMs = timestampMs
      } else {
        this.phase = 'baseline'
        this.baselineStartMs = timestampMs
        this.baselineEntries = []
        this.baselineProgress = 0
        this.isMovingDuringBaseline = false
      }
      events.push({ type: 'phase_change', phase: this.phase })
    }

    // Deduplicate identical consecutive hardware readings (e.g. 60Hz Chrome polling a 25Hz sensor)
    if (
      this.lastRaw &&
      timestampMs - this.lastRaw.timestampMs < DEDUP_MAX_HOLD_MS &&
      Math.abs(x - this.lastRaw.x) < DEDUP_EPSILON &&
      Math.abs(y - this.lastRaw.y) < DEDUP_EPSILON &&
      Math.abs(z - this.lastRaw.z) < DEDUP_EPSILON
    ) {
      // Even when raw reading hasn't changed, allow settling/candidate timeouts to advance
      if (
        this.phase === 'settling' &&
        this.settlingStartMs != null &&
        timestampMs - this.settlingStartMs >= SETTLING_DURATION_MS
      ) {
        this.phase = 'ready'
        this.candidate = null
        this.shakeLockoutActive = false
        events.push({ type: 'phase_change', phase: 'ready' })
      }
      return events
    }

    this.lastRaw = { x, y, z, timestampMs }

    const rawDtSec =
      this.lastTimestampMs != null
        ? (timestampMs - this.lastTimestampMs) / 1000
        : DEFAULT_DT_SEC
    const dtSec =
      rawDtSec > 0
        ? clamp(rawDtSec, MIN_DT_SEC, MAX_DT_SEC)
        : DEFAULT_DT_SEC
    this.lastTimestampMs = timestampMs

    const rawMag = magnitude3(x, y, z)

    let linRawX = x
    let linRawY = y
    let linRawZ = z

    if (includesGravity) {
      if (!this.gravity) {
        this.gravity = { x, y, z }
      } else {
        const preLinRaw = magnitude3(
          x - this.gravity.x,
          y - this.gravity.y,
          z - this.gravity.z
        )
        const refScale = this.profile?.gravityScale ?? this.workingGravityScale
        const baseAlpha = 1 - Math.exp(-dtSec / GRAVITY_TAU_SEC)
        const alpha =
          preLinRaw > refScale * 1.25 ? baseAlpha * 0.25 : baseAlpha
        this.gravity.x += alpha * (x - this.gravity.x)
        this.gravity.y += alpha * (y - this.gravity.y)
        this.gravity.z += alpha * (z - this.gravity.z)
      }
      linRawX = x - this.gravity.x
      linRawY = y - this.gravity.y
      linRawZ = z - this.gravity.z
    }

    const activeScale = this.profile?.gravityScale ?? this.workingGravityScale
    const linX = linRawX / activeScale
    const linY = linRawY / activeScale
    const linZ = linRawZ / activeScale
    const linearG = magnitude3(linX, linY, linZ)

    // Measure high-frequency shock against PRIOR low-band baseline (rate-invariant 20-400 Hz)
    const shockG = magnitude3(
      linX - this.lowBand.x,
      linY - this.lowBand.y,
      linZ - this.lowBand.z
    )

    const shakeAlpha = 1 - Math.exp(-dtSec / SHAKE_BAND_TAU_SEC)
    this.lowBand.x += shakeAlpha * (linX - this.lowBand.x)
    this.lowBand.y += shakeAlpha * (linY - this.lowBand.y)
    this.lowBand.z += shakeAlpha * (linZ - this.lowBand.z)

    const lowG = magnitude3(this.lowBand.x, this.lowBand.y, this.lowBand.z)

    const histEntry: HistorySample = {
      timestampMs,
      linX,
      linY,
      linZ,
      linearG,
      lowG,
      shockG,
    }
    this.history.push(histEntry)
    const histCutoff = timestampMs - HISTORY_WINDOW_MS
    while (
      this.history.length > 2 &&
      this.history[0].timestampMs < histCutoff
    ) {
      this.history.shift()
    }

    const meterRef =
      this.profile?.triggerShockG ??
      Math.max(0.35, this.workingRestShockNoiseG * 5 + 0.18)
    this.liveLevel = clamp(shockG / (meterRef * 2.2), 0, 1)

    // --- Phase: Settling ---
    if (this.phase === 'settling') {
      if (this.settlingStartMs == null) {
        this.settlingStartMs = timestampMs
      }
      if (timestampMs - this.settlingStartMs >= SETTLING_DURATION_MS) {
        this.phase = 'ready'
        this.candidate = null
        this.shakeLockoutActive = false
        events.push({ type: 'phase_change', phase: 'ready' })
      }
      return events
    }

    // --- Phase 1: Baseline (1.2s stillness window) ---
    if (this.phase === 'baseline') {
      if (this.baselineStartMs == null) {
        this.baselineStartMs = timestampMs
      }

      this.baselineEntries.push({
        timestampMs,
        rawMag,
        linearRaw: magnitude3(linRawX, linRawY, linRawZ),
        shockRaw: shockG * activeScale,
        dtSec,
      })

      const baselineCutoff = timestampMs - BASELINE_DURATION_MS
      while (
        this.baselineEntries.length > 2 &&
        this.baselineEntries[1].timestampMs <= baselineCutoff
      ) {
        this.baselineEntries.shift()
      }

      const elapsedTotal = timestampMs - this.baselineStartMs
      const windowSpan =
        this.baselineEntries.length > 1
          ? timestampMs - this.baselineEntries[0].timestampMs
          : 0

      const rawMags = this.baselineEntries.map((e) => e.rawMag)
      const estScale = inferGravityScale(rawMags, includesGravity)
      const linearGs = this.baselineEntries.map((e) => e.linearRaw / estScale)
      const shockGs = this.baselineEntries.map((e) => e.shockRaw / estScale)

      // Stillness checks shock band (allows gentle natural handheld tremor while rejecting active shaking)
      const p90ShockG = percentile(shockGs, 0.9)
      const isSteady = p90ShockG <= STILLNESS_P90_MAX_SHOCK_G

      this.isMovingDuringBaseline = !isSteady
      const rawProgress = clamp(windowSpan / BASELINE_DURATION_MS, 0, 1)
      this.baselineProgress = isSteady ? rawProgress : Math.min(rawProgress, 0.65)

      events.push({
        type: 'baseline_progress',
        progress: this.baselineProgress,
        isMoving: this.isMovingDuringBaseline,
      })

      const hasFullWindow =
        windowSpan >= BASELINE_DURATION_MS &&
        this.baselineEntries.length >= BASELINE_MIN_SAMPLES
      const timedOutWaitingForStillness =
        elapsedTotal >= BASELINE_MAX_WAIT_MS &&
        this.baselineEntries.length >= BASELINE_MIN_SAMPLES

      if ((hasFullWindow && isSteady) || timedOutWaitingForStillness) {
        this.workingGravityScale = estScale
        this.workingRestNoiseG = clamp(
          median(linearGs) + 2.5 * robustSpread(linearGs),
          0.01,
          0.35
        )
        // Measure from the quietest portion of baseline and bound to real MEMS noise limits
        // so normal hand movement during Step 1 can never poison sensitivity.
        this.workingRestShockNoiseG = clamp(
          percentile(shockGs, 0.35) + 1.5 * robustSpread(shockGs),
          0.008,
          0.030
        )

        const dts = this.baselineEntries.slice(1).map((e) => e.dtSec)
        const medDt = dts.length > 0 ? median(dts) : DEFAULT_DT_SEC
        this.workingSampleRateHz = Math.round(clamp(1 / medDt, 5, 500))

        this.capturedPeaksG = []
        this.capturedShocksG = []
        this.candidate = null
        this.shakeLockoutActive = false
        this.calmSinceMs = null
        this.calibrationRefractoryUntilMs = timestampMs + 220
        this.baselineProgress = 1
        this.isMovingDuringBaseline = false
        this.phase = 'capture_slaps'

        events.push({ type: 'phase_change', phase: 'capture_slaps' })
      }

      return events
    }

    const activeRestShockG =
      this.profile?.restShockNoiseG ?? this.workingRestShockNoiseG

    // Update rolling multi-cycle shake lockout
    this.updateShakeLockout(timestampMs, activeRestShockG)

    if (this.shakeLockoutActive) {
      return events
    }

    const isCalibrationCapture = this.phase === 'capture_slaps'
    const isReady = this.phase === 'ready' && this.profile != null
    if (!isCalibrationCapture && !isReady) {
      return events
    }

    const onsetShockGate = isCalibrationCapture
      ? clamp(this.workingRestShockNoiseG * 2.0 + 0.025, 0.052, 0.070)
      : this.profile!.triggerShockG
    const onsetLinearGate = isCalibrationCapture
      ? clamp(this.workingRestShockNoiseG * 1.8 + 0.020, 0.046, 0.062)
      : this.profile!.triggerThresholdG
    const blockedUntilMs = isCalibrationCapture
      ? this.calibrationRefractoryUntilMs
      : this.cooldownUntilMs

    // --- Ongoing candidate impact verification (tracks true peak dynamically!) ---
    if (this.candidate) {
      const cand = this.candidate
      cand.samples.push(histEntry)

      // Dynamically track the TRUE impact peak (so pre-slap bracing never cuts off the real slap!)
      if (shockG > cand.peakShockG) {
        cand.peakShockG = shockG
        cand.peakTimeMs = timestampMs
      }
      if (linearG > cand.peakLinearG) {
        cand.peakLinearG = linearG
        const inv = linearG > 0 ? 1 / linearG : 0
        cand.peakUnitX = linX * inv
        cand.peakUnitY = linY * inv
        cand.peakUnitZ = linZ * inv
      }

      const elapsed = timestampMs - cand.startMs
      const sincePeak = timestampMs - cand.peakTimeMs

      if (sincePeak >= POST_PEAK_VERIFY_MS || elapsed >= CANDIDATE_MAX_MS) {
        this.candidate = null
        const verdict = this.evaluateCandidate(cand, activeRestShockG)

        if (verdict.isConfirmedShake) {
          this.shakeLockoutActive = true
          this.calmSinceMs = null
          return events
        }

        if (!verdict.isSlap) {
          return events
        }

        if (isCalibrationCapture) {
          this.calibrationRefractoryUntilMs = Math.max(
            cand.peakTimeMs + CALIBRATION_REFRACTORY_MS,
            timestampMs + CALIBRATION_POST_CAPTURE_GUARD_MS
          )

          this.capturedPeaksG.push(cand.peakLinearG)
          this.capturedShocksG.push(cand.peakShockG)
          const count = this.capturedPeaksG.length

          events.push({
            type: 'calibration_slap',
            slapIndex: count,
            slapTarget: CALIBRATION_SLAP_TARGET,
            peakG: cand.peakLinearG,
            liveLevel: this.liveLevel,
          })

          if (count >= CALIBRATION_SLAP_TARGET) {
            const {
              typicalSlapG,
              typicalShockG,
              triggerThresholdG,
              triggerShockG,
              quality,
            } = computePersonalizedThreshold(
              this.workingRestNoiseG,
              this.workingRestShockNoiseG,
              this.capturedPeaksG,
              this.capturedShocksG
            )

            const profile: CalibrationProfile = {
              version: 8,
              gravityScale: this.workingGravityScale,
              includesGravity,
              restNoiseG: this.workingRestNoiseG,
              restShockNoiseG: this.workingRestShockNoiseG,
              typicalSlapG,
              typicalShockG,
              triggerThresholdG,
              triggerShockG,
              sampleRateHz: this.workingSampleRateHz,
              quality,
              source: 'guided',
              calibratedAt: Date.now(),
            }

            this.profile = profile
            this.previousProfile = null
            this.phase = 'ready'
            this.cooldownUntilMs = timestampMs + CALIBRATION_REFRACTORY_MS

            events.push({
              type: 'calibrated',
              phase: 'ready',
              profile,
            })
          }
        } else {
          this.cooldownUntilMs = Math.max(
            cand.peakTimeMs + SLAP_COOLDOWN_MS,
            timestampMs + 420
          )
          events.push({
            type: 'slap',
            peakG: cand.peakLinearG,
            liveLevel: this.liveLevel,
          })
        }
      }

      return events
    }

    // --- Watch for candidate slap impact onset ---
    if (
      timestampMs >= blockedUntilMs &&
      shockG >= onsetShockGate &&
      linearG >= onsetLinearGate
    ) {
      const preMeanShockG = this.computePreShockMean(timestampMs)
      const inv = linearG > 0 ? 1 / linearG : 0
      this.candidate = {
        startMs: timestampMs,
        peakTimeMs: timestampMs,
        peakLinearG: linearG,
        peakShockG: shockG,
        peakUnitX: linX * inv,
        peakUnitY: linY * inv,
        peakUnitZ: linZ * inv,
        preMeanShockG,
        samples: [histEntry],
      }
    }

    return events
  }
}
