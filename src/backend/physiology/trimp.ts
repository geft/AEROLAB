import { observedIntervals } from './time-series.js';
import { resolveHeartRateProfile } from '../../shared/heart-rate.js';
import { getDefaultZones } from './zones.js';

export interface HrProfile {
  maxHr: number;
  restingHr: number;
  lt1Hr?: number | null;
  lt2Hr?: number | null;
  gender?: string | null;
}

export interface ActivityLoadResult {
  trainingLoad: number;
  zones: {
    z1Seconds: number;
    z2Seconds: number;
    z3Seconds: number;
    z4Seconds: number;
    z5Seconds: number;
  };
}

/**
 * Calculates per-activity scaled Banister TRIMP and 5-zone duration breakdown.
 */
export function calculateActivityTrainingLoad(
  records: Array<{ elapsed_seconds?: number | null; elapsedSeconds?: number | null; heart_rate?: number | null; heartRate?: number | null; timerActive?: boolean; timerSegment?: number }>,
  hrProfile: HrProfile,
  fallbackSummary?: { durationSeconds?: number | null; avgHeartRate?: number | null }
): ActivityLoadResult {
  const { maxHr, restingHr, lt1Hr, lt2Hr } = resolveHeartRateProfile(hrProfile);
  const hrReserve = maxHr - restingHr;
  const boundaries = getDefaultZones(maxHr, lt1Hr, lt2Hr, restingHr);

  const isFemale = hrProfile.gender?.toLowerCase() === 'female';
  const expMultiplier = isFemale ? 1.67 : 1.92;
  const genderFactor = isFemale ? 0.86 : 0.64;

  let accumulatedTrimp = 0;
  let z1Sec = 0;
  let z2Sec = 0;
  let z3Sec = 0;
  let z4Sec = 0;
  let z5Sec = 0;

  if (records && records.length > 1) {
    for (const { b: curr, seconds: dtSec } of observedIntervals(records, r => r.elapsed_seconds ?? r.elapsedSeconds ?? NaN)) {
      const hr = curr.heart_rate ?? curr.heartRate ?? 0;
      if (!Number.isFinite(hr) || hr < 30 || hr > 240) continue;

      // Heart Rate Reserve fraction
      const hrrFraction = Math.min(1.0, Math.max(0, (hr - restingHr) / hrReserve));

      // Banister's cardiac impulse accumulation
      const impulse = (dtSec / 60) * hrrFraction * genderFactor * Math.exp(expMultiplier * hrrFraction);
      accumulatedTrimp += impulse;

      // 5-zone physiological bucket accumulation
      if (hr <= boundaries.z2[1]) {
        if (hr <= boundaries.z1[1]) {
          z1Sec += dtSec;
        } else {
          z2Sec += dtSec;
        }
      } else if (hr <= boundaries.z3[1]) {
        z3Sec += dtSec;
      } else if (hr <= boundaries.z4[1]) {
        z4Sec += dtSec;
      } else {
        z5Sec += dtSec;
      }
    }
  } else if (fallbackSummary && fallbackSummary.durationSeconds && fallbackSummary.avgHeartRate) {
    const durationMin = Math.max(0, fallbackSummary.durationSeconds / 60);
    const avgHr = fallbackSummary.avgHeartRate;
    const hrrFraction = Math.min(1.0, Math.max(0, (avgHr - restingHr) / hrReserve));
    accumulatedTrimp = durationMin * hrrFraction * genderFactor * Math.exp(expMultiplier * hrrFraction);

    // Approximate zone distribution from average HR
    if (avgHr <= boundaries.z1[1]) {
      z1Sec = fallbackSummary.durationSeconds;
    } else if (avgHr <= boundaries.z2[1]) {
      z2Sec = fallbackSummary.durationSeconds;
    } else if (avgHr <= boundaries.z3[1]) {
      z3Sec = fallbackSummary.durationSeconds;
    } else if (avgHr <= boundaries.z4[1]) {
      z4Sec = fallbackSummary.durationSeconds;
    } else {
      z5Sec = fallbackSummary.durationSeconds;
    }
  }

  // Scale TRIMP into relative training-load units; this is not a calibrated EPOC model.
  const trainingLoad = Math.max(1, Math.round(accumulatedTrimp));

  return {
    trainingLoad,
    zones: {
      z1Seconds: Math.round(z1Sec),
      z2Seconds: Math.round(z2Sec),
      z3Seconds: Math.round(z3Sec),
      z4Seconds: Math.round(z4Sec),
      z5Seconds: Math.round(z5Sec)
    }
  };
}
