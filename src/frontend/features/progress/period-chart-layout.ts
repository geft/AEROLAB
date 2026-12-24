import type { ProgressPeriodSummary } from '../../types/api.js';

export interface EfChartPoint {
  x: number;
  y: number;
  ef: number;
  period: string;
}

export interface PeriodChartLayout {
  maxDistance: number;
  minEf: number;
  maxEf: number;
  efSpan: number;
  isMobileChart: boolean;
  colWidth: number;
  paddingLeft: number;
  paddingRight: number;
  paddingTop: number;
  paddingBottom: number;
  chartWidth: number;
  chartHeight: number;
  innerWidth: number;
  innerHeight: number;
  getX: (idx: number) => number;
  getBarHeight: (distKm: number) => number;
  getY_EF: (ef: number) => number;
  efPoints: EfChartPoint[];
  efLinePath: string | null;
  efficiencyImprovementPct: string;
}

export function computePeriodChartLayout(
  periods: ProgressPeriodSummary[],
  viewportWidth: number
): PeriodChartLayout {
  const validDistances = periods.map(p => (Number.isFinite(p.totalDistanceKm) ? p.totalDistanceKm : 0));
  const maxDistance = validDistances.length > 0 ? Math.max(...validDistances, 10) : 10;
  const efValues = periods
    .map(p => p.avgEfficiencyFactor)
    .filter((ef): ef is number => typeof ef === 'number' && Number.isFinite(ef));
  const minEf = efValues.length > 0 ? Math.min(...efValues, 1.0) : 1.0;
  const maxEf = efValues.length > 0 ? Math.max(...efValues, 1.3) : 1.3;
  const efSpan = Math.max(0.1, maxEf - minEf);

  const isMobileChart = viewportWidth <= 768;
  const colWidth = isMobileChart ? 48 : periods.length > 12 ? 66 : periods.length > 6 ? 74 : 110;
  const paddingLeft = isMobileChart ? 115 : 55;
  const paddingRight = isMobileChart ? 42 : 55;
  const paddingTop = 25;
  const paddingBottom = 46;
  const chartWidth = Math.max(isMobileChart ? 360 : 840, periods.length * colWidth + paddingLeft + paddingRight);
  const chartHeight = 236;
  const innerWidth = Math.max(10, chartWidth - paddingLeft - paddingRight);
  const innerHeight = Math.max(10, chartHeight - paddingTop - paddingBottom);

  const getX = (idx: number) => {
    if (periods.length <= 1) return paddingLeft + innerWidth / 2;
    return paddingLeft + (idx / (periods.length - 1)) * innerWidth;
  };

  const getBarHeight = (distKm: number) => {
    const val = Number.isFinite(distKm) ? distKm : 0;
    return maxDistance > 0 ? (val / maxDistance) * innerHeight : 0;
  };

  const getY_EF = (ef: number) => {
    if (!Number.isFinite(ef) || efSpan <= 0) return paddingTop + innerHeight;
    const norm = (ef - minEf) / efSpan;
    return paddingTop + innerHeight - norm * innerHeight;
  };

  const efPoints: EfChartPoint[] = periods
    .map((p, idx) => {
      const hasEf = typeof p.avgEfficiencyFactor === 'number' && !isNaN(p.avgEfficiencyFactor);
      return {
        x: getX(idx),
        y: hasEf ? getY_EF(p.avgEfficiencyFactor!) : null,
        ef: hasEf ? p.avgEfficiencyFactor! : null,
        period: p.period
      };
    })
    .filter((pt): pt is EfChartPoint => pt.y !== null && typeof pt.ef === 'number');

  const efLinePath = efPoints.length > 0
    ? efPoints.reduce((acc, pt, idx) => (idx === 0 ? `M ${pt.x} ${pt.y}` : `${acc} L ${pt.x} ${pt.y}`), '')
    : null;

  const baselineEf = periods.length > 0 && periods[0]?.avgEfficiencyFactor ? periods[0].avgEfficiencyFactor : 0;
  const latestMonthEf = periods.length > 0 && periods[periods.length - 1]?.avgEfficiencyFactor
    ? periods[periods.length - 1].avgEfficiencyFactor!
    : baselineEf;
  const efficiencyImprovementPct = baselineEf > 0
    ? (((latestMonthEf - baselineEf) / baselineEf) * 100).toFixed(1)
    : '0';

  return {
    maxDistance,
    minEf,
    maxEf,
    efSpan,
    isMobileChart,
    colWidth,
    paddingLeft,
    paddingRight,
    paddingTop,
    paddingBottom,
    chartWidth,
    chartHeight,
    innerWidth,
    innerHeight,
    getX,
    getBarHeight,
    getY_EF,
    efPoints,
    efLinePath,
    efficiencyImprovementPct
  };
}
