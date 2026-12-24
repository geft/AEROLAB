import { ACWR_THRESHOLDS } from '../../shared/training-load.js';
/**
 * AEROLAB Physiological Training Load & ACWR Engine
 *
 * Aggregates per-activity TRIMP into 7-Day Acute Load (Fatigue), 28-Day Chronic Load
 * (Fitness Baseline), and the Optimal Training Load Tunnel (ACWR).
 */

import Database from 'better-sqlite3';

export { calculateActivityTrainingLoad, type HrProfile, type ActivityLoadResult } from './trimp.js';

export type TrainingStatusType = 'optimal' | 'recovery' | 'overreaching' | 'very_high' | 'maintaining' | 'establishing';

export interface DayLoadPoint {
  date: string; // YYYY-MM-DD
  dailyLoad: number;
  acuteLoad: number;
  chronicLoad: number;
  optimalMin: number;
  optimalMax: number;
  acwr: number;
}

export interface TrainingStatusResult {
  currentAcuteLoad: number;
  currentChronicLoad: number;
  acwr: number;
  status: TrainingStatusType;
  statusLabel: string;
  statusDescription: string;
  optimalRange: {
    min: number;
    max: number;
  };
  last7DaysLoad: number;
  timeline: DayLoadPoint[];
}

function localDateString(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Calculates current 7-day Acute Load, 28-day Chronic Load, ACWR, and the Optimal Load Tunnel timeline.
 */
export function calculateTrainingStatus(
  db: Database.Database,
  daysHistory: number = 90,
  asOfDate?: string
): TrainingStatusResult {
  const historyDays = Number.isFinite(daysHistory) ? Math.min(3650, Math.max(1, Math.trunc(daysHistory))) : 90;
  const today = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : localDateString();
  const todayTime = Date.parse(today);
  // Aggregate all prior training. A chart's display window must not determine
  // the starting fitness baseline, and SQLite 'now' must not use a separate clock.
  const rows = db.prepare(`
    SELECT substr(start_time, 1, 10) AS date,
      SUM(CASE WHEN training_load > 0 THEN training_load
        ELSE ROUND(MAX(0, COALESCE(duration_seconds, 0)) / 60.0 * 1.1) END) AS daily_load,
      COUNT(*) AS activity_count
    FROM activities
    WHERE julianday(start_time) < julianday(?, '+1 day')
    GROUP BY substr(start_time, 1, 10)
    ORDER BY date ASC
  `).all(today) as Array<{ date: string; daily_load: number; activity_count: number }>;

  // Aggregate daily load into a map: YYYY-MM-DD -> totalDailyLoad
  const dailyLoads = new Map<string, number>();
  let recentActivityCount = 0;
  for (const r of rows) {
    dailyLoads.set(r.date, r.daily_load);
    // Keep readiness to establish a baseline independent of chart length too.
    if (Date.parse(r.date) >= todayTime - 35 * 86400000) recentActivityCount += r.activity_count;
  }

  // Only materialize the displayed days (at least seven for last7DaysLoad).
  const totalDaysToDisplay = Math.max(7, historyDays);
  const timelineDates: string[] = [];
  for (let d = totalDaysToDisplay - 1; d >= 0; d--) {
    const date = new Date(todayTime - d * 86400000);
    timelineDates.push(date.toISOString().substring(0, 10));
  }

  // Exponential decay constants
  // Acute decay: 7-day time constant (decay factor ~ 0.8669 per day)
  const decayAcute = Math.exp(-1 / 7);
  // Chronic decay: 28 days baseline (decay factor ~ 0.9649 per day)
  const decayChronic = Math.exp(-1 / 28);

  // Normalization scaling factor so that steady training produces Acute == Chronic
  // For rolling decayed sum, steady-state multiplier is 1 / (1 - decay)
  // For 7-day equivalent sum, we normalize chronic so both have equal scale
  const acuteSteadyState = 1 / (1 - decayAcute);
  const chronicSteadyState = 1 / (1 - decayChronic);
  const chronicScale = acuteSteadyState / chronicSteadyState;

  let runningAcute = 0;
  let runningChronic = 0;

  // Seed the day before the chart using exact decayed contributions from older
  // training, without iterating over years of rest days or truncating the tail.
  const seedTime = Date.parse(timelineDates[0]) - 86400000;
  for (const [date, load] of dailyLoads) {
    const time = Date.parse(date);
    if (!Number.isFinite(time) || time > seedTime) continue;
    const daysAgo = (seedTime - time) / 86400000;
    runningAcute += load * Math.exp(-daysAgo / 7);
    runningChronic += load * Math.exp(-daysAgo / 28);
  }

  const fullPoints: DayLoadPoint[] = [];

  for (const dateStr of timelineDates) {
    const dayLoad = dailyLoads.get(dateStr) || 0;

    runningAcute = runningAcute * decayAcute + dayLoad;
    runningChronic = runningChronic * decayChronic + dayLoad;

    const normalizedChronic = runningChronic * chronicScale;

    // ACWR (Acute to Chronic Workload Ratio)
    const acwr = normalizedChronic > 5 ? Number((runningAcute / normalizedChronic).toFixed(2)) : 1.0;
    const optimalMin = Math.round(normalizedChronic * ACWR_THRESHOLDS.recovery);
    const optimalMax = Math.round(normalizedChronic * ACWR_THRESHOLDS.optimal);

    fullPoints.push({
      date: dateStr,
      dailyLoad: dayLoad,
      acuteLoad: Math.round(runningAcute),
      chronicLoad: Math.round(normalizedChronic),
      optimalMin,
      optimalMax,
      acwr
    });
  }

  // Take only the requested history window for the client timeline
  const resultTimeline = fullPoints.slice(-historyDays);
  const latestPoint = fullPoints[fullPoints.length - 1] || {
    acuteLoad: 0,
    chronicLoad: 0,
    optimalMin: 0,
    optimalMax: 0,
    acwr: 1.0
  };

  const currentAcute = latestPoint.acuteLoad;
  const currentChronic = latestPoint.chronicLoad;
  const currentAcwr = latestPoint.acwr;

  // Compute unweighted sum over past 7 calendar days
  let last7DaysLoad = 0;
  for (let i = 0; i < 7; i++) {
    const pt = fullPoints[fullPoints.length - 1 - i];
    if (pt) last7DaysLoad += pt.dailyLoad;
  }

  // Determine training status classification
  let status: TrainingStatusType = 'optimal';
  let statusLabel = 'Optimal';
  let statusDescription = 'Your training load is productive and well-matched to your fitness baseline.';

  if (currentChronic < 40 && recentActivityCount < 5) {
    status = 'establishing';
    statusLabel = 'Establishing';
    statusDescription = 'Logging more runs will establish your long-term fitness baseline and optimal load tunnel.';
  } else if (currentAcwr < ACWR_THRESHOLDS.recovery) {
    status = 'recovery';
    statusLabel = 'Recovery';
    statusDescription = 'Your training load has decreased below your baseline. Ideal for deloading or race taper.';
  } else if (currentAcwr > ACWR_THRESHOLDS.veryHigh) {
    status = 'very_high';
    statusLabel = 'Very High';
    statusDescription = 'Acute fatigue is significantly elevated relative to fitness. High risk of overtraining.';
  } else if (currentAcwr > ACWR_THRESHOLDS.optimal) {
    status = 'overreaching';
    statusLabel = 'Overreaching';
    statusDescription = 'Training load is ramping up quickly. Maintain adequate recovery to absorb adaptations.';
  } else if (currentAcwr >= ACWR_THRESHOLDS.recovery && currentAcwr <= ACWR_THRESHOLDS.maintaining && currentAcute < currentChronic) {
    status = 'maintaining';
    statusLabel = 'Maintaining';
    statusDescription = 'Training load is steady and sufficient to maintain your current aerobic fitness level.';
  }

  return {
    currentAcuteLoad: currentAcute,
    currentChronicLoad: currentChronic,
    acwr: currentAcwr,
    status,
    statusLabel,
    statusDescription,
    optimalRange: {
      min: latestPoint.optimalMin,
      max: latestPoint.optimalMax
    },
    last7DaysLoad,
    timeline: resultTimeline
  };
}
