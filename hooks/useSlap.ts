'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Motion } from '@capacitor/motion'
import { Howl } from 'howler'
import { createSoundPool } from '@/lib/sound-pool'
import { loadSoundManifest } from '@/lib/load-sounds'
import {
  CALIBRATION_SLAP_TARGET,
  SLAP_COOLDOWN_MS,
  SlapDetector,
  classifySlapIntensity,
  loadSavedCalibration,
  saveCalibrationProfile,
  type CalibrationPhase,
  type CalibrationProfile,
  type DetectorEvent,
  type SlapIntensity,
} from '@/lib/slap-detector'

const RESUME_STABILIZE_MS = 400
const SENSOR_TIMEOUT_MS = 3000
const LIVE_METER_THROTTLE_MS = 55
const JUST_CALIBRATED_MS = 950
const SOUND_LOAD_CONCURRENCY = 4
const INITIAL_READY_SOUNDS = 4

function hasAxisData(vector?: {
  x?: number | null
  y?: number | null
  z?: number | null
}) {
  return (
    vector != null &&
    (typeof vector.x === 'number' ||
      typeof vector.y === 'number' ||
      typeof vector.z === 'number')
  )
}

function getAcceleration(event: {
  acceleration?: { x?: number | null; y?: number | null; z?: number | null }
  accelerationIncludingGravity?: {
    x?: number | null
    y?: number | null
    z?: number | null
  }
}): { x: number; y: number; z: number; includesGravity: boolean } | null {
  if (hasAxisData(event.accelerationIncludingGravity)) {
    const v = event.accelerationIncludingGravity!
    return {
      x: v.x ?? 0,
      y: v.y ?? 0,
      z: v.z ?? 0,
      includesGravity: true,
    }
  }

  if (hasAxisData(event.acceleration)) {
    const v = event.acceleration!
    return {
      x: v.x ?? 0,
      y: v.y ?? 0,
      z: v.z ?? 0,
      includesGravity: false,
    }
  }

  return null
}

function triggerLightHaptic(pattern: number | number[] = 28) {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern)
    } catch {
      // Ignore unsupported haptic calls
    }
  }
}

type UseSlapOptions = {
  isEnabled?: boolean
  onSlap?: () => void
  onImpact?: (intensity: SlapIntensity) => void
}

