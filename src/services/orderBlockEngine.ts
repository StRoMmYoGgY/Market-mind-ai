import {
  Candle,
  LiquidityZone,
  OrderBlock,
  OrderBlockAnalysis,
  OrderBlockStatus,
  StructureEvent,
} from '../types/market';
import { calculateATR, calculateEMA } from './technicalAnalysis';

/**
 * Deterministic Smart Money Concepts (SMC) & Order Block Detection Engine
 *
 * Identifies:
 * - Swing structure (BOS & CHOCH)
 * - Bullish & Bearish Order Blocks (last opposing candle prior to impulsive displacement)
 * - Volume confirmation relative to 20-bar average
 * - Retest status (ACTIVE_UNTESTED, RETESTED_HOLDING, INVALIDATED)
 * - Liquidity sweeps, Equal Highs/Lows, Supply & Demand zones
 */

function formatDateUtc(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function analyzeOrderBlocks(
  candles: Candle[],
  symbol: string,
  timeframe: string = '1d'
): OrderBlockAnalysis {
  if (!candles || candles.length < 25) {
    return {
      symbol,
      timeframe,
      marketBias: 'Neutral',
      orderBlocks: [],
      structureEvents: [],
      liquidityZones: [],
      candlesAnalyzed: candles?.length || 0,
      summary: `Insufficient candle history (${candles?.length || 0} bars). At least 25 OHLCV bars are required for deterministic Order Block & structure detection.`,
    };
  }

  const closes = candles.map((c) => c.close);
  const atrSeries = calculateATR(candles, 14);
  const ema21 = calculateEMA(closes, 21);

  // Compute rolling 20-bar average volume
  const avgVolumes: number[] = candles.map((_, idx) => {
    const start = Math.max(0, idx - 20);
    const slice = candles.slice(start, idx);
    if (slice.length === 0) return candles[idx].volume || 0;
    const sum = slice.reduce((acc, c) => acc + (c.volume || 0), 0);
    return sum / slice.length;
  });

  // 1. Fractal Swing High / Swing Low Detection (lookback = 3 bars each side)
  const lookback = 3;
  const swingHighs: Array<{ index: number; price: number; time: number }> = [];
  const swingLows: Array<{ index: number; price: number; time: number }> = [];

  for (let i = lookback; i < candles.length - lookback; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    let isSwingHigh = true;
    let isSwingLow = true;

    for (let j = 1; j <= lookback; j++) {
      if (candles[i - j].high >= h || candles[i + j].high > h) {
        isSwingHigh = false;
      }
      if (candles[i - j].low <= l || candles[i + j].low < l) {
        isSwingLow = false;
      }
    }
    if (isSwingHigh) swingHighs.push({ index: i, price: h, time: candles[i].time });
    if (isSwingLow) swingLows.push({ index: i, price: l, time: candles[i].time });
  }

  // 2. BOS & CHOCH Market Structure Detection
  const structureEvents: StructureEvent[] = [];
  let currentStructure: 'Bullish' | 'Bearish' | 'Neutral' = 'Neutral';
  let lastBrokenHighIdx = -1;
  let lastBrokenLowIdx = -1;

  for (let i = lookback * 2 + 1; i < candles.length; i++) {
    const bar = candles[i];
    const priorHighs = swingHighs.filter((sh) => sh.index < i - 1);
    const priorLows = swingLows.filter((sl) => sl.index < i - 1);
    const latestHigh = priorHighs[priorHighs.length - 1];
    const latestLow = priorLows[priorLows.length - 1];

    if (latestHigh && latestHigh.index !== lastBrokenHighIdx && bar.close > latestHigh.price) {
      const isChoch = currentStructure === 'Bearish';
      structureEvents.push({
        id: `str_h_${i}`,
        type: isChoch ? 'CHOCH_BULLISH' : 'BOS_BULLISH',
        price: latestHigh.price,
        time: bar.time,
        date: formatDateUtc(bar.time),
        description: isChoch
          ? `Bullish Change of Character (CHOCH): Close above prior lower-high (${latestHigh.price.toFixed(2)}) signaled structural shift.`
          : `Bullish Break of Structure (BOS): Close cleared swing high (${latestHigh.price.toFixed(2)}).`,
      });
      currentStructure = 'Bullish';
      lastBrokenHighIdx = latestHigh.index;
    } else if (latestLow && latestLow.index !== lastBrokenLowIdx && bar.close < latestLow.price) {
      const isChoch = currentStructure === 'Bullish';
      structureEvents.push({
        id: `str_l_${i}`,
        type: isChoch ? 'CHOCH_BEARISH' : 'BOS_BEARISH',
        price: latestLow.price,
        time: bar.time,
        date: formatDateUtc(bar.time),
        description: isChoch
          ? `Bearish Change of Character (CHOCH): Close broke below prior higher-low (${latestLow.price.toFixed(2)}).`
          : `Bearish Break of Structure (BOS): Close broke swing low (${latestLow.price.toFixed(2)}).`,
      });
      currentStructure = 'Bearish';
      lastBrokenLowIdx = latestLow.index;
    }
  }

  // Fallback bias using EMA21 if no swing breaks occurred in short window
  const latestPrice = candles[candles.length - 1].close;
  const lastEma21 = ema21[ema21.length - 1];
  const marketBias: 'Bullish' | 'Bearish' | 'Neutral' =
    currentStructure !== 'Neutral'
      ? currentStructure
      : lastEma21
      ? latestPrice > lastEma21
        ? 'Bullish'
        : 'Bearish'
      : 'Neutral';

  // 3. Order Block Detection (Opposing Origin Candle + Impulse + Structure Break)
  const rawOrderBlocks: OrderBlock[] = [];
  const hasVolume = candles.some((c) => (c.volume || 0) > 0);

  for (let i = 15; i < candles.length - 3; i++) {
    const origin = candles[i];
    const atr = atrSeries[i] || Math.max(origin.high - origin.low, latestPrice * 0.008);
    const originBody = Math.abs(origin.close - origin.open);
    const avgVol = avgVolumes[i] || 1;

    // Look ahead 1-3 bars for strong directional displacement
    const impulseEndIdx = Math.min(candles.length - 1, i + 3);
    const slice = candles.slice(i + 1, impulseEndIdx + 1);
    const maxCloseAfter = Math.max(...slice.map((c) => c.close));
    const minCloseAfter = Math.min(...slice.map((c) => c.close));
    const maxVolAfter = Math.max(...slice.map((c) => c.volume || 0));

    // Bullish Order Block: Bearish origin candle followed by strong bullish displacement >= 1.35 * ATR
    const isBearishOrigin = origin.close <= origin.open || originBody < atr * 0.25;
    const bullishImpulse = maxCloseAfter - origin.high;

    if (isBearishOrigin && bullishImpulse >= atr * 1.2) {
      // Check if displacement triggered BOS_BULLISH or CHOCH_BULLISH nearby
      const confirmingEvent = structureEvents.find(
        (ev) =>
          (ev.type === 'BOS_BULLISH' || ev.type === 'CHOCH_BULLISH') &&
          ev.time >= candles[i + 1].time &&
          ev.time <= candles[Math.min(candles.length - 1, i + 8)].time
      );

      const volRatio = hasVolume && avgVol > 0 ? Number((Math.max(origin.volume, maxVolAfter) / avgVol).toFixed(2)) : 1.0;
      const volumeConfirmed = hasVolume ? volRatio >= 1.15 : false;
      const top = Number(origin.high.toFixed(4));
      const bottom = Number(origin.low.toFixed(4));
      const midpoint = Number(((top + bottom) / 2).toFixed(4));

      // Evaluate subsequent retests and invalidations from i + 3 onwards
      let retestStatus: OrderBlockStatus = 'ACTIVE_UNTESTED';
      let retestCount = 0;
      for (let k = i + 3; k < candles.length; k++) {
        const bar = candles[k];
        if (bar.close < bottom) {
          retestStatus = 'INVALIDATED';
          break;
        }
        if (bar.low <= top && bar.low >= bottom && bar.close >= bottom) {
          retestCount += 1;
          retestStatus = 'RETESTED_HOLDING';
        }
      }

      const confStatus: OrderBlock['confirmationStatus'] =
        confirmingEvent?.type === 'CHOCH_BULLISH'
          ? 'CONFIRMED_CHOCH'
          : confirmingEvent?.type === 'BOS_BULLISH'
          ? 'CONFIRMED_BOS'
          : 'DISPLACEMENT_ONLY';

      let confluenceScore = 45;
      if (confStatus !== 'DISPLACEMENT_ONLY') confluenceScore += 22;
      if (volumeConfirmed) confluenceScore += 15;
      if (retestStatus === 'RETESTED_HOLDING') confluenceScore += 12;
      if (retestStatus === 'INVALIDATED') confluenceScore = Math.max(10, confluenceScore - 40);
      if (bullishImpulse >= atr * 2.0) confluenceScore += 6;
      confluenceScore = Math.min(98, confluenceScore);

      // Avoid overlapping duplicate OBs within 0.4% of previous Bullish OB
      const overlaps = rawOrderBlocks.some(
        (ob) => ob.type === 'BULLISH_OB' && Math.abs(ob.midpoint - midpoint) / Math.max(midpoint, 1e-6) < 0.004
      );
      if (!overlaps) {
        rawOrderBlocks.push({
          id: `ob_bull_${i}_${origin.time}`,
          type: 'BULLISH_OB',
          timeframe,
          top,
          bottom,
          midpoint,
          formationTime: origin.time,
          formationDate: formatDateUtc(origin.time),
          confirmationStatus: confStatus,
          retestStatus,
          retestCount,
          invalidationLevel: bottom,
          volumeRatio: volRatio,
          volumeConfirmed,
          confluenceScore,
          explanation: `Demand origin candle (${bottom.toFixed(2)}–${top.toFixed(2)}) followed by ${(
            bullishImpulse / atr
          ).toFixed(1)}x ATR upside displacement${
            confirmingEvent ? ` and ${confirmingEvent.type.replace('_', ' ')}` : ''
          }${volumeConfirmed ? ` on ${volRatio}x relative volume` : ''}.`,
        });
      }
    }

    // Bearish Order Block: Bullish origin candle followed by strong bearish displacement >= 1.2 * ATR
    const isBullishOrigin = origin.close >= origin.open || originBody < atr * 0.25;
    const bearishImpulse = origin.low - minCloseAfter;

    if (isBullishOrigin && bearishImpulse >= atr * 1.2) {
      const confirmingEvent = structureEvents.find(
        (ev) =>
          (ev.type === 'BOS_BEARISH' || ev.type === 'CHOCH_BEARISH') &&
          ev.time >= candles[i + 1].time &&
          ev.time <= candles[Math.min(candles.length - 1, i + 8)].time
      );

      const volRatio = hasVolume && avgVol > 0 ? Number((Math.max(origin.volume, maxVolAfter) / avgVol).toFixed(2)) : 1.0;
      const volumeConfirmed = hasVolume ? volRatio >= 1.15 : false;
      const top = Number(origin.high.toFixed(4));
      const bottom = Number(origin.low.toFixed(4));
      const midpoint = Number(((top + bottom) / 2).toFixed(4));

      let retestStatus: OrderBlockStatus = 'ACTIVE_UNTESTED';
      let retestCount = 0;
      for (let k = i + 3; k < candles.length; k++) {
        const bar = candles[k];
        if (bar.close > top) {
          retestStatus = 'INVALIDATED';
          break;
        }
        if (bar.high >= bottom && bar.high <= top && bar.close <= top) {
          retestCount += 1;
          retestStatus = 'RETESTED_HOLDING';
        }
      }

      const confStatus: OrderBlock['confirmationStatus'] =
        confirmingEvent?.type === 'CHOCH_BEARISH'
          ? 'CONFIRMED_CHOCH'
          : confirmingEvent?.type === 'BOS_BEARISH'
          ? 'CONFIRMED_BOS'
          : 'DISPLACEMENT_ONLY';

      let confluenceScore = 45;
      if (confStatus !== 'DISPLACEMENT_ONLY') confluenceScore += 22;
      if (volumeConfirmed) confluenceScore += 15;
      if (retestStatus === 'RETESTED_HOLDING') confluenceScore += 12;
      if (retestStatus === 'INVALIDATED') confluenceScore = Math.max(10, confluenceScore - 40);
      if (bearishImpulse >= atr * 2.0) confluenceScore += 6;
      confluenceScore = Math.min(98, confluenceScore);

      const overlaps = rawOrderBlocks.some(
        (ob) => ob.type === 'BEARISH_OB' && Math.abs(ob.midpoint - midpoint) / Math.max(midpoint, 1e-6) < 0.004
      );
      if (!overlaps) {
        rawOrderBlocks.push({
          id: `ob_bear_${i}_${origin.time}`,
          type: 'BEARISH_OB',
          timeframe,
          top,
          bottom,
          midpoint,
          formationTime: origin.time,
          formationDate: formatDateUtc(origin.time),
          confirmationStatus: confStatus,
          retestStatus,
          retestCount,
          invalidationLevel: top,
          volumeRatio: volRatio,
          volumeConfirmed,
          confluenceScore,
          explanation: `Supply origin candle (${bottom.toFixed(2)}–${top.toFixed(2)}) followed by ${(
            bearishImpulse / atr
          ).toFixed(1)}x ATR downside displacement${
            confirmingEvent ? ` and ${confirmingEvent.type.replace('_', ' ')}` : ''
          }${volumeConfirmed ? ` on ${volRatio}x relative volume` : ''}.`,
        });
      }
    }
  }

  // Sort most recent / active OBs first
  const orderBlocks = rawOrderBlocks
    .sort((a, b) => b.formationTime - a.formationTime)
    .slice(0, 14);

  // 4. Liquidity Zones: Equal Highs, Equal Lows, Sweeps, Demand/Supply Zones
  const liquidityZones: LiquidityZone[] = [];

  for (let a = 0; a < swingHighs.length; a++) {
    for (let b = a + 1; b < swingHighs.length; b++) {
      const diffPct = Math.abs(swingHighs[a].price - swingHighs[b].price) / Math.max(swingHighs[a].price, 1e-6);
      if (diffPct <= 0.0035 && swingHighs[b].index - swingHighs[a].index >= 4) {
        const top = Math.max(swingHighs[a].price, swingHighs[b].price);
        const bottom = Math.min(swingHighs[a].price, swingHighs[b].price);
        const swept = candles.slice(swingHighs[b].index + 1).some((c) => c.high > top && c.close <= top);
        liquidityZones.push({
          id: `liq_eqh_${a}_${b}`,
          type: swept ? 'LIQUIDITY_SWEEP_HIGH' : 'EQUAL_HIGHS',
          top: Number(top.toFixed(4)),
          bottom: Number(bottom.toFixed(4)),
          time: swingHighs[b].time,
          date: formatDateUtc(swingHighs[b].time),
          swept,
          description: swept
            ? `Buy-side liquidity sweep above Equal Highs (${top.toFixed(2)}) with rejection close.`
            : `Untapped Equal Highs liquidity pool near ${top.toFixed(2)}.`,
        });
        break;
      }
    }
  }

  for (let a = 0; a < swingLows.length; a++) {
    for (let b = a + 1; b < swingLows.length; b++) {
      const diffPct = Math.abs(swingLows[a].price - swingLows[b].price) / Math.max(swingLows[a].price, 1e-6);
      if (diffPct <= 0.0035 && swingLows[b].index - swingLows[a].index >= 4) {
        const top = Math.max(swingLows[a].price, swingLows[b].price);
        const bottom = Math.min(swingLows[a].price, swingLows[b].price);
        const swept = candles.slice(swingLows[b].index + 1).some((c) => c.low < bottom && c.close >= bottom);
        liquidityZones.push({
          id: `liq_eql_${a}_${b}`,
          type: swept ? 'LIQUIDITY_SWEEP_LOW' : 'EQUAL_LOWS',
          top: Number(top.toFixed(4)),
          bottom: Number(bottom.toFixed(4)),
          time: swingLows[b].time,
          date: formatDateUtc(swingLows[b].time),
          swept,
          description: swept
            ? `Sell-side liquidity sweep beneath Equal Lows (${bottom.toFixed(2)}) with bullish reclaim.`
            : `Untapped Equal Lows liquidity pool near ${bottom.toFixed(2)}.`,
        });
        break;
      }
    }
  }

  // Add top active Demand & Supply zones from non-invalidated OBs
  for (const ob of orderBlocks.filter((o) => o.retestStatus !== 'INVALIDATED').slice(0, 6)) {
    liquidityZones.push({
      id: `zone_${ob.id}`,
      type: ob.type === 'BULLISH_OB' ? 'DEMAND_ZONE' : 'SUPPLY_ZONE',
      top: ob.top,
      bottom: ob.bottom,
      time: ob.formationTime,
      date: ob.formationDate,
      swept: ob.retestStatus === 'RETESTED_HOLDING',
      description: `${ob.type === 'BULLISH_OB' ? 'Institutional Demand' : 'Institutional Supply'} zone (${ob.bottom.toFixed(2)}–${ob.top.toFixed(2)}) • ${ob.retestStatus.replace('_', ' ')}`,
    });
  }

  const activeBullish = orderBlocks
    .filter((ob) => ob.type === 'BULLISH_OB' && ob.retestStatus !== 'INVALIDATED' && ob.midpoint <= latestPrice * 1.02)
    .sort((a, b) => Math.abs(latestPrice - a.midpoint) - Math.abs(latestPrice - b.midpoint));

  const activeBearish = orderBlocks
    .filter((ob) => ob.type === 'BEARISH_OB' && ob.retestStatus !== 'INVALIDATED' && ob.midpoint >= latestPrice * 0.98)
    .sort((a, b) => Math.abs(latestPrice - a.midpoint) - Math.abs(latestPrice - b.midpoint));

  const nearestBullishOB = activeBullish[0];
  const nearestBearishOB = activeBearish[0];

  const activeCount = orderBlocks.filter((o) => o.retestStatus !== 'INVALIDATED').length;
  const invalidatedCount = orderBlocks.filter((o) => o.retestStatus === 'INVALIDATED').length;
  const lastEvent = structureEvents[structureEvents.length - 1];

  const summary = `${symbol} (${timeframe}) exhibits a ${marketBias} structural posture${
    lastEvent ? ` anchored by ${lastEvent.type.replace('_', ' ')} at ${lastEvent.price.toFixed(2)}` : ''
  }. Identified ${activeCount} active Order Blocks and ${invalidatedCount} invalidated zones across ${candles.length} verified candles.`;

  return {
    symbol,
    timeframe,
    marketBias,
    orderBlocks,
    structureEvents: structureEvents.slice(-10).reverse(),
    liquidityZones: liquidityZones.slice(0, 12),
    nearestBullishOB,
    nearestBearishOB,
    candlesAnalyzed: candles.length,
    summary,
  };
}
