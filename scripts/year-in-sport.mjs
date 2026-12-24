import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chromium } from 'playwright';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const RUN_TYPE_META = {
  easy_base: { label: 'Easy Base', color: 'var(--chart-2)' },
  long_run: { label: 'Long Run', color: 'var(--chart-1)' },
  threshold_lt2: { label: 'Threshold LT2', color: 'var(--chart-4)' },
  tempo: { label: 'Tempo', color: 'var(--chart-3)' },
  intervals_vo2: { label: 'VO2 Intervals', color: 'var(--chart-5)' },
  recovery: { label: 'Recovery', color: 'var(--chart-6)' },
  race: { label: 'Races', color: 'var(--primary)' }
};

function parseArgs(argv) {
  const args = { year: String(new Date().getFullYear()), db: null, outDir: 'output/year-in-sport' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--year' && argv[i + 1]) args.year = argv[++i];
    else if (argv[i] === '--db' && argv[i + 1]) args.db = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) args.outDir = argv[++i];
  }
  return args;
}

function resolveDbPath(explicitPath) {
  if (explicitPath) return explicitPath;
  const appData = process.env.APPDATA;
  if (appData) {
    const locFile = path.join(appData, 'AEROLAB', 'desktop-database-location.json');
    if (fs.existsSync(locFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(locFile, 'utf8'));
        if (parsed.databasePath && fs.existsSync(parsed.databasePath)) return parsed.databasePath;
      } catch {
        // ignore and fall back
      }
    }
    const defaultAppDb = path.join(appData, 'AEROLAB', 'runs.db');
    if (fs.existsSync(defaultAppDb)) return defaultAppDb;
  }
  return path.resolve('data/runs.db');
}

function fmtPace(secPerKm) {
  if (!secPerKm || !Number.isFinite(secPerKm)) return '—';
  const m = Math.floor(secPerKm / 60);
  const s = Math.round(secPerKm % 60);
  return `${m}:${String(s === 60 ? 0 : s).padStart(2, '0')} /km`;
}

