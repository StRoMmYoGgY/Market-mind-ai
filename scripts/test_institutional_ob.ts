/**
 * Deterministic Institutional Intelligence & Order Block Engine Test Suite
 * Validates SMC Order Blocks, BOS/CHOCH, Retest/Invalidation, Institutional Scoring,
 * Official FII/DII Parser, and Zero-Look-Ahead OB Backtester.
 */
import { analyzeOrderBlocks } from '../src/services/orderBlockEngine.ts';
import {
  computeAssetFlowMetrics,
  DEFAULT_SCORING_WEIGHTS,
  parseOfficialNseFiiDiiInput,
  rankBearishTop20,
  rankBullishTop20,
  scoreInstitutionalInstrument,
  selectTop3Opportunities,
  DerivedSectorFlow,
  RawScanInstrument,
} from '../src/services/institutionalEngine.ts';
import { runInstitutionalStrategyBacktest } from '../src/services/institutionalBacktest.ts';
import { Candle } from '../src/types/market.ts';

let testsPassed = 0;
let testsFailed = 0;

function assert(condition: boolean, testName: string, details?: string) {
  if (condition) {
    testsPassed++;
    console.log(`[PASS] ${testName}`);
  } else {
    testsFailed++;
    console.error(`[FAIL] ${testName} - ${details || 'Assertion failed'}`);
  }
}

// ----------------------------------------------------
// 1. Order Block Detection, Retest & Invalidation Tests
// ----------------------------------------------------
const baseTime = 1700000000;
const obCandles: Candle[] = [];

// Bars 0..17: establish flat range with swing high around 104 at bar 10
for (let i = 0; i < 18; i++) {
  const high = i === 10 ? 104 : 102;
  const low = i === 14 ? 97 : 99;
  const close = i === 10 ? 103 : i === 14 ? 98 : 100.5;
  obCandles.push({
    time: baseTime + i * 86400,
    open: 100,
    high,
    low,
    close,
    volume: 100000,
  });
}

// Bar 18: Bearish Origin Candle (last down-candle before bullish impulse)
obCandles.push({
  time: baseTime + 18 * 86400,
  open: 100.5,
  high: 101.0,
  low: 98.5,
  close: 99.0,
  volume: 140000,
});

// Bars 19..21: Strong Bullish Displacement breaking swing high 104 on high volume
obCandles.push({
  time: baseTime + 19 * 86400,
  open: 99.2,
  high: 105.5,
  low: 99.0,
  close: 105.2,
  volume: 320000,
});
obCandles.push({
  time: baseTime + 20 * 86400,
  open: 105.2,
  high: 109.0,
  low: 104.8,
  close: 108.5,
  volume: 280000,
});
obCandles.push({
  time: baseTime + 21 * 86400,
  open: 108.5,
  high: 110.2,
  low: 107.0,
  close: 109.5,
  volume: 190000,
});

// Bar 22..24: Pullback that cleanly retests Bullish OB (98.5 - 101.0) and holds
obCandles.push({
  time: baseTime + 22 * 86400,
  open: 109.0,
  high: 109.2,
  low: 103.0,
  close: 103.5,
  volume: 110000,
});
obCandles.push({
  time: baseTime + 23 * 86400,
  open: 103.5,
  high: 104.0,
  low: 100.2, // Inside [98.5, 101.0]
  close: 102.8, // Closes above bottom 98.5
  volume: 130000,
});
obCandles.push({
  time: baseTime + 24 * 86400,
  open: 102.8,
  high: 106.5,
  low: 102.5,
  close: 106.0,
  volume: 160000,
});

// Bar 25..27: Continuation so origin retest loop completes cleanly
for (let i = 25; i < 28; i++) {
  obCandles.push({
    time: baseTime + i * 86400,
    open: 106.0 + (i - 25),
    high: 107.5 + (i - 25),
    low: 105.5 + (i - 25),
    close: 107.0 + (i - 25),
    volume: 150000,
  });
}