export const useSlap = ({
  isEnabled = true,
  onSlap,
  onImpact,
}: UseSlapOptions = {}) => {
  const [phase, setPhase] = useState<CalibrationPhase>('detecting')
  const [soundsReady, setSoundsReady] = useState(false)
  const [soundLoadFailed, setSoundLoadFailed] = useState(false)
  const [baselineProgress, setBaselineProgress] = useState(0)
  const [isMovingDuringBaseline, setIsMovingDuringBaseline] = useState(false)
  const [capturedSlaps, setCapturedSlaps] = useState(0)
  const [liveLevel, setLiveLevel] = useState(0)
  const [justCalibrated, setJustCalibrated] = useState(false)
  const [canCancelCalibration, setCanCancelCalibration] = useState(false)
  const [calibrationProfile, setCalibrationProfile] =
    useState<CalibrationProfile | null>(null)

  const detectorRef = useRef<SlapDetector | null>(null)
  const manualCooldownRef = useRef(false)
  const listenerAddedRef = useRef(false)
  const isAppVisibleRef = useRef(true)
  const resumeStabilizationRef = useRef(false)
  const lastUiSyncMsRef = useRef(0)
  const justCalibratedTimerRef = useRef<number | null>(null)

  const onSlapRef = useRef(onSlap)
  const onImpactRef = useRef(onImpact)
  const isEnabledRef = useRef(isEnabled)

  useEffect(() => {
    onSlapRef.current = onSlap
  }, [onSlap])
  useEffect(() => {
    onImpactRef.current = onImpact
  }, [onImpact])
  useEffect(() => {
    isEnabledRef.current = isEnabled
  }, [isEnabled])

  const poolRef = useRef<ReturnType<typeof createSoundPool> | null>(null)
  const howlMapRef = useRef<Map<string, Howl>>(new Map())
  const activeHowlRef = useRef<Howl | null>(null)

  const playNextSound = useCallback(() => {
    if (!poolRef.current) return

    // Stop any currently playing voice immediately so rapid slaps never overlap
    if (activeHowlRef.current) {
      activeHowlRef.current.stop()
      activeHowlRef.current = null
    }

    const src = poolRef.current.getNext()
    const howl = howlMapRef.current.get(src)
    if (!howl) return

    activeHowlRef.current = howl
    howl.play()
  }, [])

  const triggerSlapFeedback = useCallback(
    (countScore: boolean, intensity: SlapIntensity = 'light') => {
      playNextSound()
      onImpactRef.current?.(intensity)
      const hapticPattern: number | number[] = !countScore
        ? 22
        : intensity === 'hard'
          ? [55, 30, 85]
          : intensity === 'medium'
            ? 38
            : 26
      triggerLightHaptic(hapticPattern)
      if (countScore) {
        onSlapRef.current?.()
      }
    },
    [playNextSound]
  )

  const syncFromEvents = useCallback(
    (events: DetectorEvent[], nowMs: number) => {
      const detector = detectorRef.current
      if (!detector) return

      for (const evt of events) {
        if (evt.type === 'phase_change' && evt.phase) {
          setPhase(evt.phase)
          if (evt.phase === 'baseline') {
            setBaselineProgress(0)
            setIsMovingDuringBaseline(false)
            setCapturedSlaps(0)
          } else if (evt.phase === 'capture_slaps') {
            setBaselineProgress(1)
            setIsMovingDuringBaseline(false)
            setCapturedSlaps(0)
          } else if (evt.phase === 'ready') {
            setLiveLevel(0)
            setCanCancelCalibration(false)
          }
        } else if (evt.type === 'calibration_slap') {
          setCapturedSlaps(evt.slapIndex ?? 0)
          // Feedback sound & haptic, but intentionally does NOT increment SLAPS score
          triggerSlapFeedback(false)
        } else if (evt.type === 'calibrated' && evt.profile) {
          saveCalibrationProfile(evt.profile)
          setCalibrationProfile(evt.profile)
          setPhase('ready')
          setLiveLevel(0)
          setCanCancelCalibration(false)

          if (evt.profile.source === 'guided') {
            setJustCalibrated(true)
            if (justCalibratedTimerRef.current != null) {
              window.clearTimeout(justCalibratedTimerRef.current)
            }
            justCalibratedTimerRef.current = window.setTimeout(() => {
              justCalibratedTimerRef.current = null
              setJustCalibrated(false)
            }, JUST_CALIBRATED_MS)
          }
        } else if (evt.type === 'slap') {
          if (isEnabledRef.current) {
            const intensity = classifySlapIntensity(
              evt.peakG ?? 0,
              detector.getProfile()
            )
            triggerSlapFeedback(true, intensity)
          }
        }
      }

      // Throttle continuous progress/level updates to keep UI buttery smooth
      const currentPhase = detector.getPhase()
      if (
        (currentPhase === 'baseline' || currentPhase === 'capture_slaps') &&
        nowMs - lastUiSyncMsRef.current >= LIVE_METER_THROTTLE_MS
      ) {
        lastUiSyncMsRef.current = nowMs
        const snap = detector.getSnapshot()
        if (currentPhase === 'baseline') {
          setBaselineProgress(snap.baselineProgress)
          setIsMovingDuringBaseline(snap.isMovingDuringBaseline)
        } else {
          setLiveLevel(snap.liveLevel)
        }
      }
    },
    [triggerSlapFeedback]
  )

  const registerManualSlap = useCallback(() => {
    if (!isEnabledRef.current) return
    if (manualCooldownRef.current) return

    manualCooldownRef.current = true
    triggerSlapFeedback(true)

    window.setTimeout(() => {
      manualCooldownRef.current = false
    }, SLAP_COOLDOWN_MS)
  }, [triggerSlapFeedback])

  const startRecalibration = useCallback(() => {
    const detector = detectorRef.current
    if (!detector) return
    const currentPhase = detector.getPhase()
    if (currentPhase === 'unavailable' || currentPhase === 'detecting') return

    setJustCalibrated(false)
    setCanCancelCalibration(detector.getProfile() != null)
    const evt = detector.startCalibration()
    syncFromEvents([evt], performance.now())
  }, [syncFromEvents])

  const skipCalibration = useCallback(() => {
    const detector = detectorRef.current
    if (!detector) return

    const evt = detector.skipCalibration()
    syncFromEvents([evt], performance.now())
  }, [syncFromEvents])

  const cancelCalibration = useCallback(() => {
    const detector = detectorRef.current
    if (!detector) return

    const evt = detector.cancelCalibration()
    if (evt) {
      setCanCancelCalibration(false)
      syncFromEvents([evt], performance.now())
    }
  }, [syncFromEvents])

  // Staggered sound preloading (avoids 29-way simultaneous MP3 decode stutter on mobile)
  useEffect(() => {
    let cancelled = false
    const howls = howlMapRef.current

    loadSoundManifest()
      .then((rawPaths) => {
        if (cancelled) return

        if (rawPaths.length === 0) {
          console.warn('No .mp3 files in public/sounds/')
          setSoundLoadFailed(true)
          return
        }

        // Shuffle load order so early sounds vary across launches
        const queue = [...rawPaths]
        for (let i = queue.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          ;[queue[i], queue[j]] = [queue[j], queue[i]]
        }

        const totalCount = queue.length
        const initialTarget = Math.min(INITIAL_READY_SOUNDS, totalCount)
        let loadedCount = 0
        let completedCount = 0
        let markedReady = false
        let nextIndex = 0

        const pumpQueue = () => {
          if (cancelled) return
          if (nextIndex >= queue.length) return

          const src = queue[nextIndex++]
          let settled = false

          const onSettled = (didLoad: boolean) => {
            if (cancelled || settled) return
            settled = true
            completedCount++

            if (didLoad) {
              loadedCount++
              if (!poolRef.current) {
                poolRef.current = createSoundPool([src])
              } else {
                poolRef.current.add(src)
              }

              if (!markedReady && loadedCount >= initialTarget) {
                markedReady = true
                setSoundsReady(true)
              }
            }

            if (completedCount === totalCount) {
              if (loadedCount === 0) {
                console.error('All bundled sounds failed to load')
                setSoundLoadFailed(true)
              } else if (!markedReady) {
                markedReady = true
                setSoundsReady(true)
              }
            }

            pumpQueue()
          }

          const howl = new Howl({
            src: [src],
            preload: true,
            html5: false,
            onload: () => onSettled(true),
            onloaderror: (_id, error) => {
              console.error('Sound load failed:', src, error)
              onSettled(false)
            },
            onplayerror: (_id, error) => {
              console.warn('WebAudio play failed, retrying:', src, error)
              howl.once('unlock', () => {
                if (activeHowlRef.current === howl) {
                  howl.play()
                }
              })
            },
          })

          howls.set(src, howl)
        }

        const workers = Math.min(SOUND_LOAD_CONCURRENCY, totalCount)
        for (let i = 0; i < workers; i++) {
          pumpQueue()
        }
      })
      .catch((error) => {
        console.error('Sound manifest load failed:', error)
        if (!cancelled) setSoundLoadFailed(true)
      })

    return () => {
      cancelled = true
      activeHowlRef.current = null
      howls.forEach((h) => {
        h.stop()
        h.unload()
      })
      howls.clear()
      poolRef.current = null
    }
  }, [])

  // Accelerometer listener + calibration lifecycle
  useEffect(() => {
    if (listenerAddedRef.current) return
    listenerAddedRef.current = true

    const savedProfile = loadSavedCalibration()
    const detector = new SlapDetector(savedProfile)
    detectorRef.current = detector

    let active = true
    let listener: { remove: () => Promise<void> } | null = null
    let hasReceivedSample = false
    let sensorTimeoutId: number | null = null
    let resumeTimeoutId: number | null = null

    isAppVisibleRef.current = !document.hidden

    if (savedProfile) {
      window.setTimeout(() => {
        if (active) setCalibrationProfile(savedProfile)
      }, 0)
    }

    const clearSensorTimeout = () => {
      if (sensorTimeoutId != null) {
        window.clearTimeout(sensorTimeoutId)
        sensorTimeoutId = null
      }
    }

    const clearResumeTimeout = () => {
      if (resumeTimeoutId != null) {
        window.clearTimeout(resumeTimeoutId)
        resumeTimeoutId = null
      }
    }

    const scheduleSensorTimeout = () => {
      clearSensorTimeout()
      if (hasReceivedSample || !isAppVisibleRef.current) return

      sensorTimeoutId = window.setTimeout(() => {
        sensorTimeoutId = null
        if (active && !hasReceivedSample) {
          const evt = detector.markUnavailable()
          if (evt) syncFromEvents([evt], performance.now())
        }
      }, SENSOR_TIMEOUT_MS)
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        isAppVisibleRef.current = false
        clearSensorTimeout()
        clearResumeTimeout()
      } else {
        isAppVisibleRef.current = true
        resumeStabilizationRef.current = true
        const evt = detector.resetFilterForResume()
        if (evt) syncFromEvents([evt], performance.now())
        clearResumeTimeout()
        resumeTimeoutId = window.setTimeout(() => {
          resumeTimeoutId = null
          resumeStabilizationRef.current = false
          if (active) {
            scheduleSensorTimeout()
          }
        }, RESUME_STABILIZE_MS)
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    const startListening = async () => {
      try {
        const handle = await Motion.addListener('accel', (event) => {
          if (!active) return
          if (!isAppVisibleRef.current) return
          if (resumeStabilizationRef.current) return

          const acc = getAcceleration(event)
          if (!acc) return

          if (!hasReceivedSample) {
            hasReceivedSample = true
            clearSensorTimeout()
          }

          const nowMs = performance.now()
          const events = detector.processSample({
            x: acc.x,
            y: acc.y,
            z: acc.z,
            includesGravity: acc.includesGravity,
            timestampMs: nowMs,
          })

          if (events.length > 0 || detector.getPhase() === 'capture_slaps') {
            syncFromEvents(events, nowMs)
          }
        })

        if (!active) {
          await handle.remove()
          return
        }

        listener = handle
        scheduleSensorTimeout()
      } catch (error) {
        console.error('Motion listener error:', error)
        if (active) {
          const evt = detector.markUnavailable()
          if (evt) syncFromEvents([evt], performance.now())
        }
      }
    }

    startListening()

    return () => {
      active = false
      clearSensorTimeout()
      clearResumeTimeout()
      if (justCalibratedTimerRef.current != null) {
        window.clearTimeout(justCalibratedTimerRef.current)
        justCalibratedTimerRef.current = null
      }
      listener?.remove()
      listenerAddedRef.current = false
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [syncFromEvents])

  const isListening = phase !== 'unavailable' && phase !== 'detecting'
  const isCalibrated = phase === 'ready'

  return {
    phase,
    isListening,
    isCalibrated,
    soundsReady,
    soundLoadFailed,
    baselineProgress,
    isMovingDuringBaseline,
    capturedSlaps,
    targetSlaps: CALIBRATION_SLAP_TARGET,
    liveLevel,
    justCalibrated,
    canCancelCalibration,
    calibrationProfile,
    registerManualSlap,
    startRecalibration,
    skipCalibration,
    cancelCalibration,
  }
}
