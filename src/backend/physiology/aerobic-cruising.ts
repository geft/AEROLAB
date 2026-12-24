export interface SplitRow {
  split_index: number;
  distance_meters: number;
  duration_seconds: number;
  avg_pace_sec_km: number;
  avg_heart_rate: number;
  elevation_change_m?: number;
}

export interface CruisingBlock {
  startSplit: number;
  endSplit: number;
  durationSec: number;
  distMeters: number;
  avgHr: number;
  avgPaceSecKm: number;
  decouplingPct: number;
}

export function findAerobicCruisingBlock(
  splits: SplitRow[],
  maxLt1Hr: number,
  stimulusFloorHr: number,
  recentBaselinePace?: number | null
): CruisingBlock | null {
  const isCandidateSplit = (s: SplitRow) =>
    s.distance_meters >= 700 &&
    s.avg_pace_sec_km >= 120 &&
    s.avg_pace_sec_km <= 1200 &&
    s.avg_heart_rate > 40 &&
    Math.abs(s.elevation_change_m ?? 0) < 30;

  if (splits.length < 3) return null;

  // Only the first hour is eligible for calibration. A locally steady block
  // late in a long run can follow substantial accumulated cardiac drift.
  // Keep elapsed time across hills, recovery splits and gaps; never restart it.
  const elapsedAtEnd = new Map<SplitRow, number>();
  let elapsed = 0;
  let previousIndex = 0;
  for (const split of splits) {
    if (split.split_index !== previousIndex + 1) elapsed = Infinity;
    elapsed += split.duration_seconds;
    elapsedAtEnd.set(split, elapsed);
    previousIndex = split.split_index;
  }

  // Group into strictly contiguous segments to prevent non-consecutive split bridging
  const contiguousSegments: SplitRow[][] = [];
  let currentSegment: SplitRow[] = [];

  for (let i = 0; i < splits.length; i++) {
    const s = splits[i];
    if (isCandidateSplit(s)) {
      if (currentSegment.length === 0) {
        currentSegment.push(s);
      } else {
        const prev = currentSegment[currentSegment.length - 1];
        if (s.split_index === prev.split_index + 1) {
          currentSegment.push(s);
        } else {
          if (currentSegment.length >= 3) {
            contiguousSegments.push([...currentSegment]);
          }
          currentSegment = [s];
        }
      }
    } else {
      if (currentSegment.length >= 3) {
        contiguousSegments.push([...currentSegment]);
      }
      currentSegment = [];
    }
  }
  if (currentSegment.length >= 3) {
    contiguousSegments.push(currentSegment);
  }

  let bestBlock: CruisingBlock | null = null;

  for (const seg of contiguousSegments) {
    for (let len = 3; len <= seg.length; len++) {
      for (let start = 0; start <= seg.length - len; start++) {
        const window = seg.slice(start, start + len);
        if ((elapsedAtEnd.get(window[window.length - 1]) ?? Infinity) > 3600) continue;
        if ((elapsedAtEnd.get(window[0]) ?? 0) - window[0].duration_seconds < 600) continue;

        const totalDur = window.reduce((acc, s) => acc + s.duration_seconds, 0);
        const totalDist = window.reduce((acc, s) => acc + s.distance_meters, 0);

        // Require at least 20 minutes and 3.5 km of continuous steady aerobic running.
        if (totalDur < 1200 || totalDist < 3500) continue;

        const avgHr = window.reduce((acc, s) => acc + s.avg_heart_rate * s.duration_seconds, 0) / totalDur;
        const avgPace = (totalDur / totalDist) * 1000;

        // Must be within aerobic ceiling (not in Zone 4 / LT2)
        if (avgHr > maxLt1Hr) continue;

        // Individual splits cannot spike into LT2
        if (window.some(s => s.avg_heart_rate > maxLt1Hr + 3)) continue;

        // Internal decoupling between first half and second half of window
        const midPoint = Math.floor(window.length / 2);
        const firstHalf = window.slice(0, midPoint);
        const secondHalf = window.slice(midPoint);

        const firstDur = firstHalf.reduce((acc, s) => acc + s.duration_seconds, 0);
        const firstDist = firstHalf.reduce((acc, s) => acc + s.distance_meters, 0);
        const firstHr = firstHalf.reduce((acc, s) => acc + s.avg_heart_rate * s.duration_seconds, 0) / firstDur;
        const firstSpeed = firstDist / firstDur;
        const firstEf = (firstSpeed * 60) / firstHr;

        const secondDur = secondHalf.reduce((acc, s) => acc + s.duration_seconds, 0);
        const secondDist = secondHalf.reduce((acc, s) => acc + s.distance_meters, 0);
        const secondHr = secondHalf.reduce((acc, s) => acc + s.avg_heart_rate * s.duration_seconds, 0) / secondDur;
        const secondSpeed = secondDist / secondDur;
        const secondEf = (secondSpeed * 60) / secondHr;

        const decouplingPct = firstEf > 0 ? ((firstEf - secondEf) / firstEf) * 100 : 0;

        // Steady aerobic run: decoupling between -8.0% and 3.8%
        if (decouplingPct > 3.8 || decouplingPct < -8.0) continue;

        // Do not reset the drift clock by selecting a later plateau. Compare
        // with an earlier continuous 20-minute block at comparable speed,
        // excluding the first ten minutes of warmup.
        const windowStart = (elapsedAtEnd.get(window[0]) ?? Infinity) - window[0].duration_seconds;
        const candidateEf = (totalDist / totalDur * 60) / avgHr;
        let accumulatedDrift = false;
        for (const earlier of contiguousSegments) {
          for (let r = 0; r < earlier.length; r++) {
            const first = earlier[r];
            if ((elapsedAtEnd.get(first)! - first.duration_seconds) < 600) continue;
            let refDur = 0, refDist = 0, refHrSum = 0;
            for (let q = r; q < earlier.length; q++) {
              const s = earlier[q];
              if (elapsedAtEnd.get(s)! > windowStart) break;
              refDur += s.duration_seconds;
              refDist += s.distance_meters;
              refHrSum += s.avg_heart_rate * s.duration_seconds;
              if (refDur >= 1200) {
                const speedRatio = (totalDist / totalDur) / (refDist / refDur);
                const refEf = (refDist / refDur * 60) / (refHrSum / refDur);
                if (speedRatio >= 0.9 && speedRatio <= 1.1 && candidateEf < refEf * 0.962) accumulatedDrift = true;
                break;
              }
            }
          }
        }
        if (accumulatedDrift) continue;

        // Slower week protection: effort must reach the aerobic threshold stimulus band
        if (avgHr < stimulusFloorHr) continue;

        // Physiological sanity check against recent baseline:
        // Treat a single slowdown over 10% as insufficient evidence to replace a recent baseline.
        if (recentBaselinePace && avgPace > recentBaselinePace * 1.10) {
          continue;
        }

        // Select the highest steady aerobic effort that tests the aerobic ceiling.
        // If within 0.8 bpm, prefer the longer duration block.
        if (!bestBlock || avgHr > bestBlock.avgHr + 0.8 || (Math.abs(avgHr - bestBlock.avgHr) <= 0.8 && totalDur > bestBlock.durationSec)) {
          bestBlock = {
            startSplit: window[0].split_index,
            endSplit: window[window.length - 1].split_index,
            durationSec: totalDur,
            distMeters: totalDist,
            avgHr,
            avgPaceSecKm: avgPace,
            decouplingPct
          };
        }
      }
    }
  }

  return bestBlock;
}