const obRes = analyzeOrderBlocks(obCandles, 'RELIANCE.NS', '1d');
assert(obRes.orderBlocks.some((ob) => ob.type === 'BULLISH_OB'), 'Detects Bullish Order Block prior to impulse');
const bullOB = obRes.orderBlocks.find((ob) => ob.type === 'BULLISH_OB');
assert(
  bullOB !== undefined && bullOB.retestStatus === 'RETESTED_HOLDING' && bullOB.retestCount >= 1,
  'Detects RETESTED_HOLDING status when price pulls back into OB and holds',
  `Got status=${bullOB?.retestStatus}, count=${bullOB?.retestCount}`
);
assert(
  bullOB !== undefined && bullOB.volumeConfirmed === true,
  'Confirms relative volume spike on Order Block impulse',
  `Got volRatio=${bullOB?.volumeRatio}`
);
assert(
  obRes.structureEvents.some((ev) => ev.type === 'BOS_BULLISH' || ev.type === 'CHOCH_BULLISH'),
  'Detects Bullish BOS/CHOCH structure event'
);

// Append breakdown bar closing well below bullOB.bottom (98.5) -> must invalidate
const invalidatedCandles: Candle[] = [
  ...obCandles,
  {
    time: baseTime + 28 * 86400,
    open: 102.0,
    high: 102.5,
    low: 94.0,
    close: 94.5,
    volume: 300000,
  },
];
const invRes = analyzeOrderBlocks(invalidatedCandles, 'RELIANCE.NS', '1d');
const invBull = invRes.orderBlocks.find((ob) => ob.type === 'BULLISH_OB' && Math.abs(ob.bottom - 98.5) < 0.01);
assert(
  invBull?.retestStatus === 'INVALIDATED',
  'Marks Bullish OB as INVALIDATED once candle closes below invalidationLevel',
  `Got ${invBull?.retestStatus}`
);

// Insufficient bars safety check
const shortRes = analyzeOrderBlocks(obCandles.slice(0, 10), 'TEST', '1d');
assert(shortRes.marketBias === 'Neutral' && shortRes.orderBlocks.length === 0, 'Gracefully handles <25 bars without errors');

// ----------------------------------------------------
// 2. Institutional Flow & Multi-Factor Scoring Tests
// ----------------------------------------------------
const accumMetrics = computeAssetFlowMetrics(obCandles);
assert(accumMetrics.hasValidVolume === true, 'Recognizes valid volume presence');
assert(accumMetrics.cmf20 > 0, 'CMF-20 is positive for net accumulation candles', `Got ${accumMetrics.cmf20}`);

const noVolCandles = obCandles.map((c) => ({ ...c, volume: 0 }));
const noVolMetrics = computeAssetFlowMetrics(noVolCandles);
assert(noVolMetrics.hasValidVolume === false && noVolMetrics.cmf20 === 0, 'Degrades gracefully when exchange volume is absent');

const sampleSectors: DerivedSectorFlow[] = [
  {
    symbol: '^NSEBANK',
    name: 'NIFTY BANK',
    market: 'indian_equities',
    sector: 'Banking',
    cmf20: 0.22,
    relativeVolume: 1.4,
    priceChangePct: 1.8,
    compositeFlowScore: 68,
    regime: 'Accumulation',
    latestPrice: 52100,
    latestVolume: 1000000,
    dataOrigin: 'derived_ohlcv_estimate',
    dailySeries: [],
  },
];

const bullRaw: RawScanInstrument = {
  symbol: 'HDFCBANK.NS',
  name: 'HDFC Bank',
  market: 'indian_equities',
  exchange: 'NSE',
  sector: 'Banking',
  currency: 'INR',
  price: 109.0,
  changePercent: 2.1,
  volume: 300000,
  provider: 'Yahoo Finance',
  dataType: 'delayed',
  candles: obCandles,
  timestamp: Date.now(),
};

