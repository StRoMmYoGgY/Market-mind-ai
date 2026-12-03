import { Candle, MarketType, OrderBlockAnalysis } from '../types/market';
import { analyzeOrderBlocks } from './orderBlockEngine';
import { generateTechnicalSnapshot } from './technicalAnalysis';

export interface ScoringWeights {
  institutionalFlow: number; // default 25
  orderBlock: number;        // default 25
  marketStructure: number;   // default 20
  volumeConfirmation: number;// default 15
  sectorStrength: number;    // default 15
}

export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  institutionalFlow: 25,
  orderBlock: 25,
  marketStructure: 20,
  volumeConfirmation: 15,
  sectorStrength: 15,
};

export interface OfficialFiiDiiRecord {
  category: string; // e.g. 'FII/FPI' | 'DII'
  date: string;
  buyValueCr: number;
  sellValueCr: number;
  netValueCr: number;
}

export interface DerivedSectorFlow {
  symbol: string;
  name: string;
  market: string;
  sector: string;
  cmf20: number;
  relativeVolume: number;
  priceChangePct: number;
  compositeFlowScore: number;
  regime: 'Accumulation' | 'Distribution' | 'Neutral';
  latestPrice: number;
  latestVolume: number;
  dataOrigin: 'derived_ohlcv_estimate';
  dailySeries: Array<{ date: string; netFlowScore: number; buyVolumeRatio: number; close: number }>;
}

export interface InstitutionalScanItem {
  symbol: string;
  name: string;
  market: MarketType;
  exchange: string;
  sector: string;
  currency: string;
  price: number;
  changePercent: number;
  volume: number;
  relativeVolume: number;
  cmf20: number;
  rsi: number;
  provider: string;
  dataType: string;
  candles: Candle[];
  bias: 'Bullish' | 'Bearish' | 'Neutral';
  bullishScore: number;
  bearishScore: number;
  compositeScore: number;
  factorBreakdown: {
    institutionalFlow: number;
    orderBlock: number;
    marketStructure: number;
    volumeConfirmation: number;
    sectorStrength: number;
  };
  structureLabel: string;
  orderBlockAnalysis: OrderBlockAnalysis;
  entryZone: string;
  stopLoss: number;
  targets: [number, number];
  riskRewardRatio: number;
  conflictingSignals: string[];
  missingDataDisclosures: string[];
  rationale: string;
  timestamp: number;
}

export interface RawScanInstrument {
  symbol: string;
  name: string;
  market: MarketType;
  exchange: string;
  sector: string;
  currency: string;
  price: number;
  changePercent: number;
  volume: number;
  provider: string;
  dataType: string;
  candles: Candle[];
  timestamp: number;
}

function clamp(val: number, min: number = 0, max: number = 100): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Deterministic OHLCV Chaikin Money Flow (20 bars) & Relative Volume
 */
export function computeAssetFlowMetrics(candles: Candle[]): {
  cmf20: number;
  relativeVolume: number;
  obvBullish: boolean;
  hasValidVolume: boolean;
} {
  if (!candles || candles.length < 15) {
    return { cmf20: 0, relativeVolume: 1, obvBullish: false, hasValidVolume: false };
  }
  const hasValidVolume = candles.some((c) => (c.volume || 0) > 0);
  if (!hasValidVolume) {
    return { cmf20: 0, relativeVolume: 1, obvBullish: false, hasValidVolume: false };
  }

  const slice = candles.slice(-20);
  let cmfNum = 0;
  let cmfDen = 0;
  let obvDelta = 0;
  let volSum = 0;

  for (let i = 1; i < slice.length; i++) {
    const c = slice[i];
    const prev = slice[i - 1];
    const range = Math.max(c.high - c.low, 1e-6);
    const mfm = ((c.close - c.low) - (c.high - c.close)) / range;
    const v = c.volume || 0;
    cmfNum += mfm * v;
    cmfDen += v;
    volSum += v;
    if (c.close > prev.close) obvDelta += v;
    else if (c.close < prev.close) obvDelta -= v;
  }

  const cmf20 = cmfDen > 0 ? cmfNum / cmfDen : 0;
  const avgVol = volSum / Math.max(1, slice.length - 1);
  const lastVol = slice[slice.length - 1].volume || 0;
  const relativeVolume = avgVol > 0 ? lastVol / avgVol : 1;

  return {
    cmf20: Number(cmf20.toFixed(3)),
    relativeVolume: Number(relativeVolume.toFixed(2)),
    obvBullish: obvDelta > 0,
    hasValidVolume: true,
  };
}

/**
 * Scores a single instrument for both Bullish and Bearish institutional setups
 * using user-adjustable multi-factor weights. Never relies solely on volume spikes.
 */