function fmtDuration(sec) {
  const totalMin = Math.round((sec || 0) / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function fmtHms(sec) {
  const s = Math.round(sec || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeYearData(db, year) {
  const yrNum = Number(year);
  const prevYear = String(yrNum - 1);
  const profile = db.prepare('SELECT lt1_hr, lt2_hr, max_hr FROM athlete_profile LIMIT 1').get() || {};

  const acts = db.prepare(`
    SELECT start_time, name, COALESCE(manual_run_type, run_type, auto_run_type, 'easy_base') as rtype,
           distance_meters, duration_seconds, avg_pace_sec_km, avg_heart_rate, max_heart_rate,
           calories, elevation_gain_m, efficiency_factor, avg_temperature,
           training_load, z1_seconds, z2_seconds, z3_seconds, z4_seconds, z5_seconds,
           is_treadmill, official_time_seconds, official_distance_meters
    FROM activities
    WHERE substr(start_time, 1, 4) = ?
    ORDER BY start_time ASC
  `).all(year);

  if (acts.length === 0) {
    throw new Error(`No activities found for year ${year}.`);
  }

  const firstDate = acts[0].start_time.slice(0, 10);
  const lastDate = acts[acts.length - 1].start_time.slice(0, 10);
  const totalKm = acts.reduce((s, a) => s + (a.distance_meters || 0) / 1000, 0);
  const totalHours = acts.reduce((s, a) => s + (a.duration_seconds || 0) / 3600, 0);
  const totalElev = acts.reduce((s, a) => s + (a.elevation_gain_m || 0), 0);
  const totalKcal = acts.reduce((s, a) => s + (a.calories || 0), 0);
  const totalLoad = acts.reduce((s, a) => s + (a.training_load || 0), 0);
  const treadmillCnt = acts.filter(a => a.is_treadmill === 1).length;
  const outdoorCnt = acts.length - treadmillCnt;

  const avgPaceSec = acts.reduce((s, a) => s + (a.avg_pace_sec_km || 0), 0) / acts.length;
  const hrActs = acts.filter(a => a.avg_heart_rate);
  const avgHr = hrActs.length ? hrActs.reduce((s, a) => s + a.avg_heart_rate, 0) / hrActs.length : 0;
  const maxHrSeen = Math.max(...acts.map(a => a.max_heart_rate || 0));

  const z = [1, 2, 3, 4, 5].map(i =>
    acts.reduce((s, a) => s + (a[`z${i}_seconds`] || 0), 0) / 3600
  );
  const zTotal = z.reduce((s, v) => s + v, 0) || 1;

  // Daily map & streak
  const dailyMap = {};
  for (const a of acts) {
    const d = a.start_time.slice(0, 10);
    dailyMap[d] = (dailyMap[d] || 0) + (a.distance_meters || 0) / 1000;
  }
  const activeDates = Object.keys(dailyMap).sort();
  let maxStreak = 1;
  let curStreak = 1;
  for (let i = 1; i < activeDates.length; i++) {
    const prev = new Date(`${activeDates[i - 1]}T00:00:00Z`);
    const curr = new Date(`${activeDates[i]}T00:00:00Z`);
    if ((curr - prev) / 86400000 === 1) {
      curStreak++;
      if (curStreak > maxStreak) maxStreak = curStreak;
    } else {
      curStreak = 1;
    }
  }

  // Span days from Jan 1 (or firstDate if partial year like 2025) to lastDate
  const spanStart = firstDate.startsWith(`${year}-01-`) ? `${year}-01-01` : firstDate;
  const totalSpanDays = Math.round((new Date(`${lastDate}T00:00:00Z`) - new Date(`${spanStart}T00:00:00Z`)) / 86400000) + 1;
  const restDays = Math.max(0, totalSpanDays - activeDates.length);

  // Weekly peak
  const weekRows = db.prepare(`
    SELECT strftime('%Y-W%W', start_time) as wk, COUNT(*) as cnt, ROUND(SUM(distance_meters)/1000.0, 1) as km
    FROM activities WHERE substr(start_time, 1, 4) = ? GROUP BY wk ORDER BY km DESC LIMIT 1
  `).get(year);

  // Monthly totals
  const monthlyRows = db.prepare(`
    SELECT CAST(substr(start_time, 6, 2) AS INTEGER) as m, COUNT(*) as cnt,
           ROUND(SUM(distance_meters)/1000.0, 1) as km, ROUND(AVG(efficiency_factor), 3) as ef
    FROM activities WHERE substr(start_time, 1, 4) = ? GROUP BY m ORDER BY m
  `).all(year);
  const monthlyByIdx = Object.fromEntries(monthlyRows.map(r => [r.m, r]));
  const monthly = MONTHS_SHORT.map((m, idx) => ({
    m,
    km: monthlyByIdx[idx + 1]?.km || 0,
    cnt: monthlyByIdx[idx + 1]?.cnt || 0,
    ef: monthlyByIdx[idx + 1]?.ef || null
  }));
  const peakMonth = monthly.reduce((best, cur) => (cur.km > best.km ? cur : best), monthly[0]);

  // Run types
  const rtMap = {};
  for (const a of acts) {
    const k = a.rtype || 'easy_base';
    if (!rtMap[k]) rtMap[k] = { key: k, cnt: 0, km: 0 };
    rtMap[k].cnt++;
    rtMap[k].km += (a.distance_meters || 0) / 1000;
  }
  const runTypes = Object.values(rtMap)
    .sort((a, b) => b.km - a.km)
    .map(r => ({
      name: RUN_TYPE_META[r.key]?.label || r.key,
      color: RUN_TYPE_META[r.key]?.color || 'var(--chart-1)',
      cnt: r.cnt,
      km: r.km
    }));

  // Glow-up comparison: compare overlapping months with prevYear if available, else first half vs second half of year
  const prevActs = db.prepare(`
    SELECT start_time, avg_pace_sec_km, avg_heart_rate, efficiency_factor
    FROM activities WHERE substr(start_time, 1, 4) = ?
  `).all(prevYear);

  let glowUp;
  let efSeries;
  if (prevActs.length >= 10) {
    const prevMonths = new Set(prevActs.map(a => a.start_time.slice(5, 7)));
    const pSub = prevActs;
    const cSub = acts.filter(a => prevMonths.has(a.start_time.slice(5, 7)));
    const avg = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0) / (arr.length || 1);
    const pPace = avg(pSub, 'avg_pace_sec_km');
    const cPace = avg(cSub, 'avg_pace_sec_km');
    const pHr = avg(pSub, 'avg_heart_rate');
    const cHr = avg(cSub, 'avg_heart_rate');
    const pEf = avg(pSub, 'efficiency_factor');
    const cEf = avg(cSub, 'efficiency_factor');
    const efPct = ((cEf - pEf) / pEf) * 100;
    const paceDiff = Math.round(pPace - cPace);
    glowUp = {
      title: `${Math.abs(paceDiff)} Seconds/km ${paceDiff >= 0 ? 'Faster' : 'Slower'} at ${cHr <= pHr ? 'Lower' : 'Steady'} HR`,
      subtitle: `Comparing ${prevYear} vs ${year} overlapping months (${pSub.length} vs ${cSub.length} runs)`,
      badge: `${efPct >= 0 ? '+' : ''}${efPct.toFixed(1)}% Efficiency Factor`,
      paceOld: fmtPace(pPace),
      paceNew: fmtPace(cPace),
      paceDelta: `${paceDiff >= 0 ? '-' : '+'}${Math.abs(paceDiff)} sec/km ${paceDiff >= 0 ? 'faster' : 'slower'}`,
      hrOld: `${pHr.toFixed(1)} bpm`,
      hrNew: `${cHr.toFixed(1)} bpm`,
      hrDelta: `${(cHr - pHr).toFixed(1)} bpm ${cHr <= pHr ? 'lower effort' : 'higher'}`,
      efOld: pEf.toFixed(3),
      efNew: cEf.toFixed(3),
      efDelta: `${efPct >= 0 ? '+' : ''}${efPct.toFixed(1)}% aerobic economy`,
      chartTitle: `18-Month Efficiency Factor Trajectory`
    };
    const allEf = db.prepare(`
      SELECT substr(start_time, 1, 7) as mo, ROUND(AVG(efficiency_factor), 3) as ef
      FROM activities WHERE substr(start_time, 1, 4) IN (?, ?)
      GROUP BY mo ORDER BY mo
    `).all(prevYear, year);
    efSeries = allEf.slice(-18).map(r => ({
      l: `${MONTHS_SHORT[Number(r.mo.slice(5, 7)) - 1]} ${r.mo.slice(2, 4)}`,
      v: r.ef
    }));
  } else {
    const mid = Math.floor(acts.length / 2);
    const firstHalf = acts.slice(0, mid);
    const secondHalf = acts.slice(mid);
    const avg = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0) / (arr.length || 1);
    const pPace = avg(firstHalf, 'avg_pace_sec_km');
    const cPace = avg(secondHalf, 'avg_pace_sec_km');
    const pHr = avg(firstHalf, 'avg_heart_rate');
    const cHr = avg(secondHalf, 'avg_heart_rate');
    const pEf = avg(firstHalf, 'efficiency_factor');
    const cEf = avg(secondHalf, 'efficiency_factor');
    const efPct = ((cEf - pEf) / pEf) * 100;
    const paceDiff = Math.round(pPace - cPace);
    glowUp = {
      title: `${Math.abs(paceDiff)} Seconds/km ${paceDiff >= 0 ? 'Faster' : 'Slower'} Across ${year}`,
      subtitle: `Comparing First Half (${firstHalf.length} runs) vs Second Half (${secondHalf.length} runs) of ${year}`,
      badge: `${efPct >= 0 ? '+' : ''}${efPct.toFixed(1)}% Efficiency Factor`,
      paceOld: fmtPace(pPace),
      paceNew: fmtPace(cPace),
      paceDelta: `${paceDiff >= 0 ? '-' : '+'}${Math.abs(paceDiff)} sec/km ${paceDiff >= 0 ? 'faster' : 'slower'}`,
      hrOld: `${pHr.toFixed(1)} bpm`,
      hrNew: `${cHr.toFixed(1)} bpm`,
      hrDelta: `${(cHr - pHr).toFixed(1)} bpm ${cHr <= pHr ? 'lower effort' : 'higher'}`,
      efOld: pEf.toFixed(3),
      efNew: cEf.toFixed(3),
      efDelta: `${efPct >= 0 ? '+' : ''}${efPct.toFixed(1)}% aerobic economy`,
      chartTitle: `${year} Monthly Efficiency Factor Trajectory`
    };
    efSeries = monthlyRows.filter(r => r.ef != null).map(r => ({
      l: `${MONTHS_SHORT[r.m - 1]} ${year.slice(2)}`,
      v: r.ef
    }));
  }

  // Races & Highlights
  const races = acts.filter(a => a.rtype === 'race');
  const fastest10k = acts.filter(a => (a.distance_meters || 0) >= 9900 && (a.avg_pace_sec_km || 0) > 150)
    .sort((a, b) => a.avg_pace_sec_km - b.avg_pace_sec_km)[0];
  const fastest5k = acts.filter(a => (a.distance_meters || 0) >= 4900 && (a.avg_pace_sec_km || 0) > 150)
    .sort((a, b) => a.avg_pace_sec_km - b.avg_pace_sec_km)[0];
  const speedPick = fastest10k || fastest5k || acts[0];
  const top5Longest = [...acts].sort((a, b) => (b.distance_meters || 0) - (a.distance_meters || 0)).slice(0, 5);
  const longestRun = top5Longest[0];

  // DOW & Hour
  const dowKm = Object.fromEntries(DOW_ORDER.map(d => [d, 0]));
  const hourCnt = {};
  for (const a of acts) {
    const dt = new Date(a.start_time.replace(' ', 'T'));
    const dayIdx = (dt.getDay() + 6) % 7;
    dowKm[DOW_ORDER[dayIdx]] += (a.distance_meters || 0) / 1000;
    const h = dt.getHours();
    hourCnt[h] = (hourCnt[h] || 0) + 1;
  }
  const peakDow = Object.entries(dowKm).sort((a, b) => b[1] - a[1])[0];
  const peakHour = Object.entries(hourCnt).sort((a, b) => b[1] - a[1])[0];
  const eveningRuns = (hourCnt[18] || 0) + (hourCnt[19] || 0);
  const eveningPct = Math.round((eveningRuns / acts.length) * 100);

  const outdoorTemps = acts.filter(a => a.is_treadmill === 0 && a.avg_temperature != null).map(a => a.avg_temperature);
  const avgTemp = outdoorTemps.length ? outdoorTemps.reduce((s, v) => s + v, 0) / outdoorTemps.length : null;
  const maxTemp = outdoorTemps.length ? Math.max(...outdoorTemps) : null;

  const goalKm = Math.max(1000, Math.ceil(totalKm / 500) * 500);
  const goalPct = Math.min(100, (totalKm / goalKm) * 100);

  return {
    year,
    profile,
    firstDate,
    lastDate,
    totalRuns: acts.length,
    outdoorCnt,
    treadmillCnt,
    totalKm,
    goalKm,
    goalPct,
    totalHours,
    totalElev,
    totalKcal,
    totalLoad,
    avgPace: fmtPace(avgPaceSec),
    avgHr: Math.round(avgHr),
    maxHrSeen,
    z,
    zTotal,
    activeDays: activeDates.length,
    totalSpanDays,
    restDays,
    maxStreak,
    peakWeek: weekRows,
    peakMonth,
    monthly,
    dailyData: activeDates.map(d => ({ d, km: Number(dailyMap[d].toFixed(2)) })),
    runTypes,
    glowUp,
    efSeries,
    racesCount: races.length,
    speedPick,
    longestRun,
    top5Longest,
    dow: DOW_ORDER.map(d => ({ d, km: Number(dowKm[d].toFixed(1)) })),
    peakDow,
    hours: Object.entries(hourCnt).sort((a, b) => Number(a[0]) - Number(b[0])).map(([h, c]) => ({ h, c })),
    peakHour,
    eveningPct,
    outdoorTempCnt: outdoorTemps.length,
    avgTemp,
    maxTemp
  };
}

function renderHtml(d) {
  const fmtDateShort = iso => {
    const dt = new Date(`${iso}T00:00:00`);
    return `${MONTHS_SHORT[dt.getMonth()]} ${dt.getDate()}`;
  };
  const speedDate = fmtDateShort(d.speedPick.start_time.slice(0, 10));
  const speedTitle = d.speedPick.official_time_seconds
    ? `${fmtHms(d.speedPick.official_time_seconds)} official`
    : `${fmtPace(d.speedPick.avg_pace_sec_km)}`;
  const speedSub = d.speedPick.official_time_seconds
    ? `${fmtPace(d.speedPick.official_time_seconds / ((d.speedPick.official_distance_meters || 10000) / 1000))} official • Watch: ${(d.speedPick.distance_meters / 1000).toFixed(2)} km (${fmtPace(d.speedPick.avg_pace_sec_km)}) • Avg HR ${d.speedPick.avg_heart_rate || '—'} bpm`
    : `${(d.speedPick.distance_meters / 1000).toFixed(2)} km in ${fmtHms(d.speedPick.duration_seconds)} • Avg HR ${d.speedPick.avg_heart_rate || '—'} bpm`;

  const longDate = fmtDateShort(d.longestRun.start_time.slice(0, 10));
  const longDistKm = (d.longestRun.official_distance_meters || d.longestRun.distance_meters) / 1000;
  const longTimeSec = d.longestRun.official_time_seconds || d.longestRun.duration_seconds;
  const longTitle = d.longestRun.official_time_seconds
    ? `${longDistKm.toFixed(2)} km <span class="text-sm font-normal text-[var(--muted-foreground)]">in ${fmtHms(longTimeSec)} official</span>`
    : `${longDistKm.toFixed(2)} km <span class="text-sm font-normal text-[var(--muted-foreground)]">in ${fmtHms(longTimeSec)}</span>`;
  const longSub = d.longestRun.official_time_seconds
    ? `${fmtPace(longTimeSec / longDistKm)} official • Watch: ${(d.longestRun.distance_meters / 1000).toFixed(2)} km (${fmtHms(d.longestRun.duration_seconds)}) • Avg HR ${d.longestRun.avg_heart_rate || '—'} bpm`
    : `${fmtPace(d.longestRun.avg_pace_sec_km)} • Avg HR ${d.longestRun.avg_heart_rate || '—'} bpm • Longest run of ${d.year}`;
  const top5Rows = d.top5Longest.map(r => `
    <tr>
      <td class="py-2 pr-3">${fmtDateShort(r.start_time.slice(0, 10))}</td>
      <td class="py-2 pr-3">${escHtml(r.name || r.rtype)}</td>
      <td class="py-2 pr-3 text-right font-semibold">${(r.distance_meters / 1000).toFixed(2)} km</td>
      <td class="py-2 text-right">${fmtDuration(r.duration_seconds)}</td>
    </tr>`).join('');

  const zPcts = d.z.map(v => ((v / d.zTotal) * 100).toFixed(1));
  const zNames = ['Z1 Recovery', 'Z2 Aerobic', 'Z3 Tempo', 'Z4 Threshold', 'Z5 VO2 Max'];
  const aerobicHrs = d.z[0] + d.z[1];
  const aerobicPct = ((aerobicHrs / d.zTotal) * 100).toFixed(1);
  const peakEf = d.efSeries.reduce((b, c) => (c.v > b.v ? c : b), d.efSeries[0]);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${d.year} Year in Sport — AEROLAB Edition</title>
  <script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
  <style>
    @page { size: A4 portrait; margin: 0; }
    @media print {
      * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      html, body { background: #0d1017 !important; color: #f8fafc !important; margin: 0 !important; padding: 0 !important; width: 210mm !important; }
      .pdf-container { max-width: 100% !important; width: 210mm !important; padding: 0 !important; margin: 0 !important; }
      .pdf-page { width: 210mm !important; padding: 6mm 8mm !important; box-sizing: border-box !important; background: #0d1017 !important; display: flex !important; flex-direction: column !important; gap: 8px !important; }
      .pdf-page.page-break { break-after: page !important; page-break-after: always !important; }
      .hero-banner { background: linear-gradient(135deg, #fc4c02 0%, #e03e00 100%) !important; color: #ffffff !important; border: none !important; padding: 10px 16px !important; }
      .hero-banner .hero-tag { color: rgba(255, 255, 255, 0.88) !important; }
      .hero-banner .hero-muted { color: rgba(255, 255, 255, 0.9) !important; }
      .poster-card { background: #151a24 !important; border-color: #262e3d !important; padding: 12px 16px !important; break-inside: avoid !important; page-break-inside: avoid !important; }
      .poster-card > * + * { margin-top: 10px !important; }
      #monthly-bars { height: 112px !important; padding-top: 16px !important; }
    }
    .tabular-nums { font-variant-numeric: tabular-nums; }
  </style>
</head>
<body class="bg-[var(--background)] text-[var(--foreground)] antialiased p-0 m-0">
  <div class="pdf-container max-w-5xl mx-auto px-4 py-6 space-y-5">

    <div class="pdf-page page-break space-y-4">
    <header class="hero-banner rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--primary)] px-6 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div>
        <div class="hero-tag flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[var(--primary)]">
          <span>AEROLAB</span><span>•</span><span>${d.year} YEAR IN SPORT</span>
        </div>
        <h1 class="text-2xl sm:text-3xl font-extrabold tracking-tight mt-1">Your ${d.year} Running Wrapped</h1>
        <p class="hero-muted text-xs sm:text-sm text-[var(--muted-foreground)] mt-0.5">
          ${fmtDateShort(d.firstDate)} – ${fmtDateShort(d.lastDate)}, ${d.year} • ${d.totalRuns} runs • ${d.totalKm.toFixed(1)} km • ${d.totalHours.toFixed(1)} hours
        </p>
      </div>
      <div class="text-left sm:text-right">
        <div class="hero-muted text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Athlete Profile</div>
        <div class="text-sm font-bold tabular-nums mt-0.5">LT1 ${d.profile.lt1_hr || '—'} bpm • LT2 ${d.profile.lt2_hr || '—'} bpm • Max ${d.profile.max_hr || d.maxHrSeen} bpm</div>
      </div>
    </header>

    <section data-poster="totals" class="poster-card rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--primary)] p-5 sm:p-6 space-y-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Poster 01 • Volume & Effort</span>
          <h2 class="text-xl sm:text-2xl font-bold mt-1">${d.totalKm.toFixed(1)} km in Motion</h2>
          <p class="text-xs text-[var(--muted-foreground)] mt-1">${(d.goalKm - d.totalKm).toFixed(1)} km from ${d.goalKm.toLocaleString()} km milestone</p>
        </div>
        <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--primary)]/15 text-[var(--primary)] tabular-nums">
          ${d.goalPct.toFixed(1)}% of ${d.goalKm.toLocaleString()} km
        </span>
      </div>
      <div class="space-y-1.5">
        <div class="w-full h-3 rounded-full bg-[var(--background)] border border-[var(--border)] overflow-hidden">
          <div class="h-full rounded-full" style="width: ${d.goalPct.toFixed(2)}%; background-color: var(--primary);"></div>
        </div>
        <div class="flex justify-between text-xs text-[var(--muted-foreground)] tabular-nums">
          <span>0 km</span><span>${d.totalKm.toFixed(1)} km completed</span><span>${d.goalKm.toLocaleString()} km</span>
        </div>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Total Runs</div>
          <div class="text-2xl sm:text-3xl font-bold tabular-nums mt-1">${d.totalRuns}</div>
          <div class="text-xs text-[var(--muted-foreground)] mt-1">${d.outdoorCnt} outdoor • ${d.treadmillCnt} treadmill</div>
        </div>
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Moving Time</div>
          <div class="text-2xl sm:text-3xl font-bold tabular-nums mt-1">${d.totalHours.toFixed(1)} <span class="text-base font-medium">hrs</span></div>
          <div class="text-xs text-[var(--muted-foreground)] mt-1">${(d.totalHours / 24).toFixed(1)} full days running</div>
        </div>
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Elevation Gain</div>
          <div class="text-2xl sm:text-3xl font-bold tabular-nums mt-1">${Math.round(d.totalElev).toLocaleString()} <span class="text-base font-medium">m</span></div>
          <div class="text-xs text-[var(--muted-foreground)] mt-1">~${Math.round((d.totalElev / 8848) * 100)}% of Mt. Everest</div>
        </div>
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Energy Burned</div>
          <div class="text-2xl sm:text-3xl font-bold tabular-nums mt-1">${(d.totalKcal / 1000).toFixed(1)}k <span class="text-base font-medium">kcal</span></div>
          <div class="text-xs text-[var(--muted-foreground)] mt-1">~${Math.round(d.totalKcal / 600)} bowls of ramen</div>
        </div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--border)] text-xs">
        <div><span class="text-[var(--muted-foreground)]">Marathon Equivalents:</span> <span class="font-semibold tabular-nums">${(d.totalKm / 42.195).toFixed(1)} marathons</span></div>
        <div><span class="text-[var(--muted-foreground)]">Average Run:</span> <span class="font-semibold tabular-nums">${(d.totalKm / d.totalRuns).toFixed(1)} km • ${d.avgPace}</span></div>
        <div><span class="text-[var(--muted-foreground)]">Training Load:</span> <span class="font-semibold tabular-nums">${Math.round(d.totalLoad).toLocaleString()} total load</span></div>
      </div>
    </section>

    <section data-poster="heatmap" class="poster-card rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--chart-2)] p-5 sm:p-6 space-y-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Poster 02 • Consistency & Rhythm</span>
          <h2 class="text-xl sm:text-2xl font-bold mt-1">${d.activeDays} Active Days Out of ${d.totalSpanDays}</h2>
          <p class="text-xs text-[var(--muted-foreground)] mt-1">You ran on ${((d.activeDays / d.totalSpanDays) * 100).toFixed(1)}% of tracked days in ${d.year}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--background)] border border-[var(--border)] tabular-nums">Longest Streak: ${d.maxStreak} days</span>
          <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--background)] border border-[var(--border)] tabular-nums">Peak Week: ${d.peakWeek ? `${d.peakWeek.km} km` : '—'}</span>
        </div>
      </div>
      <div class="space-y-2">
        <div class="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
          <span>${d.year} Daily Mileage Heatmap</span>
          <span class="font-mono text-[var(--foreground)]">${d.activeDays} active days • ${d.restDays} rest days</span>
        </div>
        <div class="w-full overflow-x-auto pb-1"><div id="heatmap-container" class="w-full"></div></div>
        <div class="flex items-center justify-end gap-1.5 text-xs text-[var(--muted-foreground)]">
          <span>Rest</span>
          <span class="w-3 h-3 rounded-sm bg-[var(--background)] border border-[var(--border)] inline-block"></span>
          <span class="w-3 h-3 rounded-sm inline-block" style="background: color-mix(in srgb, var(--primary) 28%, transparent)"></span>
          <span class="w-3 h-3 rounded-sm inline-block" style="background: color-mix(in srgb, var(--primary) 52%, transparent)"></span>
          <span class="w-3 h-3 rounded-sm inline-block" style="background: color-mix(in srgb, var(--primary) 78%, transparent)"></span>
          <span class="w-3 h-3 rounded-sm bg-[var(--primary)] inline-block"></span>
          <span>20+ km</span>
        </div>
      </div>
      <div class="space-y-2 pt-3 border-t border-[var(--border)]">
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold">Monthly Distance (km)</span>
          <span class="text-[var(--muted-foreground)]">Peak Month: ${d.peakMonth.m} (${d.peakMonth.km.toFixed(1)} km • ${d.peakMonth.cnt} runs)</span>
        </div>
        <div id="monthly-bars" class="grid grid-cols-12 gap-1.5 sm:gap-2 items-end h-40 pt-6"></div>
      </div>
    </section>
    </div>

    <div class="pdf-page page-break space-y-4">
    <section data-poster="engine" class="poster-card rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--chart-1)] p-5 sm:p-6 space-y-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Poster 03 • Engine & Zones</span>
          <h2 class="text-xl sm:text-2xl font-bold mt-1">${aerobicPct}% Pure Aerobic Base</h2>
          <p class="text-xs text-[var(--muted-foreground)] mt-1">${aerobicHrs.toFixed(1)} hours in Zones 1 & 2</p>
        </div>
        <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--background)] border border-[var(--border)] tabular-nums">Avg HR: ${d.avgHr} bpm • Max: ${d.maxHrSeen} bpm</span>
      </div>
      <div class="space-y-2">
        <div class="w-full h-7 rounded-xl overflow-hidden flex border border-[var(--border)]">
          ${zPcts.map((p, i) => `<div style="width: ${p}%; background: var(--chart-${i + 1});"></div>`).join('')}
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs pt-1">
          ${zNames.map((n, i) => `
            <div class="rounded-lg bg-[var(--background)] border border-[var(--border)] p-2.5">
              <div class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full" style="background: var(--chart-${i + 1})"></span><span class="font-semibold">${n}</span></div>
              <div class="tabular-nums mt-1 font-bold">${d.z[i].toFixed(1)} hrs <span class="font-normal text-[var(--muted-foreground)]">(${zPcts[i]}%)</span></div>
            </div>`).join('')}
        </div>
      </div>
      <div class="space-y-2.5 pt-3 border-t border-[var(--border)]">
        <div class="text-xs font-semibold">Distance by Workout Type</div>
        <div id="run-types-list" class="space-y-2"></div>
      </div>
    </section>

    <section data-poster="glowup" class="poster-card rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--success)] p-5 sm:p-6 space-y-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Poster 04 • Fitness Transformation</span>
          <h2 class="text-xl sm:text-2xl font-bold mt-1">${d.glowUp.title}</h2>
          <p class="text-xs text-[var(--muted-foreground)] mt-1">${d.glowUp.subtitle}</p>
        </div>
        <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--success)]/15 text-[var(--success)] tabular-nums">${d.glowUp.badge}</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Average Pace</div>
          <div class="flex items-baseline gap-2 mt-1">
            <span class="text-sm line-through text-[var(--muted-foreground)] tabular-nums">${d.glowUp.paceOld}</span>
            <span class="text-xl font-bold text-[var(--primary)] tabular-nums">${d.glowUp.paceNew}</span>
          </div>
          <div class="text-xs text-[var(--success)] mt-1">${d.glowUp.paceDelta}</div>
        </div>
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Average Heart Rate</div>
          <div class="flex items-baseline gap-2 mt-1">
            <span class="text-sm line-through text-[var(--muted-foreground)] tabular-nums">${d.glowUp.hrOld}</span>
            <span class="text-xl font-bold text-[var(--foreground)] tabular-nums">${d.glowUp.hrNew}</span>
          </div>
          <div class="text-xs text-[var(--success)] mt-1">${d.glowUp.hrDelta}</div>
        </div>
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4">
          <div class="text-xs text-[var(--muted-foreground)]">Efficiency Factor</div>
          <div class="flex items-baseline gap-2 mt-1">
            <span class="text-sm line-through text-[var(--muted-foreground)] tabular-nums">${d.glowUp.efOld}</span>
            <span class="text-xl font-bold text-[var(--primary)] tabular-nums">${d.glowUp.efNew}</span>
          </div>
          <div class="text-xs text-[var(--success)] mt-1">${d.glowUp.efDelta}</div>
        </div>
      </div>
      <div class="space-y-2 pt-2 border-t border-[var(--border)]">
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold">${d.glowUp.chartTitle}</span>
          <span class="text-[var(--muted-foreground)]">Peak: ${peakEf.v.toFixed(3)} in ${peakEf.l}</span>
        </div>
        <div id="ef-chart" class="w-full overflow-x-auto"></div>
      </div>
    </section>
    </div>

    <div class="pdf-page space-y-4">
    <section data-poster="races" class="poster-card rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--chart-4)] p-5 sm:p-6 space-y-5">
      <div>
        <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Poster 05 • Milestones & Races</span>
        <h2 class="text-xl sm:text-2xl font-bold mt-1">Speed & Endurance Highlights of ${d.year}</h2>
        <p class="text-xs text-[var(--muted-foreground)] mt-1">${d.racesCount} race effort(s) • Longest run: ${(d.longestRun.distance_meters / 1000).toFixed(2)} km on ${longDate}</p>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Speed Highlight • ${speedDate}</span>
            <span class="text-xs text-[var(--muted-foreground)]">${escHtml(d.speedPick.name || 'Fastest Run')}</span>
          </div>
          <div class="text-2xl sm:text-3xl font-bold tabular-nums">${speedTitle}</div>
          <div class="text-xs text-[var(--muted-foreground)] tabular-nums">${speedSub}</div>
        </div>
        <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-4 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Endurance Highlight • ${longDate}</span>
            <span class="text-xs text-[var(--muted-foreground)]">${escHtml(d.longestRun.name || d.longestRun.rtype)}</span>
          </div>
          <div class="text-2xl sm:text-3xl font-bold tabular-nums">${longTitle}</div>
          <div class="text-xs text-[var(--muted-foreground)] tabular-nums">${longSub}</div>
        </div>
      </div>
      <div class="space-y-2 pt-2 border-t border-[var(--border)]">
        <div class="text-xs font-semibold">Top 5 Longest Runs of ${d.year}</div>
        <div class="overflow-x-auto">
          <table class="w-full text-xs text-left">
            <thead class="text-[var(--muted-foreground)] border-b border-[var(--border)]">
              <tr><th class="py-2 pr-3 font-medium">Date</th><th class="py-2 pr-3 font-medium">Workout</th><th class="py-2 pr-3 font-medium text-right">Distance</th><th class="py-2 font-medium text-right">Duration</th></tr>
            </thead>
            <tbody class="divide-y divide-[var(--border)] tabular-nums">${top5Rows}</tbody>
          </table>
        </div>
      </div>
    </section>

    <section data-poster="dna" class="poster-card rounded-2xl bg-[var(--card)] border border-[var(--border)] border-t-4 border-t-[var(--chart-6)] p-5 sm:p-6 space-y-5">
      <div>
        <span class="text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">Poster 06 • Runner DNA</span>
        <h2 class="text-xl sm:text-2xl font-bold mt-1">Peak Hour ${d.peakHour[0]}:00 & ${d.peakDow[0]} Long-Hauler</h2>
        <p class="text-xs text-[var(--muted-foreground)] mt-1">${d.eveningPct}% of runs start at 18:00–19:59 • ${d.peakDow[0]} leads with ${d.peakDow[1].toFixed(1)} km (${((d.peakDow[1] / d.totalKm) * 100).toFixed(1)}%)</p>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div class="space-y-2">
          <div class="text-xs font-semibold">Distance by Day of Week (km)</div>
          <div id="dow-bars" class="space-y-2"></div>
        </div>
        <div class="space-y-4">
          <div class="space-y-2">
            <div class="text-xs font-semibold">Start Time Distribution (Peak: ${d.peakHour[0]}:00 • ${d.peakHour[1]} runs)</div>
            <div id="hour-bars" class="flex items-end gap-1 h-28 pt-4"></div>
          </div>
          <div class="rounded-xl bg-[var(--background)] border border-[var(--border)] p-3.5 text-xs space-y-1">
            <div class="font-semibold">Heat-Adapted Engine</div>
            <div class="text-[var(--muted-foreground)]">
              ${d.avgTemp != null
                ? `${d.outdoorTempCnt} outdoor runs averaged <span class="text-[var(--foreground)] font-semibold">${d.avgTemp.toFixed(1)} °C</span> on-watch sensor temp (peaking at <span class="text-[var(--foreground)] font-semibold">${d.maxTemp.toFixed(1)} °C</span>).`
                : 'On-watch temperature sensor data unavailable for this period.'}
            </div>
          </div>
        </div>
      </div>
    </section>
    </div>

  </div>

  <script>
    const dailyData = ${JSON.stringify(d.dailyData)};
    const kmMap = Object.fromEntries(dailyData.map(x => [x.d, x.km]));
    const start = new Date(${Number(d.year)}, 0, 1);
    const end = new Date(${Number(d.year)}, 11, 31);
    const padStart = (start.getDay() + 6) % 7;
    const cell = 11, gap = 2, step = cell + gap;
    const cells = [], monthLabels = [], seenMonths = new Set();
    const monthsShort = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    for (let dt = new Date(start), idx = 0; dt <= end; dt.setDate(dt.getDate() + 1), idx++) {
      const ti = idx + padStart, col = Math.floor(ti / 7), row = ti % 7;
      const iso = dt.getFullYear() + '-' + String(dt.getMonth()+1).padStart(2,'0') + '-' + String(dt.getDate()).padStart(2,'0');
      const km = kmMap[iso] || 0;
      const mk = dt.getMonth();
      if (!seenMonths.has(mk) && row === 0) { seenMonths.add(mk); monthLabels.push({ col, label: monthsShort[mk] }); }
      else if (idx === 0) { seenMonths.add(0); monthLabels.push({ col: 0, label: 'Jan' }); }
      let fill = 'var(--background)';
      if (km > 0 && km < 8) fill = 'color-mix(in srgb, var(--primary) 28%, transparent)';
      else if (km >= 8 && km < 14) fill = 'color-mix(in srgb, var(--primary) 52%, transparent)';
      else if (km >= 14 && km < 20) fill = 'color-mix(in srgb, var(--primary) 78%, transparent)';
      else if (km >= 20) fill = 'var(--primary)';
      cells.push(\`<rect x="\${col*step}" y="\${16 + row*step}" width="\${cell}" height="\${cell}" rx="2" fill="\${fill}" stroke="var(--border)" stroke-width="0.6"/>\`);
    }
    const totalCols = Math.ceil(((end - start)/86400000 + 1 + padStart) / 7);
    const svgW = totalCols * step + 4, svgH = 16 + 7 * step + 4;
    const labelsSvg = monthLabels.map(m => \`<text x="\${m.col*step}" y="11" font-size="12" fill="var(--muted-foreground)">\${m.label}</text>\`).join('');
    document.getElementById('heatmap-container').innerHTML = \`<svg class="w-full h-auto" viewBox="0 0 \${svgW} \${svgH}">\${labelsSvg}\${cells.join('')}</svg>\`;

    const monthly = ${JSON.stringify(d.monthly)};
    const maxM = Math.max(1, ...monthly.map(x => x.km));
    document.getElementById('monthly-bars').innerHTML = monthly.map(x => {
      const pct = x.km > 0 ? Math.max(8, Math.round((x.km / maxM) * 100)) : 2;
      const isPeak = x.m === ${JSON.stringify(d.peakMonth.m)};
      return \`<div class="flex flex-col items-center h-full justify-end gap-1">
        <span class="text-xs tabular-nums text-[var(--muted-foreground)]">\${Math.round(x.km)}</span>
        <div class="w-full rounded-t-md \${isPeak ? 'bg-[var(--primary)]' : 'bg-[var(--chart-2)]'}" style="height: \${pct}%"></div>
        <span class="text-xs text-[var(--muted-foreground)]">\${x.m}</span>
      </div>\`;
    }).join('');

    const runTypes = ${JSON.stringify(d.runTypes)};
    const maxRt = Math.max(1, ...runTypes.map(r => r.km));
    document.getElementById('run-types-list').innerHTML = runTypes.map(r => {
      const w = (r.km / maxRt * 100).toFixed(1);
      return \`<div class="grid grid-cols-12 items-center gap-2 text-xs">
        <div class="col-span-4 sm:col-span-3 truncate font-medium">\${r.name} <span class="text-[var(--muted-foreground)]">(\${r.cnt})</span></div>
        <div class="col-span-5 sm:col-span-7 h-3 rounded-full bg-[var(--background)] border border-[var(--border)] overflow-hidden">
          <div class="h-full rounded-full" style="width: \${w}%; background: \${r.color}"></div>
        </div>
        <div class="col-span-3 sm:col-span-2 text-right tabular-nums font-semibold">\${r.km.toFixed(1)} km</div>
      </div>\`;
    }).join('');

    const efData = ${JSON.stringify(d.efSeries)};
    const cw = 680, ch = 170, padL = 42, padR = 20, padT = 18, padB = 28;
    const minV = Math.floor(Math.min(...efData.map(x => x.v)) * 20) / 20 - 0.03;
    const maxV = Math.ceil(Math.max(...efData.map(x => x.v)) * 20) / 20 + 0.03;
    const pts = efData.map((pt, i) => ({
      x: padL + (efData.length > 1 ? i / (efData.length - 1) : 0.5) * (cw - padL - padR),
      y: padT + (1 - (pt.v - minV) / (maxV - minV)) * (ch - padT - padB),
      ...pt
    }));
    const pathD = pts.map((p, i) => (i === 0 ? \`M \${p.x} \${p.y}\` : \`L \${p.x} \${p.y}\`)).join(' ');
    const areaD = \`\${pathD} L \${pts[pts.length-1].x} \${ch - padB} L \${pts[0].x} \${ch - padB} Z\`;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map(t => minV + t * (maxV - minV));
    const gridLines = ticks.map(v => {
      const y = padT + (1 - (v - minV) / (maxV - minV)) * (ch - padT - padB);
      return \`<line x1="\${padL}" y1="\${y}" x2="\${cw - padR}" y2="\${y}" stroke="var(--border)" stroke-dasharray="3 3" />
              <text x="\${padL - 6}" y="\${y + 4}" text-anchor="end" font-size="12" fill="var(--muted-foreground)">\${v.toFixed(2)}</text>\`;
    }).join('');
    const xLabels = pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 6)) === 0 || i === pts.length - 1)
      .map(p => \`<text x="\${p.x}" y="\${ch - 6}" text-anchor="middle" font-size="12" fill="var(--muted-foreground)">\${p.l}</text>\`).join('');
    const dots = pts.map(p => \`<circle cx="\${p.x}" cy="\${p.y}" r="3.5" fill="var(--primary)"/>\`).join('');
    document.getElementById('ef-chart').innerHTML = \`<svg class="w-full h-auto" viewBox="0 0 \${cw} \${ch}">\${gridLines}<path d="\${areaD}" fill="color-mix(in srgb, var(--primary) 16%, transparent)" /><path d="\${pathD}" fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linejoin="round" />\${dots}\${xLabels}</svg>\`;

    const dow = ${JSON.stringify(d.dow)};
    const maxDow = Math.max(1, ...dow.map(x => x.km));
    document.getElementById('dow-bars').innerHTML = dow.map(x => {
      const w = (x.km / maxDow * 100).toFixed(1);
      const isPeak = x.d === ${JSON.stringify(d.peakDow[0])};
      return \`<div class="grid grid-cols-12 items-center gap-2 text-xs">
        <div class="col-span-2 font-medium">\${x.d}</div>
        <div class="col-span-7 h-3 rounded-full bg-[var(--background)] border border-[var(--border)] overflow-hidden">
          <div class="h-full rounded-full \${isPeak ? 'bg-[var(--primary)]' : 'bg-[var(--chart-1)]'}" style="width: \${w}%"></div>
        </div>
        <div class="col-span-3 text-right tabular-nums">\${x.km.toFixed(0)} km</div>
      </div>\`;
    }).join('');

    const hours = ${JSON.stringify(d.hours)};
    const maxH = Math.max(1, ...hours.map(x => x.c));
    document.getElementById('hour-bars').innerHTML = hours.map(x => {
      const pct = Math.max(6, Math.round((x.c / maxH) * 100));
      const isPeak = x.h === ${JSON.stringify(d.peakHour[0])};
      return \`<div class="flex-1 flex flex-col items-center h-full justify-end gap-1">
        <div class="w-full rounded-t \${isPeak ? 'bg-[var(--primary)]' : 'bg-[var(--chart-3)]'}" style="height: \${pct}%"></div>
        <span class="text-xs text-[var(--muted-foreground)] tabular-nums">\${x.h}</span>
      </div>\`;
    }).join('');
  </script>
</body>
</html>`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dbPath = resolveDbPath(args.db);
  const db = new Database(dbPath, { readonly: true });
  const data = computeYearData(db, args.year);
  db.close();

  fs.mkdirSync(args.outDir, { recursive: true });
  const htmlPath = path.resolve(args.outDir, `year-in-sport-${args.year}.html`);
  const pdfPath = path.resolve(args.outDir, `year-in-sport-${args.year}.pdf`);
  fs.writeFileSync(htmlPath, renderHtml(data), 'utf8');

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`file:///${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'networkidle' });
  await page.addStyleTag({
    content: ':root { --background: #1d2432; --card: #151a24; --border: #2a3346; --foreground: #f8fafc; --muted-foreground: #94a3b8; --primary: #fc4c02; --primary-foreground: #ffffff; --success: #22c55e; --chart-1: #38bdf8; --chart-2: #22c55e; --chart-3: #eab308; --chart-4: #fb923c; --chart-5: #ef4444; --chart-6: #a855f7; }'
  });
  await page.pdf({ path: pdfPath, format: 'A4', printBackground: true, margin: { top: 0, bottom: 0, left: 0, right: 0 } });
  await browser.close();

  console.log(`Generated ${htmlPath}`);
  console.log(`Generated ${pdfPath}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
