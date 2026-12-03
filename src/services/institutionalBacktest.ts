import { Candle } from '../types/market';
import { BacktestTrade } from '../types/trading';
import { calculateATR, calculateEMA } from './technicalAnalysis';

export type InstitutionalStrategyType =
  | 'bullish_ob_retest'
  | 'bearish_ob_retest'
  | 'institutional_flow_confirm'
  | 'top3_multi_factor'
  | 'multi_timeframe_ob';

export interface InstitutionalBacktestReport {
  strategyType: InstitutionalStrategyType;
  strategyName: string;
  symbol: string;
  timeframe: string;
  candlesEvaluated: number;
  totalTrades: number;
  winCount: number;
  lossCount: number;
  winRate: number;
  avgRiskReward: number;
  maxDrawdownPercent: number;
  profitFactor: number;
  netReturnPercent: number;
  netProfit: number;
  equityCurve: Array<{ time: number; equity: number }>;
  trades: BacktestTrade[];
}

const STRATEGY_LABELS: Record<InstitutionalStrategyType, string> = {
  bullish_ob_retest: 'Bullish Order Block Retest + BOS/CHOCH',
  bearish_ob_retest: 'Bearish Order Block Short Retest',
  institutional_flow_confirm: 'Institutional CMF-20 Flow + Relative Volume',
  top3_multi_factor: 'Top-3 Multi-Factor Confluence (OB + Flow + Structure)',
  multi_timeframe_ob: 'Multi-Timeframe Trend + Order Block Origin',
};

/**
 * Sequential zero-look-ahead backtest for Institutional & Order Block strategies.
 * Evaluates signals strictly on closed bar i, executes at bar i+1 open,
 * and enforces SL/TP triggers on intra-bar high/low without peeking forward.
 */