export function scoreInstitutionalInstrument(
  raw: RawScanInstrument,
  sectorFlows: DerivedSectorFlow[],
  weights: ScoringWeights = DEFAULT_SCORING_WEIGHTS,
  timeframe: string = '1d'
): InstitutionalScanItem {
  const obAnalysis = analyzeOrderBlocks(raw.candles, raw.symbol, timeframe);
  const tech = generateTechnicalSnapshot(raw.candles);
  const flow = computeAssetFlowMetrics(raw.candles);

  const rsi = tech.rsi14 ?? 50;
  const price = raw.price;

  // Match sector proxy
  const matchedSector = sectorFlows.find(
    (s) =>
      s.market === raw.market &&
      (s.sector.toLowerCase().includes(raw.sector.toLowerCase().split(' ')[0]) ||
        raw.sector.toLowerCase().includes(s.sector.toLowerCase().split(' ')[0]))
  ) || sectorFlows.find((s) => s.market === raw.market);

  const sectorFlowScore = matchedSector ? matchedSector.compositeFlowScore : 0; // [-100, +100]

  // Sub-scores (0-100) for BULLISH and BEARISH independently
  // 1. Institutional Flow Estimate (CMF20 + OBV)
  const bullFlow = flow.hasValidVolume
    ? clamp(50 + flow.cmf20 * 140 + (flow.obvBullish ? 12 : -8))
    : clamp(50 + raw.changePercent * 3);
  const bearFlow = flow.hasValidVolume
    ? clamp(50 - flow.cmf20 * 140 + (!flow.obvBullish ? 12 : -8))
    : clamp(50 - raw.changePercent * 3);

  // 2. Order Block Confirmation & Proximity
  const nearBull = obAnalysis.nearestBullishOB;
  const nearBear = obAnalysis.nearestBearishOB;
  const bullDistPct = nearBull ? Math.abs(price - nearBull.midpoint) / Math.max(price, 1e-6) : 0.25;
  const bearDistPct = nearBear ? Math.abs(price - nearBear.midpoint) / Math.max(price, 1e-6) : 0.25;

  const bullOBScore = nearBull
    ? clamp(
        nearBull.confluenceScore * 0.7 +
          (nearBull.retestStatus === 'RETESTED_HOLDING' ? 20 : 8) +
          (bullDistPct < 0.03 ? 15 : bullDistPct < 0.06 ? 8 : 0)
      )
    : 25;

  const bearOBScore = nearBear
    ? clamp(
        nearBear.confluenceScore * 0.7 +
          (nearBear.retestStatus === 'RETESTED_HOLDING' ? 20 : 8) +
          (bearDistPct < 0.03 ? 15 : bearDistPct < 0.06 ? 8 : 0)
      )
    : 25;

  // 3. Market Structure (BOS/CHOCH + EMA stack + RSI momentum)
  let bullStruct = 45;
  let bearStruct = 45;
  if (obAnalysis.marketBias === 'Bullish') {
    bullStruct += 28;
    bearStruct -= 18;
  } else if (obAnalysis.marketBias === 'Bearish') {
    bearStruct += 28;
    bullStruct -= 18;
  }
  if (tech.trend === 'Strong Bullish') bullStruct += 20;
  else if (tech.trend === 'Bullish') bullStruct += 12;
  else if (tech.trend === 'Strong Bearish') bearStruct += 20;
  else if (tech.trend === 'Bearish') bearStruct += 12;

  if (rsi >= 50 && rsi <= 72) bullStruct += 8;
  if (rsi <= 50 && rsi >= 28) bearStruct += 8;
  bullStruct = clamp(bullStruct);
  bearStruct = clamp(bearStruct);

  // 4. Volume Confirmation (never dominates alone; confirms price direction)
  let bullVol = 45;
  let bearVol = 45;
  if (flow.hasValidVolume) {
    if (flow.relativeVolume >= 1.15 && raw.changePercent > 0) bullVol = clamp(65 + Math.min(35, (flow.relativeVolume - 1) * 35));
    else if (flow.relativeVolume >= 1.15 && raw.changePercent < 0) bearVol = clamp(65 + Math.min(35, (flow.relativeVolume - 1) * 35));
    else {
      bullVol = clamp(45 + flow.relativeVolume * 10);
      bearVol = clamp(45 + flow.relativeVolume * 10);
    }
  }

  // 5. Sector Strength
  const bullSector = clamp(50 + sectorFlowScore * 0.5);
  const bearSector = clamp(50 - sectorFlowScore * 0.5);

  const weightSum =
    weights.institutionalFlow +
    weights.orderBlock +
    weights.marketStructure +
    weights.volumeConfirmation +
    weights.sectorStrength || 100;

  const bullishScore = Number(
    (
      (bullFlow * weights.institutionalFlow +
        bullOBScore * weights.orderBlock +
        bullStruct * weights.marketStructure +
        bullVol * weights.volumeConfirmation +
        bullSector * weights.sectorStrength) /
      weightSum
    ).toFixed(1)
  );

  const bearishScore = Number(
    (
      (bearFlow * weights.institutionalFlow +
        bearOBScore * weights.orderBlock +
        bearStruct * weights.marketStructure +
        bearVol * weights.volumeConfirmation +
        bearSector * weights.sectorStrength) /
      weightSum
    ).toFixed(1)
  );

  const bias: 'Bullish' | 'Bearish' | 'Neutral' =
    bullishScore - bearishScore >= 5
      ? 'Bullish'
      : bearishScore - bullishScore >= 5
      ? 'Bearish'
      : 'Neutral';

  const compositeScore = bias === 'Bearish' ? bearishScore : bullishScore;

  // Compute deterministic Entry Zone, SL, Targets, R:R
  const atr = tech.atr14 || price * 0.015;
  let stopLoss = price - atr * 1.5;
  let target1 = price + atr * 2.5;
  let target2 = price + atr * 4.0;
  let entryZone = `${(price * 0.992).toFixed(2)} – ${price.toFixed(2)}`;

  if (bias === 'Bearish') {
    const slLevel = nearBear ? Math.max(nearBear.invalidationLevel, price + atr * 0.8) : price + atr * 1.5;
    stopLoss = Number(slLevel.toFixed(2));
    const risk = Math.max(stopLoss - price, atr * 0.5);
    target1 = Number((price - risk * 1.8).toFixed(2));
    target2 = Number((price - risk * 3.0).toFixed(2));
    entryZone = nearBear
      ? `${nearBear.bottom.toFixed(2)} – ${nearBear.top.toFixed(2)}`
      : `${price.toFixed(2)} – ${(price * 1.008).toFixed(2)}`;
  } else {
    const slLevel = nearBull ? Math.min(nearBull.invalidationLevel, price - atr * 0.8) : price - atr * 1.5;
    stopLoss = Number(slLevel.toFixed(2));
    const risk = Math.max(price - stopLoss, atr * 0.5);
    target1 = Number((price + risk * 1.8).toFixed(2));
    target2 = Number((price + risk * 3.0).toFixed(2));
    entryZone = nearBull
      ? `${nearBull.bottom.toFixed(2)} – ${nearBull.top.toFixed(2)}`
      : `${(price * 0.992).toFixed(2)} – ${price.toFixed(2)}`;
  }

  const riskDist = Math.abs(price - stopLoss);
  const rewardDist = Math.abs(target1 - price);
  const riskRewardRatio = riskDist > 0 ? Number((rewardDist / riskDist).toFixed(2)) : 1.8;

  // Conflicting signal disclosures
  const conflictingSignals: string[] = [];
  if (bias === 'Bullish' && rsi > 72) {
    conflictingSignals.push(`RSI(14) at ${rsi.toFixed(1)} indicates short-term overbought stretch.`);
  }
  if (bias === 'Bearish' && rsi < 28) {
    conflictingSignals.push(`RSI(14) at ${rsi.toFixed(1)} indicates oversold exhaustion risk.`);
  }
  if (bias === 'Bullish' && nearBear && Math.abs(nearBear.midpoint - price) / price < 0.025) {
    conflictingSignals.push(`Overhead Bearish Order Block resistance at ${nearBear.bottom.toFixed(2)}–${nearBear.top.toFixed(2)}.`);
  }
  if (bias === 'Bearish' && nearBull && Math.abs(nearBull.midpoint - price) / price < 0.025) {
    conflictingSignals.push(`Nearby Bullish Order Block demand floor at ${nearBull.bottom.toFixed(2)}–${nearBull.top.toFixed(2)}.`);
  }
  if (bias === 'Bullish' && flow.hasValidVolume && flow.cmf20 < -0.05) {
    conflictingSignals.push(`Estimated OHLCV CMF-20 (${flow.cmf20}) shows net distribution despite price uptrend.`);
  }
  if (bias === 'Bearish' && flow.hasValidVolume && flow.cmf20 > 0.05) {
    conflictingSignals.push(`Estimated OHLCV CMF-20 (${flow.cmf20}) reflects underlying accumulation against bearish price action.`);
  }

  const missingDataDisclosures: string[] = [];
  if (!flow.hasValidVolume) {
    missingDataDisclosures.push('Feed does not include exchange volume for this instrument; volume & CMF weighting degraded to price proxy.');
  }
  missingDataDisclosures.push('Individual stock participant-level FII/DII ledger is not publicly disclosed intraday; institutional flow factor uses OHLCV CMF-20/OBV estimate.');

  const factorBreakdown =
    bias === 'Bearish'
      ? {
          institutionalFlow: Number(bearFlow.toFixed(0)),
          orderBlock: Number(bearOBScore.toFixed(0)),
          marketStructure: Number(bearStruct.toFixed(0)),
          volumeConfirmation: Number(bearVol.toFixed(0)),
          sectorStrength: Number(bearSector.toFixed(0)),
        }
      : {
          institutionalFlow: Number(bullFlow.toFixed(0)),
          orderBlock: Number(bullOBScore.toFixed(0)),
          marketStructure: Number(bullStruct.toFixed(0)),
          volumeConfirmation: Number(bullVol.toFixed(0)),
          sectorStrength: Number(bullSector.toFixed(0)),
        };

  const latestStruct = obAnalysis.structureEvents[0];
  const structureLabel = latestStruct
    ? `${latestStruct.type.replace('_', ' ')} (${obAnalysis.marketBias})`
    : `${tech.trend} Structure`;

  const rationale = `${bias} score ${compositeScore}/100 • ${structureLabel} • CMF-20 ${flow.cmf20} • RelVol ${flow.relativeVolume}x • R:R ${riskRewardRatio}:1.`;

  return {
    symbol: raw.symbol,
    name: raw.name,
    market: raw.market,
    exchange: raw.exchange,
    sector: raw.sector,
    currency: raw.currency,
    price,
    changePercent: raw.changePercent,
    volume: raw.volume,
    relativeVolume: flow.relativeVolume,
    cmf20: flow.cmf20,
    rsi: Number(rsi.toFixed(1)),
    provider: raw.provider,
    dataType: raw.dataType,
    candles: raw.candles,
    bias,
    bullishScore,
    bearishScore,
    compositeScore,
    factorBreakdown,
    structureLabel,
    orderBlockAnalysis: obAnalysis,
    entryZone,
    stopLoss,
    targets: [target1, target2],
    riskRewardRatio,
    conflictingSignals,
    missingDataDisclosures,
    rationale,
    timestamp: raw.timestamp,
  };
}

