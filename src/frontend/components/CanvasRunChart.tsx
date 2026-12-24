import React, { useRef, useEffect, useState } from 'react';
import { useTranslation } from '../i18n/LanguageContext.js';
import { formatDuration } from '../utils/formatters.js';

interface RecordPoint {
  elapsed_seconds: number;
  heart_rate: number | null;
  speed_mps: number | null;
  speedMps?: number | null;
  altitude_m: number | null;
  distance_m: number | null;
  cadence: number | null;
}

interface CanvasRunChartProps {
  records: RecordPoint[];
  theme?: 'dark' | 'light';
}

function recordPosition(records: RecordPoint[], index: number): number {
  if (records.length < 2) return 0.5;
  const start = records[0].elapsed_seconds;
  const duration = records[records.length - 1].elapsed_seconds - start;
  return duration > 0
    ? (records[index].elapsed_seconds - start) / duration
    : index / (records.length - 1);
}

export const CanvasRunChart: React.FC<CanvasRunChartProps> = ({ records, theme = 'dark' }) => {
  const { t, format } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayHasContentRef = useRef(false);
  const chartBoundsRef = useRef<{
    width: number;
    height: number;
    padding: { top: number; right: number; bottom: number; left: number };
    chartW: number;
    chartH: number;
    minHr: number;
    maxHr: number;
    minPace: number;
    maxPace: number;
  } | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const [hoverData, setHoverData] = useState<{
    index: number;
    timeSec: number;
    hr: number | null;
    paceStr: string;
    alt: number | null;
    distKm: string;
  } | null>(null);

  const displayRecords = records;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrapper = canvas?.parentElement;
    if (!wrapper || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setLayoutTick(tick => tick + 1));
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const observer = new MutationObserver(() => setLayoutTick(tick => tick + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-font-size'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || displayRecords.length === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;
    const isLight = theme === 'light';
    const rootFontSize = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
    const fontScale = rootFontSize / 16;

    ctx.clearRect(0, 0, width, height);

    // Find min and max for HR and Pace
    let minHr = 300, maxHr = 0;
    let minPace = 999, maxPace = 0; // in sec/km
    let minAlt = 9999, maxAlt = -9999;

    for (const r of displayRecords) {
      if (r.heart_rate && r.heart_rate > 50) {
        if (r.heart_rate < minHr) minHr = r.heart_rate;
        if (r.heart_rate > maxHr) maxHr = r.heart_rate;
      }
      const spd = r.speed_mps ?? r.speedMps;
      if (spd && spd > 1.0) {
        const paceSec = 1000 / spd;
        if (paceSec >= 180 && paceSec <= 600) { // filter out extreme spikes
          if (paceSec < minPace) minPace = paceSec;
          if (paceSec > maxPace) maxPace = paceSec;
        }
      }
      if (r.altitude_m !== null) {
        if (r.altitude_m < minAlt) minAlt = r.altitude_m;
        if (r.altitude_m > maxAlt) maxAlt = r.altitude_m;
      }
    }

    if (minHr === 300) { minHr = 100; maxHr = 170; }
    if (minPace === 999) { minPace = 240; maxPace = 360; }
    if (minAlt === 9999) { minAlt = 0; maxAlt = 50; }

    const padding = { top: 20, right: 64, bottom: 30, left: 40 };
    const chartW = width - padding.left - padding.right;
    const chartH = height - padding.top - padding.bottom;
    chartBoundsRef.current = { width, height, padding, chartW, chartH, minHr, maxHr, minPace, maxPace };

    // Draw Grid Lines
    ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padding.top + (chartH / 4) * i;
      ctx.beginPath();
      ctx.moveTo(padding.left, y);
      ctx.lineTo(width - padding.right, y);
      ctx.stroke();

      // Pace labels on left axis – drawn inside left-side padding, left-aligned
      const paceSecVal = Math.round(minPace + ((maxPace - minPace) / 4) * i);
      const paceMin = Math.floor(paceSecVal / 60);
      const paceSec = String(paceSecVal % 60).padStart(2, '0');
      ctx.fillStyle = isLight ? '#0369a1' : '#06b6d4';
      ctx.font = `${10 * fontScale}px Inter, sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText(`${paceMin}:${paceSec}`, 2, y + 3);

      // HR labels on right axis – drawn inside right-side padding, right-aligned to edge
      const hrVal = Math.round(maxHr - ((maxHr - minHr) / 4) * i);
      ctx.fillStyle = isLight ? '#b45309' : '#f59e0b';
      ctx.font = `${10 * fontScale}px Inter, sans-serif`;
      ctx.textAlign = 'right';
      ctx.fillText(`${hrVal}`, width - 2, y + 3);
    }

    // Draw Altitude Background Fill (Subtle mountain silhouette)
    if (maxAlt > minAlt) {
      ctx.beginPath();
      ctx.fillStyle = isLight ? 'rgba(148, 163, 184, 0.18)' : 'rgba(148, 163, 184, 0.08)';
      let startedAlt = false;
      for (let i = 0; i < displayRecords.length; i++) {
        const r = displayRecords[i];
        if (r.altitude_m !== null) {
          const x = padding.left + recordPosition(displayRecords, i) * chartW;
          const y = height - padding.bottom - ((r.altitude_m - minAlt) / (maxAlt - minAlt)) * (chartH * 0.45);
          if (!startedAlt) {
            ctx.moveTo(x, height - padding.bottom);
            ctx.lineTo(x, y);
            startedAlt = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      }
      ctx.lineTo(width - padding.right, height - padding.bottom);
      ctx.closePath();
      ctx.fill();
    }

    // Draw HR Line (Amber)
    ctx.beginPath();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isLight ? '#b45309' : '#f59e0b';
    let startedHr = false;
    for (let i = 0; i < displayRecords.length; i++) {
      const r = displayRecords[i];
      if (r.heart_rate && r.heart_rate > 50) {
        const x = padding.left + recordPosition(displayRecords, i) * chartW;
        const y = height - padding.bottom - ((r.heart_rate - minHr) / (maxHr - minHr || 1)) * chartH;
        if (!startedHr) {
          ctx.moveTo(x, y);
          startedHr = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    }
    ctx.stroke();

    // Draw Pace Line (Cyan / Blue)
    ctx.beginPath();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isLight ? '#0369a1' : '#06b6d4';
    let startedPace = false;
    for (let i = 0; i < displayRecords.length; i++) {
      const r = displayRecords[i];
      const spd = r.speed_mps ?? r.speedMps;
      if (spd && spd > 1.0) {
        const paceSec = Math.max(minPace, Math.min(maxPace, 1000 / spd));
        const x = padding.left + recordPosition(displayRecords, i) * chartW;
        // Inverted: minPace (fastest) at top, maxPace (slowest) at bottom
        const yNorm = 1 - (paceSec - minPace) / (maxPace - minPace || 1);
        const y = height - padding.bottom - yNorm * chartH;
        if (!startedPace) {
          ctx.moveTo(x, y);
          startedPace = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    }
    ctx.stroke();
  }, [displayRecords, theme, layoutTick]);

  const hoverIndex = hoverData?.index ?? null;

  useEffect(() => {
    const overlay = overlayCanvasRef.current;
    const bounds = chartBoundsRef.current;
    if (!overlay || !bounds) return;
    if (hoverIndex == null && !overlayHasContentRef.current) return;
    const ctx = overlay.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(bounds.width * dpr);
    const targetH = Math.round(bounds.height * dpr);
    if (overlay.width !== targetW || overlay.height !== targetH) {
      overlay.width = targetW;
      overlay.height = targetH;
    }
    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else {
      ctx.scale(dpr, dpr);
    }
    ctx.clearRect(0, 0, bounds.width, bounds.height);

    if (hoverIndex == null || !displayRecords[hoverIndex]) {
      overlayHasContentRef.current = false;
      return;
    }
    overlayHasContentRef.current = true;
    const { height, padding, chartW, chartH, minHr, maxHr, minPace, maxPace } = bounds;
    const isLight = theme === 'light';
    const selectedRecord = displayRecords[hoverIndex];
    const x = padding.left + recordPosition(displayRecords, hoverIndex) * chartW;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.55)' : 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1;
    ctx.moveTo(x, padding.top);
    ctx.lineTo(x, height - padding.bottom);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawSelectedPoint = (y: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isLight ? '#ffffff' : '#0f172a';
      ctx.stroke();
    };

    if (selectedRecord.heart_rate && selectedRecord.heart_rate > 50) {
      const y = height - padding.bottom - ((selectedRecord.heart_rate - minHr) / (maxHr - minHr || 1)) * chartH;
      drawSelectedPoint(y, isLight ? '#b45309' : '#f59e0b');
    }
    const selectedSpeed = selectedRecord.speed_mps ?? selectedRecord.speedMps;
    if (selectedSpeed && selectedSpeed > 1.0) {
      const paceSec = Math.max(minPace, Math.min(maxPace, 1000 / selectedSpeed));
      const yNorm = 1 - (paceSec - minPace) / (maxPace - minPace || 1);
      const y = height - padding.bottom - yNorm * chartH;
      drawSelectedPoint(y, isLight ? '#0369a1' : '#06b6d4');
    }
    ctx.restore();
  }, [displayRecords, theme, layoutTick, hoverIndex]);

  const getReadout = (index: number) => {
    const r = displayRecords[index];
    if (!r) return null;
    let paceStr = '—';
    const spd = r.speed_mps ?? r.speedMps;
    if (spd && spd > 1.0) {
      const sec = Math.round(1000 / spd);
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      paceStr = `${m}:${String(s).padStart(2, '0')}/km`;
    }

    return {
      index,
      timeSec: r.elapsed_seconds,
      hr: r.heart_rate,
      paceStr,
      alt: r.altitude_m,
      distKm: ((r.distance_m ?? 0) / 1000).toFixed(2)
    };
  };

  const formatElapsed = (timeSec: number) => formatDuration(timeSec);

  const handleChartPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (displayRecords.length < 2) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const plotLeft = 40;
    const plotRight = 64;
    const plotWidth = rect.width - plotLeft - plotRight;
    const x = event.clientX - rect.left - plotLeft;
    if (plotWidth <= 0) return;
    const fraction = Math.max(0, Math.min(1, x / plotWidth));
    const start = displayRecords[0].elapsed_seconds;
    const duration = displayRecords[displayRecords.length - 1].elapsed_seconds - start;
    let index = Math.round(fraction * (displayRecords.length - 1));
    if (duration > 0) {
      const elapsed = start + fraction * duration;
      let low = 0;
      let high = displayRecords.length - 1;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (displayRecords[middle].elapsed_seconds < elapsed) low = middle + 1;
        else high = middle;
      }
      index = low;
      if (index > 0 && elapsed - displayRecords[index - 1].elapsed_seconds <= displayRecords[index].elapsed_seconds - elapsed) index--;
    }
    setHoverData(prev => (prev?.index === index ? prev : getReadout(index)));
  };

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      {/* Legend & Hover readout bar */}
      <div className="telemetry-chart-meta">
        <div className="telemetry-chart-legend">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: theme === 'light' ? '#0369a1' : '#06b6d4', fontWeight: 600 }}>
            <span style={{ width: 10, height: 3, background: theme === 'light' ? '#0369a1' : '#06b6d4', borderRadius: 2 }}></span>
            <span>{t.common.pace}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: theme === 'light' ? '#b45309' : '#f59e0b', fontWeight: 600 }}>
            <span style={{ width: 10, height: 3, background: theme === 'light' ? '#b45309' : '#f59e0b', borderRadius: 2 }}></span>
            <span>{t.common.heartRate}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-muted)' }}>
            <span style={{ width: 10, height: 8, background: 'rgba(148, 163, 184, 0.3)', borderRadius: 1 }}></span>
            <span>{t.browse.telemetryChartElevation}</span>
          </div>
        </div>

        <div className="telemetry-chart-readout-slot">
          {hoverData && (
            <div className="telemetry-chart-readout" role="status" aria-live="polite">
              <span>{format(t.browse.telemetrySamplePosition, { current: hoverData.index + 1, total: displayRecords.length })} · {formatElapsed(hoverData.timeSec)}</span>
              <span>{t.common.distance}: <b>{hoverData.distKm} {t.common.km}</b></span>
              <span>{t.common.pace}: <b>{hoverData.paceStr}</b></span>
              <span>{t.common.heartRate}: <b>{hoverData.hr ?? '—'} bpm</b></span>
              <span>{t.browse.telemetryChartAltitude}: <b>{hoverData.alt !== null ? `${Number(hoverData.alt.toFixed(1))} m` : '—'}</b></span>
            </div>
          )}
        </div>
      </div>

      <div className="chart-canvas-wrapper" style={{ position: 'relative' }}>
        <canvas
          ref={canvasRef}
          style={{ width: '100%', height: '100%', display: 'block' }}
          onPointerMove={handleChartPointerMove}
          onPointerLeave={() => setHoverData(null)}
        />
        <canvas
          ref={overlayCanvasRef}
          aria-hidden="true"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', display: 'block' }}
        />
      </div>
      {displayRecords.length > 1 && (
        <label className="telemetry-chart-sample-control">
          <span>{t.browse.telemetrySampleSelector}</span>
          <input
            type="range"
            min={0}
            max={displayRecords.length - 1}
            value={hoverData?.index ?? 0}
            aria-label={t.browse.telemetrySampleSelector}
            onFocus={() => setHoverData(getReadout(0))}
            onChange={event => setHoverData(getReadout(Number(event.currentTarget.value)))}
          />
        </label>
      )}
    </div>
  );
};
