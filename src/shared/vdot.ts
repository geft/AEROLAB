export interface VdotTrainingPaceRanges {
  easy: [number, number];
  marathon: [number, number];
  threshold: [number, number];
  interval: [number, number];
}

const DEFAULT_VDOT = 45.0;
const FALLBACK_THRESHOLD_SEC_KM = 277;

/**
 * Derives approximate training pace ranges (sec/km) from an estimated VDOT
 * using Jack Daniels' oxygen-cost quadratic at 88% VO2max.
 */
export function deriveVdotTrainingPaceRanges(currentVdot?: number | null): VdotTrainingPaceRanges {
  const effVdot = currentVdot != null && Number.isFinite(currentVdot) && currentVdot >= 25 && currentVdot <= 85
    ? currentVdot
    : DEFAULT_VDOT;
  const a = 0.000104;
  const b = 0.182258;
  const c = -(0.88 * effVdot + 4.6);
  const disc = Math.max(0, b * b - 4 * a * c);
  const vMpm = (-b + Math.sqrt(disc)) / (2 * a);
  const thresholdSecKm = vMpm > 0 ? (1000 / vMpm) * 60 : FALLBACK_THRESHOLD_SEC_KM;

  return {
    easy: [thresholdSecKm * 1.28, thresholdSecKm * 1.42],
    marathon: [thresholdSecKm * 1.10, thresholdSecKm * 1.16],
    threshold: [thresholdSecKm * 0.98, thresholdSecKm * 1.02],
    interval: [thresholdSecKm * 0.91, thresholdSecKm * 0.94]
  };
}