export function rankBullishTop20(items: InstitutionalScanItem[]): InstitutionalScanItem[] {
  return [...items]
    .sort((a, b) => b.bullishScore - a.bullishScore)
    .slice(0, 20);
}

export function rankBearishTop20(items: InstitutionalScanItem[]): InstitutionalScanItem[] {
  return [...items]
    .sort((a, b) => b.bearishScore - a.bearishScore)
    .slice(0, 20);
}

export function selectTop3Opportunities(items: InstitutionalScanItem[]): InstitutionalScanItem[] {
  // Select Top 3 highest-conviction setups (highest composite score with R:R >= 1.5 preferred)
  return [...items]
    .sort((a, b) => {
      const aAdj = a.compositeScore + (a.riskRewardRatio >= 1.8 ? 4 : 0) - a.conflictingSignals.length * 2;
      const bAdj = b.compositeScore + (b.riskRewardRatio >= 1.8 ? 4 : 0) - b.conflictingSignals.length * 2;
      return bAdj - aAdj;
    })
    .slice(0, 3);
}

/**
 * Parses official NSE FII/DII CSV or JSON pasted/uploaded by a user.
 */
export function parseOfficialNseFiiDiiInput(text: string): OfficialFiiDiiRecord[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr
      .map((row: any) => ({
        category: String(row.category || row.Category || 'Unknown'),
        date: String(row.date || row.Date || new Date().toISOString().split('T')[0]),
        buyValueCr: Number(String(row.buyValue || row.buyValueCr || 0).replace(/,/g, '')) || 0,
        sellValueCr: Number(String(row.sellValue || row.sellValueCr || 0).replace(/,/g, '')) || 0,
        netValueCr: Number(String(row.netValue || row.netValueCr || 0).replace(/,/g, '')) || 0,
      }))
      .filter((r) => r.buyValueCr !== 0 || r.sellValueCr !== 0 || r.netValueCr !== 0);
  }

  const parseCsvRow = (line: string): string[] => {
    const cols: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let idx = 0; idx < line.length; idx++) {
      const ch = line[idx];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        cols.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cols.push(current.trim());
    return cols;
  };

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const records: OfficialFiiDiiRecord[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = parseCsvRow(lines[i]);
    if (cols.length >= 5 && !cols[0].toLowerCase().includes('category')) {
      const buyVal = parseFloat(cols[2].replace(/,/g, ''));
      const sellVal = parseFloat(cols[3].replace(/,/g, ''));
      const netVal = parseFloat(cols[4].replace(/,/g, ''));
      if (!isNaN(buyVal) || !isNaN(netVal)) {
        records.push({
          category: cols[0],
          date: cols[1],
          buyValueCr: isNaN(buyVal) ? 0 : buyVal,
          sellValueCr: isNaN(sellVal) ? 0 : sellVal,
          netValueCr: isNaN(netVal) ? Number(((buyVal || 0) - (sellVal || 0)).toFixed(2)) : netVal,
        });
      }
    }
  }
  return records;
}