export function runInstitutionalStrategyBacktest(
  candles: Candle[],
  symbol: string,
  timeframe: string,
  strategyType: InstitutionalStrategyType,
  startingCapital: number = 10000
): InstitutionalBacktestReport {
  if (!candles || candles.length < 40) {
    return {
      strategyType,
      strategyName: STRATEGY_LABELS[strategyType],
      symbol,
      timeframe,
      candlesEvaluated: candles?.length || 0,
      totalTrades: 0,
      winCount: 0,
      lossCount: 0,
      winRate: 0,
      avgRiskReward: 0,
      maxDrawdownPercent: 0,
      profitFactor: 0,
      netReturnPercent: 0,
      netProfit: 0,
      equityCurve: [{ time: Math.floor(Date.now() / 1000), equity: startingCapital }],
      trades: [],
    };
  }

  const closes = candles.map((c) => c.close);
  const ema21 = calculateEMA(closes, 21);
  const ema55 = calculateEMA(closes, 55);
  const atrSeries = calculateATR(candles, 14);

  const feeRate = 0.00075;
  const slipRate = 0.0004;

  let equity = startingCapital;
  let peakEquity = startingCapital;
  let maxDrawdown = 0;

  let activePos: {
    side: 'LONG' | 'SHORT';
    entryTime: number;
    entryPrice: number;
    quantity: number;
    stopLoss: number;
    takeProfit: number;
    feePaid: number;
  } | null = null;

  // Dynamic active OB zones discovered sequentially up to bar i
  let activeBullZone: { top: number; bottom: number } | null = null;
  let activeBearZone: { top: number; bottom: number } | null = null;

  const trades: BacktestTrade[] = [];
  const equityCurve: Array<{ time: number; equity: number }> = [
    { time: candles[25].time, equity: startingCapital },
  ];

  for (let i = 25; i < candles.length - 1; i++) {
    const bar = candles[i];
    const nextBar = candles[i + 1];
    const atr = atrSeries[i] || bar.close * 0.015;

    // Rolling 20-bar CMF & Avg Volume (strictly historical <= i)
    const slice = candles.slice(Math.max(0, i - 19), i + 1);
    let cmfNum = 0;
    let cmfDen = 0;
    let volSum = 0;
    for (const s of slice) {
      const range = Math.max(s.high - s.low, 1e-6);
      const mfm = ((s.close - s.low) - (s.high - s.close)) / range;
      const v = s.volume || 0;
      cmfNum += mfm * v;
      cmfDen += v;
      volSum += v;
    }
    const cmf20 = cmfDen > 0 ? cmfNum / cmfDen : 0;
    const avgVol = volSum / slice.length;
    const relVol = avgVol > 0 ? (bar.volume || 0) / avgVol : 1;

    // Sequentially register recent origin Order Blocks completed at bar i (2-bar lag: i-2 origin displaced through i)
    const origin = candles[i - 2];
    const dispBull = bar.close - origin.high;
    const dispBear = origin.low - bar.close;
    if (origin.close <= origin.open && dispBull >= atr * 1.15) {
      activeBullZone = { top: origin.high, bottom: origin.low };
    }
    if (origin.close >= origin.open && dispBear >= atr * 1.15) {
      activeBearZone = { top: origin.high, bottom: origin.low };
    }
    if (activeBullZone && bar.close < activeBullZone.bottom) activeBullZone = null;
    if (activeBearZone && bar.close > activeBearZone.top) activeBearZone = null;

    // 1. Manage Open Position
    if (activePos) {
      let exitPrice: number | null = null;
      let reason: 'take_profit' | 'stop_loss' = 'stop_loss';

      if (activePos.side === 'LONG') {
        if (bar.low <= activePos.stopLoss) {
          exitPrice = activePos.stopLoss * (1 - slipRate);
          reason = 'stop_loss';
        } else if (bar.high >= activePos.takeProfit) {
          exitPrice = activePos.takeProfit * (1 - slipRate);
          reason = 'take_profit';
        }
      } else {
        if (bar.high >= activePos.stopLoss) {
          exitPrice = activePos.stopLoss * (1 + slipRate);
          reason = 'stop_loss';
        } else if (bar.low <= activePos.takeProfit) {
          exitPrice = activePos.takeProfit * (1 + slipRate);
          reason = 'take_profit';
        }
      }

      if (exitPrice !== null) {
        const exitFee = exitPrice * activePos.quantity * feeRate;
        const grossPnl =
          activePos.side === 'LONG'
            ? (exitPrice - activePos.entryPrice) * activePos.quantity
            : (activePos.entryPrice - exitPrice) * activePos.quantity;
        const netPnl = grossPnl - activePos.feePaid - exitFee;
        const pnlPct = (grossPnl / (activePos.entryPrice * activePos.quantity)) * 100;

        equity += grossPnl - exitFee;
        trades.push({
          entryTime: activePos.entryTime,
          exitTime: bar.time,
          side: activePos.side,
          entryPrice: Number(activePos.entryPrice.toFixed(4)),
          exitPrice: Number(exitPrice.toFixed(4)),
          quantity: activePos.quantity,
          pnl: Number(netPnl.toFixed(2)),
          pnlPercent: Number(pnlPct.toFixed(2)),
          reason,
          fee: Number((activePos.feePaid + exitFee).toFixed(2)),
        });
        activePos = null;
      }
    }

    // 2. Evaluate Entry Signal on Bar i
    if (!activePos) {
      let signalSide: 'LONG' | 'SHORT' | null = null;
      const e21 = ema21[i] ?? bar.close;
      const e55 = ema55[i] ?? e21;
      const bullishTrend = bar.close >= e21 && e21 >= e55 * 0.995;
      const bearishTrend = bar.close <= e21 && e21 <= e55 * 1.005;

      const touchedBullOB =
        activeBullZone !== null && bar.low <= activeBullZone.top && bar.close >= activeBullZone.bottom;
      const touchedBearOB =
        activeBearZone !== null && bar.high >= activeBearZone.bottom && bar.close <= activeBearZone.top;

      if (strategyType === 'bullish_ob_retest') {
        if (touchedBullOB && bar.close > bar.open) signalSide = 'LONG';
      } else if (strategyType === 'bearish_ob_retest') {
        if (touchedBearOB && bar.close < bar.open) signalSide = 'SHORT';
      } else if (strategyType === 'institutional_flow_confirm') {
        if (cmf20 > 0.08 && relVol >= 1.15 && bullishTrend) signalSide = 'LONG';
        else if (cmf20 < -0.08 && relVol >= 1.15 && bearishTrend) signalSide = 'SHORT';
      } else if (strategyType === 'top3_multi_factor') {
        if ((touchedBullOB || bullishTrend) && cmf20 > 0.03 && bar.close > candles[i - 1].high) {
          signalSide = 'LONG';
        } else if ((touchedBearOB || bearishTrend) && cmf20 < -0.03 && bar.close < candles[i - 1].low) {
          signalSide = 'SHORT';
        }
      } else if (strategyType === 'multi_timeframe_ob') {
        if (bullishTrend && touchedBullOB) signalSide = 'LONG';
        else if (bearishTrend && touchedBearOB) signalSide = 'SHORT';
      }

      if (signalSide) {
        const entryPrice =
          signalSide === 'LONG' ? nextBar.open * (1 + slipRate) : nextBar.open * (1 - slipRate);
        const positionNotional = equity * 0.25;
        const quantity = Number((positionNotional / Math.max(entryPrice, 1e-6)).toFixed(4));
        const entryFee = positionNotional * feeRate;
        const stopDist = atr * 1.6;
        const takeDist = atr * 3.2;

        const stopLoss =
          signalSide === 'LONG'
            ? activeBullZone
              ? Math.min(activeBullZone.bottom - atr * 0.25, entryPrice - stopDist)
              : entryPrice - stopDist
            : activeBearZone
            ? Math.max(activeBearZone.top + atr * 0.25, entryPrice + stopDist)
            : entryPrice + stopDist;

        const risk = Math.max(Math.abs(entryPrice - stopLoss), atr * 0.6);
        const takeProfit = signalSide === 'LONG' ? entryPrice + Math.max(takeDist, risk * 2.0) : entryPrice - Math.max(takeDist, risk * 2.0);

        activePos = {
          side: signalSide,
          entryTime: nextBar.time,
          entryPrice,
          quantity,
          stopLoss,
          takeProfit,
          feePaid: entryFee,
        };
        equity -= entryFee;
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;

    equityCurve.push({ time: nextBar.time, equity: Number(equity.toFixed(2)) });
  }

  // Close open trade at period end
  if (activePos) {
    const lastBar = candles[candles.length - 1];
    const exitPrice = lastBar.close;
    const exitFee = exitPrice * activePos.quantity * feeRate;
    const grossPnl =
      activePos.side === 'LONG'
        ? (exitPrice - activePos.entryPrice) * activePos.quantity
        : (activePos.entryPrice - exitPrice) * activePos.quantity;
    const netPnl = grossPnl - activePos.feePaid - exitFee;
    equity += grossPnl - exitFee;
    trades.push({
      entryTime: activePos.entryTime,
      exitTime: lastBar.time,
      side: activePos.side,
      entryPrice: Number(activePos.entryPrice.toFixed(4)),
      exitPrice: Number(exitPrice.toFixed(4)),
      quantity: activePos.quantity,
      pnl: Number(netPnl.toFixed(2)),
      pnlPercent: Number(((grossPnl / (activePos.entryPrice * activePos.quantity)) * 100).toFixed(2)),
      reason: 'end_of_period',
      fee: Number((activePos.feePaid + exitFee).toFixed(2)),
    });
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossWins = wins.reduce((acc, t) => acc + t.pnl, 0);
  const grossLosses = Math.abs(losses.reduce((acc, t) => acc + t.pnl, 0));
  const avgWin = wins.length > 0 ? grossWins / wins.length : 0;
  const avgLoss = losses.length > 0 ? grossLosses / losses.length : 0;

  const netProfit = Number((equity - startingCapital).toFixed(2));
  const netReturnPercent = Number(((netProfit / startingCapital) * 100).toFixed(2));

  return {
    strategyType,
    strategyName: STRATEGY_LABELS[strategyType],
    symbol,
    timeframe,
    candlesEvaluated: candles.length,
    totalTrades: trades.length,
    winCount: wins.length,
    lossCount: losses.length,
    winRate: trades.length > 0 ? Number(((wins.length / trades.length) * 100).toFixed(1)) : 0,
    avgRiskReward: avgLoss > 0 ? Number((avgWin / avgLoss).toFixed(2)) : avgWin > 0 ? 2.0 : 0,
    maxDrawdownPercent: Number(maxDrawdown.toFixed(2)),
    profitFactor: grossLosses > 0 ? Number((grossWins / grossLosses).toFixed(2)) : grossWins > 0 ? 99 : 0,
    netReturnPercent,
    netProfit,
    equityCurve,
    trades,
  };
}