// Construct bearish instrument with downside breakdown
const bearCandles: Candle[] = obCandles.map((c, idx) => ({
  ...c,
  open: 200 - idx * 0.9,
  high: 201 - idx * 0.9,
  low: 197.5 - idx * 0.9,
  close: 198 - idx * 0.9,
  volume: 150000 + idx * 5000,
}));
const bearRaw: RawScanInstrument = {
  symbol: 'TESTBEAR.NS',
  name: 'Bear Sample',
  market: 'indian_equities',
  exchange: 'NSE',
  sector: 'IT',
  currency: 'INR',
  price: bearCandles[bearCandles.length - 1].close,
  changePercent: -2.6,
  volume: 320000,
  provider: 'Yahoo Finance',
  dataType: 'delayed',
  candles: bearCandles,
  timestamp: Date.now(),
};

const bullItem = scoreInstitutionalInstrument(bullRaw, sampleSectors, DEFAULT_SCORING_WEIGHTS, '1d');
const bearItem = scoreInstitutionalInstrument(bearRaw, sampleSectors, DEFAULT_SCORING_WEIGHTS, '1d');

assert(bullItem.bias === 'Bullish' && bullItem.bullishScore > bullItem.bearishScore, 'Bullish accumulation scores higher on bullishScore');
assert(bearItem.bearishScore > bearItem.bullishScore, 'Bearish distribution scores higher on bearishScore', `bull=${bearItem.bullishScore}, bear=${bearItem.bearishScore}`);
assert(bullItem.missingDataDisclosures.length > 0, 'Includes transparent missing-data disclosures');
assert(rankBullishTop20([bearItem, bullItem])[0].symbol === 'HDFCBANK.NS', 'rankBullishTop20 sorts highest bullishScore first');
assert(rankBearishTop20([bullItem, bearItem])[0].symbol === 'TESTBEAR.NS', 'rankBearishTop20 sorts highest bearishScore first');
assert(selectTop3Opportunities([bullItem, bearItem]).length === 2, 'selectTop3Opportunities returns ranked setups');

// ----------------------------------------------------
// 3. Official NSE FII/DII CSV & JSON Parser
// ----------------------------------------------------
const csvInput = `Category,Date,Buy Value,Sell Value,Net Value
FII/FPI,02-Dec-2026,"14,250.40","11,820.10","2,430.30"
DII,02-Dec-2026,"10,100.00","10,650.50","-550.50"`;
const parsedCsv = parseOfficialNseFiiDiiInput(csvInput);
assert(parsedCsv.length === 2, 'Parses official NSE FII/DII CSV rows');
assert(parsedCsv[0].category === 'FII/FPI' && parsedCsv[0].netValueCr === 2430.3, 'Parses numeric values with commas in CSV');

const jsonInput = JSON.stringify([{ category: 'FII/FPI', date: '2026-12-02', buyValueCr: 15000, sellValueCr: 12000, netValueCr: 3000 }]);
const parsedJson = parseOfficialNseFiiDiiInput(jsonInput);
assert(parsedJson.length === 1 && parsedJson[0].netValueCr === 3000, 'Parses official NSE FII/DII JSON input');

// ----------------------------------------------------
// 4. Institutional & OB Strategy Backtest Engine
// ----------------------------------------------------
const longSeries: Candle[] = [];
for (let i = 0; i < 85; i++) {
  const wave = Math.sin(i * 0.45) * 3.5 + i * 0.25;
  const open = 100 + wave;
  const close = open + (i % 5 === 0 ? -1.8 : 1.4);
  longSeries.push({
    time: baseTime + i * 86400,
    open,
    high: Math.max(open, close) + 1.2,
    low: Math.min(open, close) - 1.2,
    close,
    volume: 120000 + (i % 4 === 0 ? 150000 : 0),
  });
}

const btReport = runInstitutionalStrategyBacktest(longSeries, 'RELIANCE.NS', '1d', 'top3_multi_factor', 10000);
assert(btReport.candlesEvaluated === 85, 'Backtest evaluates all candles');
assert(btReport.equityCurve.length > 0 && !Number.isNaN(btReport.netReturnPercent), 'Backtest produces valid equity curve and finite metrics');

console.log(`\n========================================`);
console.log(`INSTITUTIONAL & OB AUDIT SUMMARY:`);
console.log(`Total Passed: ${testsPassed}`);
console.log(`Total Failed: ${testsFailed}`);
console.log(`========================================\n`);

if (testsFailed > 0) {
  process.exit(1);
}
