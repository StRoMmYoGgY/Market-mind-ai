import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Compass,
  FileSpreadsheet,
  Filter,
  FlaskConical,
  Layers,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FinancialChart } from '../FinancialChart';
import {
  getInstitutionalFlow,
  getInstitutionalScanFeed,
  getMarketCandles,
  requestInstitutionalAIAnalysis,
} from '../../services/marketApi';
import {
  DEFAULT_SCORING_WEIGHTS,
  DerivedSectorFlow,
  InstitutionalScanItem,
  OfficialFiiDiiRecord,
  ScoringWeights,
  parseOfficialNseFiiDiiInput,
  rankBearishTop20,
  rankBullishTop20,
  scoreInstitutionalInstrument,
  selectTop3Opportunities,
} from '../../services/institutionalEngine';
import { analyzeOrderBlocks } from '../../services/orderBlockEngine';
import {
  InstitutionalBacktestReport,
  InstitutionalStrategyType,
  runInstitutionalStrategyBacktest,
} from '../../services/institutionalBacktest';
import { Candle, MarketType, OrderBlockAnalysis, Timeframe } from '../../types/market';

export type InstitutionalTabId =
  | 'overview'
  | 'flow'
  | 'sector'
  | 'bullish'
  | 'bearish'
  | 'top3'
  | 'orderblocks'
  | 'mtf';

interface InstitutionalIntelligenceViewProps {
  initialTab?: InstitutionalTabId;
  initialInstrument?: { symbol: string; market: string };
  onNavigate: (view: string, instrument?: { symbol: string; market: string }) => void;
  userId?: string;
}

const OB_TIMEFRAMES: Array<{ tf: Timeframe; label: string }> = [
  { tf: '5m', label: '5m' },
  { tf: '15m', label: '15m' },
  { tf: '30m', label: '30m' },
  { tf: '1h', label: '1H' },
  { tf: '4h', label: '4H' },
  { tf: '1d', label: '1D' },
  { tf: '1w', label: '1W' },
];

export const InstitutionalIntelligenceView: React.FC<InstitutionalIntelligenceViewProps> = ({
  initialTab = 'overview',
  initialInstrument,
  onNavigate,
  userId,
}) => {
  const [activeTab, setActiveTab] = useState<InstitutionalTabId>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Market filter & weights
  const [marketFilter, setMarketFilter] = useState<'all' | MarketType>('all');
  const [scanTimeframe, setScanTimeframe] = useState<'1d' | '1h' | '15m'>('1d');
  const [weights, setWeights] = useState<ScoringWeights>(DEFAULT_SCORING_WEIGHTS);
  const [showWeightsPanel, setShowWeightsPanel] = useState(false);

  // Flow & Scan Data
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [officialFeed, setOfficialFeed] = useState<{
    status: string;
    source: string;
    reason?: string;
    records: any[];
  } | null>(null);
  const [importedFiiDii, setImportedFiiDii] = useState<OfficialFiiDiiRecord[]>([]);
  const [importText, setImportText] = useState('');
  const [showImportBox, setShowImportBox] = useState(false);

  const [sectorFlows, setSectorFlows] = useState<DerivedSectorFlow[]>([]);
  const [rawInstruments, setRawInstruments] = useState<any[]>([]);
  const [lastSync, setLastSync] = useState<number>(0);

  // Order Block Explorer state
  const [obSymbol, setObSymbol] = useState(initialInstrument?.symbol || 'RELIANCE.NS');
  const [obMarket, setObMarket] = useState<MarketType>(
    (initialInstrument?.market as MarketType) || 'indian_equities'
  );
  const [obTimeframe, setObTimeframe] = useState<Timeframe>('1d');
  const [obCandles, setObCandles] = useState<Candle[]>([]);
  const [obProvider, setObProvider] = useState('');
  const [obLoading, setObLoading] = useState(false);
  const [obError, setObError] = useState<string | null>(null);

  // Backtest Validation state inside Order Block Explorer
  const [btStrategy, setBtStrategy] = useState<InstitutionalStrategyType>('bullish_ob_retest');
  const [btResult, setBtResult] = useState<InstitutionalBacktestReport | null>(null);

  // Multi-Timeframe state
  const [mtfResults, setMtfResults] = useState<
    Array<{ timeframe: Timeframe; analysis: OrderBlockAnalysis; provider: string; error?: string }>
  >([]);
  const [mtfLoading, setMtfLoading] = useState(false);

  // Gemini Top 3 AI Analyst state
  const [aiLoadingSymbol, setAiLoadingSymbol] = useState<string | null>(null);
  const [aiAnalyses, setAiAnalyses] = useState<Record<string, any>>({});

  const loadInstitutionalData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [flowRes, scanRes] = await Promise.all([
        getInstitutionalFlow('all'),
        getInstitutionalScanFeed(marketFilter, scanTimeframe),
      ]);
      setOfficialFeed(flowRes.officialExchangeFeed || null);
      setSectorFlows(flowRes.derivedSectorFlows || []);
      setRawInstruments(scanRes.instruments || []);
      setLastSync(Date.now());
    } catch (err: any) {
      setError(err?.message || 'Failed to synchronize institutional intelligence feeds.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInstitutionalData();
  }, [marketFilter, scanTimeframe]);

  // Score universe deterministically whenever rawInstruments, sectorFlows, or weights update
  const scoredItems: InstitutionalScanItem[] = useMemo(() => {
    return rawInstruments.map((raw) =>
      scoreInstitutionalInstrument(raw, sectorFlows, weights, scanTimeframe)
    );
  }, [rawInstruments, sectorFlows, weights, scanTimeframe]);

  const bullishTop20 = useMemo(() => rankBullishTop20(scoredItems), [scoredItems]);
  const bearishTop20 = useMemo(() => rankBearishTop20(scoredItems), [scoredItems]);
  const top3Opportunities = useMemo(() => selectTop3Opportunities(scoredItems), [scoredItems]);

  const accumulationSectors = useMemo(
    () => [...sectorFlows].filter((s) => s.compositeFlowScore >= 0).sort((a, b) => b.compositeFlowScore - a.compositeFlowScore),
    [sectorFlows]
  );
  const distributionSectors = useMemo(
    () => [...sectorFlows].filter((s) => s.compositeFlowScore < 0).sort((a, b) => a.compositeFlowScore - b.compositeFlowScore),
    [sectorFlows]
  );

  // Load Order Block Explorer chart candles
  const loadOrderBlockSymbol = async (sym: string, mkt: MarketType, tf: Timeframe) => {
    setObLoading(true);
    setObError(null);
    try {
      const res = await getMarketCandles(sym, mkt, tf, 180);
      setObCandles(res.candles || []);
      setObProvider(res.provider || '');
      if (res.unavailableReason) setObError(res.unavailableReason);
    } catch (e: any) {
      setObError(e?.message || 'Failed to load candles');
    } finally {
      setObLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'orderblocks') {
      loadOrderBlockSymbol(obSymbol, obMarket, obTimeframe);
    }
  }, [activeTab, obSymbol, obMarket, obTimeframe]);

  const obAnalysis = useMemo(
    () => analyzeOrderBlocks(obCandles, obSymbol, obTimeframe),
    [obCandles, obSymbol, obTimeframe]
  );

  // Auto-run backtest validation when OB candles or strategy changes
  useEffect(() => {
    if (obCandles.length >= 40) {
      setBtResult(runInstitutionalStrategyBacktest(obCandles, obSymbol, obTimeframe, btStrategy, 10000));
    } else {
      setBtResult(null);
    }
  }, [obCandles, obSymbol, obTimeframe, btStrategy]);

  // Multi-Timeframe loader (15m, 1h, 4h, 1d)
  const loadMultiTimeframe = async (sym: string, mkt: MarketType) => {
    setMtfLoading(true);
    const tfs: Timeframe[] = ['15m', '1h', '4h', '1d'];
    const settled = await Promise.allSettled(
      tfs.map((tf) => getMarketCandles(sym, mkt, tf, 150))
    );
    const results = tfs.map((tf, idx) => {
      const s = settled[idx];
      if (s.status === 'fulfilled' && s.value.candles.length > 0) {
        return {
          timeframe: tf,
          analysis: analyzeOrderBlocks(s.value.candles, sym, tf),
          provider: s.value.provider,
          error: s.value.unavailableReason,
        };
      }
      return {
        timeframe: tf,
        analysis: analyzeOrderBlocks([], sym, tf),
        provider: 'Unavailable',
        error: s.status === 'rejected' ? s.reason?.message : 'No candles returned',
      };
    });
    setMtfResults(results);
    setMtfLoading(false);
  };

  useEffect(() => {
    if (activeTab === 'mtf') {
      loadMultiTimeframe(obSymbol, obMarket);
    }
  }, [activeTab, obSymbol, obMarket]);

  const handleAskGeminiForSetup = async (item: InstitutionalScanItem) => {
    setAiLoadingSymbol(item.symbol);
    try {
      const report = await requestInstitutionalAIAnalysis({
        symbol: item.symbol,
        market: item.market,
        price: item.price,
        currency: item.currency,
        scoreCard: {
          bias: item.bias,
          compositeScore: item.compositeScore,
          structureLabel: item.structureLabel,
          rsi: item.rsi,
          targets: item.targets,
          riskRewardRatio: item.riskRewardRatio,
          conflictingSignals: item.conflictingSignals,
        },
        orderBlockSummary: {
          marketBias: item.orderBlockAnalysis.marketBias,
          summary: item.orderBlockAnalysis.summary,
          nearestBullishOB: item.orderBlockAnalysis.nearestBullishOB,
          nearestBearishOB: item.orderBlockAnalysis.nearestBearishOB,
          orderBlocks: item.orderBlockAnalysis.orderBlocks.slice(0, 4),
          structureEvents: item.orderBlockAnalysis.structureEvents.slice(0, 4),
        },
        flowContext: {
          cmf20: item.cmf20,
          relativeVolume: item.relativeVolume,
          summary: `Estimated OHLCV CMF-20: ${item.cmf20}, Relative Volume: ${item.relativeVolume}x, Sector: ${item.sector}.`,
        },
      });
      setAiAnalyses((prev) => ({ ...prev, [item.symbol]: report }));
    } catch {
      // ignore
    } finally {
      setAiLoadingSymbol(null);
    }
  };

  const inspectInOrderBlockExplorer = (sym: string, mkt: MarketType) => {
    setObSymbol(sym);
    setObMarket(mkt);
    setActiveTab('orderblocks');
  };

  const handleImportFiiDii = () => {
    try {
      const parsed = parseOfficialNseFiiDiiInput(importText);
      if (parsed.length > 0) {
        setImportedFiiDii(parsed);
        setShowImportBox(false);
      }
    } catch {
      // ignore invalid
    }
  };

  const primaryBenchmark = sectorFlows.find((s) => s.symbol === '^NSEI') || sectorFlows[0];

  const TABS: Array<{ id: InstitutionalTabId; label: string }> = [
    { id: 'overview', label: 'Market Overview' },
    { id: 'flow', label: 'Institutional Flow' },
    { id: 'sector', label: 'Sector Rotation' },
    { id: 'bullish', label: 'Bullish Top 20' },
    { id: 'bearish', label: 'Bearish Top 20' },
    { id: 'top3', label: 'Top 3 Setups' },
    { id: 'orderblocks', label: 'Order Block Explorer' },
    { id: 'mtf', label: 'Multi-Timeframe' },
  ];

  return (
    <div className="p-4 sm:p-6 max-w-[1550px] mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight font-sans">
            INSTITUTIONAL INTELLIGENCE & ORDER BLOCK ENGINE
          </h1>
          <p className="text-xs text-slate-400 font-mono">
            Smart Money Structure (BOS / CHOCH / OB), Derived OHLCV Money Flow & Multi-Factor Screening •{' '}
            {lastSync ? `Synced ${new Date(lastSync).toLocaleTimeString()}` : 'Syncing feeds...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <select
            value={marketFilter}
            onChange={(e) => setMarketFilter(e.target.value as any)}
            className="rounded-lg border border-slate-700 bg-[#0c1220] px-3 py-1.5 text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">All Markets ({rawInstruments.length})</option>
            <option value="indian_equities">India NSE (.NS)</option>
            <option value="stocks">US Equities (NYSE/NASDAQ)</option>
            <option value="crypto">Crypto Spot</option>
            <option value="forex">Forex Pairs</option>
            <option value="commodities">Commodities (Gold/Silver)</option>
          </select>

          <select
            value={scanTimeframe}
            onChange={(e) => setScanTimeframe(e.target.value as any)}
            className="rounded-lg border border-slate-700 bg-[#0c1220] px-2.5 py-1.5 text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="1d">Daily Scan (1D)</option>
            <option value="1h">Intraday Scan (1H)</option>
            <option value="15m">Scalp Scan (15m)</option>
          </select>

          <button
            onClick={() => setShowWeightsPanel((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0c1220] px-3 py-1.5 text-slate-300 hover:bg-slate-800"
          >
            <Sliders size={13} />
            <span>Factor Weights</span>
          </button>

          <button
            onClick={loadInstitutionalData}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh Scan</span>
          </button>
        </div>
      </div>

      {/* Adjustable Scoring Weights Panel */}
      {showWeightsPanel && (
        <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 font-mono text-xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-white uppercase">
              Multi-Factor Scoring Weights (Customizable)
            </span>
            <button
              onClick={() => setWeights(DEFAULT_SCORING_WEIGHTS)}
              className="text-emerald-400 hover:underline text-[11px]"
            >
              Reset Defaults (25/25/20/15/15)
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {(
              [
                { key: 'institutionalFlow', label: 'Inst. Flow' },
                { key: 'orderBlock', label: 'Order Block' },
                { key: 'marketStructure', label: 'BOS/CHOCH' },
                { key: 'volumeConfirmation', label: 'Volume' },
                { key: 'sectorStrength', label: 'Sector' },
              ] as Array<{ key: keyof ScoringWeights; label: string }>
            ).map((f) => (
              <div key={f.key} className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
                <div className="flex justify-between text-[11px] text-slate-300">
                  <span>{f.label}</span>
                  <strong className="text-emerald-400">{weights[f.key]}%</strong>
                </div>
                <input
                  type="range"
                  min={5}
                  max={50}
                  step={5}
                  value={weights[f.key]}
                  onChange={(e) =>
                    setWeights((prev) => ({ ...prev, [f.key]: Number(e.target.value) }))
                  }
                  className="mt-2 w-full accent-emerald-500"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-800 pb-2 font-mono text-xs">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`shrink-0 rounded-lg px-3 py-1.5 transition ${
              activeTab === t.id
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold'
                : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/20 p-4 text-xs font-mono text-rose-300">
          {error}
        </div>
      )}

      {/* TAB 1: MARKET OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono">
            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4">
              <div className="text-[11px] text-slate-400 uppercase">Verified Universe</div>
              <div className="mt-1 text-2xl font-black text-white tabular-nums">
                {scoredItems.length}
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                NSE India, US Equities, Crypto, FX & Gold
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4">
              <div className="text-[11px] text-slate-400 uppercase">Bullish / Bearish Breadth</div>
              <div className="mt-1 text-2xl font-black tabular-nums">
                <span className="text-emerald-400">
                  {scoredItems.filter((i) => i.bias === 'Bullish').length}
                </span>
                <span className="text-slate-600 mx-1.5">/</span>
                <span className="text-rose-400">
                  {scoredItems.filter((i) => i.bias === 'Bearish').length}
                </span>
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                Multi-factor bias distribution
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4">
              <div className="text-[11px] text-slate-400 uppercase">Sector Accumulation</div>
              <div className="mt-1 text-2xl font-black text-emerald-400 tabular-nums">
                {accumulationSectors.length} / {sectorFlows.length}
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                Estimated OHLCV CMF-20 &gt; 0
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4">
              <div className="text-[11px] text-slate-400 uppercase">Official Exchange FII/DII</div>
              <div className="mt-1 text-lg font-bold text-amber-300">
                {importedFiiDii.length > 0
                  ? `${importedFiiDii.length} Imported`
                  : officialFeed?.status === 'official_live'
                  ? 'Connected'
                  : 'Feed Blocked / Manual'}
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                Never fabricated when unavailable
              </div>
            </div>
          </div>

          {/* Quick Snapshots: Top 3 Opportunities + Sector Accumulation Leaders */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-3 font-mono">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-xs font-bold uppercase text-white">
                  Top 3 High-Conviction Setups
                </span>
                <button
                  onClick={() => setActiveTab('top3')}
                  className="text-[11px] text-emerald-400 hover:underline"
                >
                  Open Full Thesis →
                </button>
              </div>
              <div className="space-y-2">
                {top3Opportunities.map((item, idx) => (
                  <div
                    key={item.symbol}
                    onClick={() => inspectInOrderBlockExplorer(item.symbol, item.market)}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 p-3 cursor-pointer hover:border-emerald-500/40"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500">#{idx + 1}</span>
                        <span className="font-bold text-white">{item.symbol}</span>
                        <span
                          className={`text-[10px] font-bold ${
                            item.bias === 'Bullish' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {item.bias.toUpperCase()}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">{item.structureLabel}</div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div className="text-sm font-black text-emerald-300">
                        {item.compositeScore}/100
                      </div>
                      <div className="text-[10px] text-slate-400">R:R {item.riskRewardRatio}:1</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-3 font-mono">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-xs font-bold uppercase text-white">
                  Sector Flow Proxies (Derived OHLCV Estimate)
                </span>
                <button
                  onClick={() => setActiveTab('sector')}
                  className="text-[11px] text-emerald-400 hover:underline"
                >
                  Full Rotation →
                </button>
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {sectorFlows.slice(0, 6).map((sec) => (
                  <div
                    key={sec.symbol}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-bold text-slate-200">{sec.sector}</div>
                      <div className="text-[10px] text-slate-400">
                        {sec.name} • RelVol {sec.relativeVolume}x
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <div
                        className={`font-bold ${
                          sec.compositeFlowScore >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {sec.compositeFlowScore >= 0 ? '+' : ''}
                        {sec.compositeFlowScore} ({sec.regime})
                      </div>
                      <div className="text-[10px] text-slate-400">CMF {sec.cmf20}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: INSTITUTIONAL FLOW INTELLIGENCE */}
      {activeTab === 'flow' && (
        <div className="space-y-5 font-mono">
          {/* Official Exchange-Reported FII/DII vs Derived Estimate Disclosure */}
          <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-amber-300 uppercase">
                  1. Official Exchange-Reported FII / DII Activity
                </div>
                <p className="text-[11px] text-slate-300 mt-1">
                  {officialFeed?.status === 'official_live'
                    ? `Live feed verified from ${officialFeed.source}.`
                    : officialFeed?.reason ||
                      'Official NSE FII/DII trade logs unavailable directly from server. Never substituting fabricated figures.'}
                </p>
              </div>
              <button
                onClick={() => setShowImportBox((v) => !v)}
                className="shrink-0 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-slate-900 px-3 py-1.5 text-xs text-amber-200 hover:bg-slate-800"
              >
                <FileSpreadsheet size={14} />
                <span>Import Official NSE CSV/JSON</span>
              </button>
            </div>

            {showImportBox && (
              <div className="space-y-2 border-t border-amber-500/20 pt-3">
                <textarea
                  rows={4}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder='Paste official NSE FII/DII CSV (Category,Date,Buy Value,Sell Value,Net Value) or JSON array...'
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setShowImportBox(false)}
                    className="rounded border border-slate-700 px-3 py-1 text-xs text-slate-300"
                  >
                    Close
                  </button>
                  <button
                    onClick={handleImportFiiDii}
                    className="rounded bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950"
                  >
                    Parse Official Report
                  </button>
                </div>
              </div>
            )}

            {importedFiiDii.length > 0 && (
              <div className="overflow-x-auto border-t border-amber-500/20 pt-3">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="text-[10px] uppercase text-amber-300">
                    <tr>
                      <th className="py-1">Participant</th>
                      <th>Date</th>
                      <th>Gross Buy (₹ Cr)</th>
                      <th>Gross Sell (₹ Cr)</th>
                      <th>Net Flow (₹ Cr)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {importedFiiDii.map((r, i) => (
                      <tr key={i}>
                        <td className="py-1.5 font-bold text-white">{r.category}</td>
                        <td className="text-slate-300">{r.date}</td>
                        <td className="text-slate-200">{r.buyValueCr.toLocaleString()}</td>
                        <td className="text-slate-200">{r.sellValueCr.toLocaleString()}</td>
                        <td className={r.netValueCr >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          {r.netValueCr >= 0 ? '+' : ''}
                          {r.netValueCr.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 4 Dedicated Sub-Dashboards: Buying, Selling, Sector Accumulation, Sector Distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Institutional Buying Proxy */}
            <div className="rounded-xl border border-emerald-500/30 bg-[#0c1220] p-4 space-y-2">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-xs font-bold text-emerald-400 uppercase">
                  Institutional Buying Activity (Derived OHLCV Estimate)
                </span>
                <span className="text-[10px] text-slate-400">CMF-20 + OBV Accumulation</span>
              </div>
              <div className="divide-y divide-slate-800/60 text-xs tabular-nums">
                {scoredItems
                  .filter((i) => i.cmf20 > 0)
                  .sort((a, b) => b.cmf20 - a.cmf20)
                  .slice(0, 6)
                  .map((i) => (
                    <div
                      key={i.symbol}
                      onClick={() => inspectInOrderBlockExplorer(i.symbol, i.market)}
                      className="flex items-center justify-between py-2 cursor-pointer hover:bg-slate-900/50 px-1 rounded"
                    >
                      <div>
                        <span className="font-bold text-white">{i.symbol}</span>
                        <span className="ml-2 text-[10px] text-slate-400">{i.sector}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-emerald-400 font-bold">CMF +{i.cmf20}</span>
                        <span className="ml-2 text-[10px] text-slate-400">RelVol {i.relativeVolume}x</span>
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            {/* Institutional Selling Proxy */}
            <div className="rounded-xl border border-rose-500/30 bg-[#0c1220] p-4 space-y-2">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-xs font-bold text-rose-400 uppercase">
                  Institutional Selling Activity (Derived OHLCV Estimate)
                </span>
                <span className="text-[10px] text-slate-400">CMF-20 Distribution</span>
              </div>
              <div className="divide-y divide-slate-800/60 text-xs tabular-nums">
                {scoredItems
                  .filter((i) => i.cmf20 < 0)
                  .sort((a, b) => a.cmf20 - b.cmf20)
                  .slice(0, 6)
                  .map((i) => (
                    <div
                      key={i.symbol}
                      onClick={() => inspectInOrderBlockExplorer(i.symbol, i.market)}
                      className="flex items-center justify-between py-2 cursor-pointer hover:bg-slate-900/50 px-1 rounded"
                    >
                      <div>
                        <span className="font-bold text-white">{i.symbol}</span>
                        <span className="ml-2 text-[10px] text-slate-400">{i.sector}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-rose-400 font-bold">CMF {i.cmf20}</span>
                        <span className="ml-2 text-[10px] text-slate-400">RelVol {i.relativeVolume}x</span>
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            {/* Sector Accumulation */}
            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-2">
              <div className="text-xs font-bold text-emerald-300 uppercase border-b border-slate-800 pb-2">
                Sector Accumulation Regimes (Derived Index Proxy)
              </div>
              <div className="divide-y divide-slate-800/60 text-xs tabular-nums">
                {accumulationSectors.length === 0 ? (
                  <div className="py-4 text-slate-500">No sectors showing net accumulation.</div>
                ) : (
                  accumulationSectors.map((s) => (
                    <div key={s.symbol} className="flex items-center justify-between py-2">
                      <div>
                        <div className="font-bold text-white">{s.sector}</div>
                        <div className="text-[10px] text-slate-400">{s.name}</div>
                      </div>
                      <div className="text-right text-emerald-400 font-bold">
                        +{s.compositeFlowScore} (CMF {s.cmf20})
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Sector Distribution */}
            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-2">
              <div className="text-xs font-bold text-rose-300 uppercase border-b border-slate-800 pb-2">
                Sector Distribution Regimes (Derived Index Proxy)
              </div>
              <div className="divide-y divide-slate-800/60 text-xs tabular-nums">
                {distributionSectors.length === 0 ? (
                  <div className="py-4 text-slate-500">No sectors showing net distribution.</div>
                ) : (
                  distributionSectors.map((s) => (
                    <div key={s.symbol} className="flex items-center justify-between py-2">
                      <div>
                        <div className="font-bold text-white">{s.sector}</div>
                        <div className="text-[10px] text-slate-400">{s.name}</div>
                      </div>
                      <div className="text-right text-rose-400 font-bold">
                        {s.compositeFlowScore} (CMF {s.cmf20})
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Historical Institutional Flow Trend Chart */}
          {primaryBenchmark && primaryBenchmark.dailySeries?.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <div>
                  <h3 className="text-xs font-bold uppercase text-white">
                    14-Day Estimated Institutional Money Flow Trend ({primaryBenchmark.name})
                  </h3>
                  <p className="text-[10px] text-slate-400">
                    Derived daily Money Flow Multiplier * Volume proxy (scale -100 to +100)
                  </p>
                </div>
              </div>
              <div className="h-60 mt-3">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={primaryBenchmark.dailySeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="date" tick={{ fill: '#94a3b8', fontSize: 10 }} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} domain={[-100, 100]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        fontSize: '11px',
                      }}
                    />
                    <Bar dataKey="netFlowScore" name="Est. Flow Score">
                      {primaryBenchmark.dailySeries.map((entry, idx) => (
                        <Cell
                          key={idx}
                          fill={entry.netFlowScore >= 0 ? '#10b981' : '#f43f5e'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SECTOR ROTATION */}
      {activeTab === 'sector' && (
        <div className="rounded-xl border border-slate-800 bg-[#0c1220] overflow-hidden font-mono">
          <div className="border-b border-slate-800 px-4 py-3 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold uppercase text-white">
                Cross-Market Sector Rotation Matrix (Derived OHLCV Estimate)
              </h3>
              <p className="text-[10px] text-slate-400">
                Ranked by Chaikin Money Flow (CMF-20), OBV delta & Relative Volume across NSE India, US & Global proxies
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">Sector / Benchmark</th>
                  <th className="px-4 py-2.5">Symbol</th>
                  <th className="px-4 py-2.5">Market</th>
                  <th className="px-4 py-2.5">Last Close</th>
                  <th className="px-4 py-2.5">1D Change</th>
                  <th className="px-4 py-2.5">Rel Vol</th>
                  <th className="px-4 py-2.5">CMF (20)</th>
                  <th className="px-4 py-2.5">Flow Score</th>
                  <th className="px-4 py-2.5">Regime</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {[...sectorFlows]
                  .sort((a, b) => b.compositeFlowScore - a.compositeFlowScore)
                  .map((s) => (
                    <tr key={s.symbol} className="hover:bg-slate-900/50">
                      <td className="px-4 py-2.5 font-bold text-white">{s.sector}</td>
                      <td className="px-4 py-2.5 text-slate-300">{s.symbol}</td>
                      <td className="px-4 py-2.5 text-slate-400 uppercase text-[10px]">{s.market}</td>
                      <td className="px-4 py-2.5 text-slate-200">{s.latestPrice.toLocaleString()}</td>
                      <td
                        className={`px-4 py-2.5 font-bold ${
                          s.priceChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {s.priceChangePct >= 0 ? '+' : ''}
                        {s.priceChangePct}%
                      </td>
                      <td className="px-4 py-2.5 text-slate-300">{s.relativeVolume}x</td>
                      <td className="px-4 py-2.5 text-slate-200">{s.cmf20}</td>
                      <td
                        className={`px-4 py-2.5 font-bold ${
                          s.compositeFlowScore >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {s.compositeFlowScore >= 0 ? '+' : ''}
                        {s.compositeFlowScore}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`text-[11px] font-bold ${
                            s.regime === 'Accumulation'
                              ? 'text-emerald-400'
                              : s.regime === 'Distribution'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {s.regime}
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4 & TAB 5: TOP 20 BULLISH & BEARISH SCANNERS */}
      {(activeTab === 'bullish' || activeTab === 'bearish') && (
        <div className="rounded-xl border border-slate-800 bg-[#0c1220] overflow-hidden font-mono">
          <div className="border-b border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3
                className={`text-xs font-bold uppercase ${
                  activeTab === 'bullish' ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {activeTab === 'bullish'
                  ? 'Top 20 Bullish Institutional Watchlist'
                  : 'Top 20 Bearish Institutional Watchlist'}
              </h3>
              <p className="text-[10px] text-slate-400">
                Multi-factor ranking: {weights.institutionalFlow}% Flow (Est.) • {weights.orderBlock}% Order Block •{' '}
                {weights.marketStructure}% Structure • {weights.volumeConfirmation}% Vol • {weights.sectorStrength}% Sector
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">#</th>
                  <th className="px-3 py-2.5">Symbol</th>
                  <th className="px-3 py-2.5">Market</th>
                  <th className="px-3 py-2.5">Price</th>
                  <th className="px-3 py-2.5">Chg%</th>
                  <th className="px-3 py-2.5">RelVol</th>
                  <th className="px-3 py-2.5">CMF20</th>
                  <th className="px-3 py-2.5">Structure</th>
                  <th className="px-3 py-2.5">Score</th>
                  <th className="px-3 py-2.5 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {(activeTab === 'bullish' ? bullishTop20 : bearishTop20).map((item, idx) => {
                  const score = activeTab === 'bullish' ? item.bullishScore : item.bearishScore;
                  const ccy = item.currency === 'INR' ? '₹' : '$';
                  return (
                    <tr key={item.symbol} className="hover:bg-slate-900/50">
                      <td className="px-3 py-2.5 text-slate-500">{idx + 1}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-white">{item.symbol}</div>
                        <div className="text-[10px] text-slate-400">{item.sector}</div>
                      </td>
                      <td className="px-3 py-2.5 text-[10px] uppercase text-slate-400">{item.market}</td>
                      <td className="px-3 py-2.5 text-slate-200">
                        {ccy}
                        {item.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                      </td>
                      <td
                        className={`px-3 py-2.5 font-bold ${
                          item.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {item.changePercent >= 0 ? '+' : ''}
                        {item.changePercent}%
                      </td>
                      <td className="px-3 py-2.5 text-slate-300">{item.relativeVolume}x</td>
                      <td className="px-3 py-2.5 text-slate-300">{item.cmf20}</td>
                      <td className="px-3 py-2.5 text-slate-300 max-w-[200px] truncate">
                        {item.structureLabel}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`font-black ${
                            activeTab === 'bullish' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {score}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          onClick={() => inspectInOrderBlockExplorer(item.symbol, item.market)}
                          className="rounded border border-cyan-500/40 px-2 py-1 text-[10px] text-cyan-300 hover:bg-cyan-500/10"
                        >
                          OB Chart
                        </button>
                        <button
                          onClick={() =>
                            onNavigate('mt5-terminal', { symbol: item.symbol, market: item.market })
                          }
                          className="rounded border border-emerald-500/40 px-2 py-1 text-[10px] text-emerald-300 hover:bg-emerald-500/10"
                        >
                          Trade
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 6: TOP 3 OPPORTUNITIES + GEMINI ANALYST */}
      {activeTab === 'top3' && (
        <div className="space-y-4 font-mono">
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-[11px] text-slate-300">
            Top 3 Opportunities rank setups by multi-factor confluence, active Order Block proximity, and R:R discipline. Quantitative research aid only — no outcome is guaranteed.
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {top3Opportunities.map((item, idx) => {
              const ccy = item.currency === 'INR' ? '₹' : '$';
              const aiReport = aiAnalyses[item.symbol];
              return (
                <div
                  key={item.symbol}
                  className="rounded-xl border border-slate-800 bg-[#0c1220] p-5 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between border-b border-slate-800 pb-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-400">#{idx + 1}</span>
                          <span className="text-lg font-black text-white">{item.symbol}</span>
                          <span
                            className={`text-xs font-bold ${
                              item.bias === 'Bullish' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {item.bias.toUpperCase()}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {item.name} • {item.sector}
                        </div>
                      </div>
                      <div className="text-right tabular-nums">
                        <div className="text-xl font-black text-emerald-300">
                          {item.compositeScore}
                        </div>
                        <div className="text-[10px] text-slate-400">Score / 100</div>
                      </div>
                    </div>

                    {/* Key Trade Geometry */}
                    <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                      <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
                        <div className="text-[10px] text-slate-400">Entry / OB Zone</div>
                        <div className="font-bold text-white mt-0.5">{item.entryZone}</div>
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
                        <div className="text-[10px] text-slate-400">Stop Loss (Invalid.)</div>
                        <div className="font-bold text-rose-400 mt-0.5">
                          {ccy}
                          {item.stopLoss}
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
                        <div className="text-[10px] text-slate-400">Targets (T1 / T2)</div>
                        <div className="font-bold text-emerald-400 mt-0.5">
                          {ccy}
                          {item.targets[0]} / {ccy}
                          {item.targets[1]}
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
                        <div className="text-[10px] text-slate-400">Est. Risk : Reward</div>
                        <div className="font-bold text-cyan-300 mt-0.5">1 : {item.riskRewardRatio}</div>
                      </div>
                    </div>

                    {/* Factor Breakdown Bars */}
                    <div className="space-y-1.5 text-[11px]">
                      <div className="flex justify-between text-slate-400">
                        <span>Flow (Est.): {item.factorBreakdown.institutionalFlow}</span>
                        <span>OB: {item.factorBreakdown.orderBlock}</span>
                        <span>Struct: {item.factorBreakdown.marketStructure}</span>
                      </div>
                    </div>

                    {/* Disclosures */}
                    {item.conflictingSignals.length > 0 && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2.5 text-[10px] text-amber-200 space-y-1">
                        <div className="font-bold uppercase">Conflicting Signals Disclosed:</div>
                        {item.conflictingSignals.map((sig, sIdx) => (
                          <div key={sIdx}>• {sig}</div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-800">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => inspectInOrderBlockExplorer(item.symbol, item.market)}
                        className="rounded-lg border border-slate-700 py-2 text-[11px] text-slate-200 hover:bg-slate-800"
                      >
                        Inspect Order Blocks
                      </button>
                      <button
                        onClick={() => handleAskGeminiForSetup(item)}
                        disabled={aiLoadingSymbol === item.symbol}
                        className="flex items-center justify-center gap-1 rounded-lg bg-emerald-500 py-2 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <Sparkles size={12} />
                        <span>
                          {aiLoadingSymbol === item.symbol ? 'Synthesizing...' : 'Gemini Analyst'}
                        </span>
                      </button>
                    </div>

                    {aiReport && (
                      <div className="rounded-lg border border-emerald-500/30 bg-slate-950/90 p-3 text-[11px] space-y-1.5 font-sans">
                        <div className="font-bold text-emerald-400 font-mono uppercase">
                          10-Point Gemini Setup Thesis
                        </div>
                        <p className="text-slate-300">
                          <strong>Bias:</strong> {aiReport.marketBias}
                        </p>
                        <p className="text-slate-300">
                          <strong>Flow Context:</strong> {aiReport.institutionalFlowContext}
                        </p>
                        <p className="text-slate-300">
                          <strong>Order Block:</strong> {aiReport.orderBlockAnalysis}
                        </p>
                        <p className="text-slate-300">
                          <strong>Entry Trigger:</strong> {aiReport.entryConditions}
                        </p>
                        <p className="text-slate-300">
                          <strong>Invalidation:</strong> {aiReport.setupInvalidation}
                        </p>
                        <p className="text-[10px] text-slate-400 border-t border-slate-800 pt-1">
                          {aiReport.confidenceAssessment}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 7: ORDER BLOCK EXPLORER + BACKTEST VALIDATION */}
      {activeTab === 'orderblocks' && (
        <div className="space-y-5 font-mono">
          {/* Controls */}
          <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={obSymbol}
                onChange={(e) => setObSymbol(e.target.value.toUpperCase())}
                placeholder="Symbol e.g. RELIANCE.NS"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none w-40"
              />
              <select
                value={obMarket}
                onChange={(e) => setObMarket(e.target.value as MarketType)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="indian_equities">India NSE (.NS)</option>
                <option value="stocks">US Equities</option>
                <option value="crypto">Crypto Spot</option>
                <option value="forex">Forex</option>
                <option value="commodities">Commodities (Gold/Silver)</option>
              </select>
              <button
                onClick={() => loadOrderBlockSymbol(obSymbol, obMarket, obTimeframe)}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                Scan OBs
              </button>
            </div>

            <div className="flex items-center gap-1">
              {OB_TIMEFRAMES.map((item) => (
                <button
                  key={item.tf}
                  onClick={() => setObTimeframe(item.tf)}
                  className={`rounded px-2.5 py-1 text-xs transition ${
                    obTimeframe === item.tf
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 font-bold'
                      : 'text-slate-400 hover:bg-slate-800'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Interactive Order Block Chart */}
          <FinancialChart
            candles={obCandles}
            symbol={obSymbol}
            market={obMarket}
            provider={obProvider}
            selectedInterval={obTimeframe}
            onSelectInterval={setObTimeframe}
            height={460}
            loading={obLoading}
            error={obError}
            orderBlocks={obAnalysis.orderBlocks.slice(0, 8)}
            userId={userId}
            onTradeAction={() => onNavigate('mt5-terminal', { symbol: obSymbol, market: obMarket })}
          />

          {/* Summary Banner */}
          <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 text-xs text-slate-200 font-sans">
            <strong className="text-emerald-400 font-mono uppercase">Structural Summary: </strong>
            {obAnalysis.summary}
          </div>

          {/* Detected Order Blocks Table */}
          <div className="rounded-xl border border-slate-800 bg-[#0c1220] overflow-hidden">
            <div className="border-b border-slate-800 px-4 py-3 text-xs font-bold uppercase text-white">
              Detected Order Blocks ({obAnalysis.orderBlocks.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="border-b border-slate-800 bg-slate-950/40 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Formed</th>
                    <th className="px-3 py-2">Zone (Low – High)</th>
                    <th className="px-3 py-2">Invalidation</th>
                    <th className="px-3 py-2">Confirmation</th>
                    <th className="px-3 py-2">Retest Status</th>
                    <th className="px-3 py-2">Vol Confirm</th>
                    <th className="px-3 py-2">Score</th>
                    <th className="px-3 py-2">Explanation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {obAnalysis.orderBlocks.map((ob) => (
                    <tr key={ob.id} className="hover:bg-slate-900/50">
                      <td
                        className={`px-3 py-2 font-bold ${
                          ob.type === 'BULLISH_OB' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {ob.type === 'BULLISH_OB' ? 'Bullish OB' : 'Bearish OB'}
                      </td>
                      <td className="px-3 py-2 text-slate-400 text-[11px]">{ob.formationDate}</td>
                      <td className="px-3 py-2 text-white">
                        {ob.bottom.toFixed(2)} – {ob.top.toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-rose-300">{ob.invalidationLevel.toFixed(2)}</td>
                      <td className="px-3 py-2 text-cyan-300 text-[11px]">
                        {ob.confirmationStatus.replace(/_/g, ' ')}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`text-[11px] font-bold ${
                            ob.retestStatus === 'INVALIDATED'
                              ? 'text-slate-500 line-through'
                              : ob.retestStatus === 'RETESTED_HOLDING'
                              ? 'text-emerald-400'
                              : 'text-amber-300'
                          }`}
                        >
                          {ob.retestStatus.replace(/_/g, ' ')} ({ob.retestCount})
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-300">
                        {ob.volumeConfirmed ? `Yes (${ob.volumeRatio}x)` : `No (${ob.volumeRatio}x)`}
                      </td>
                      <td className="px-3 py-2 font-bold text-white">{ob.confluenceScore}</td>
                      <td className="px-3 py-2 text-[11px] text-slate-400 font-sans max-w-xs">
                        {ob.explanation}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Structure Events & Liquidity Pools */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-2">
              <div className="text-xs font-bold uppercase text-white border-b border-slate-800 pb-2">
                BOS / CHOCH Market Structure Events
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
                {obAnalysis.structureEvents.length === 0 ? (
                  <div className="text-slate-500">No major BOS/CHOCH breaks in lookback window.</div>
                ) : (
                  obAnalysis.structureEvents.map((ev) => (
                    <div key={ev.id} className="rounded border border-slate-800 bg-slate-900/50 p-2.5">
                      <div className="flex justify-between">
                        <span
                          className={`font-bold ${
                            ev.type.includes('BULLISH') ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {ev.type.replace(/_/g, ' ')}
                        </span>
                        <span className="text-[10px] text-slate-400">{ev.date}</span>
                      </div>
                      <p className="text-[11px] text-slate-300 font-sans mt-1">{ev.description}</p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-2">
              <div className="text-xs font-bold uppercase text-white border-b border-slate-800 pb-2">
                Liquidity Pools, Sweeps & Supply/Demand Zones
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
                {obAnalysis.liquidityZones.length === 0 ? (
                  <div className="text-slate-500">No clustered liquidity zones detected.</div>
                ) : (
                  obAnalysis.liquidityZones.map((lz) => (
                    <div key={lz.id} className="rounded border border-slate-800 bg-slate-900/50 p-2.5">
                      <div className="flex justify-between">
                        <span className="font-bold text-cyan-300">{lz.type.replace(/_/g, ' ')}</span>
                        <span className="text-[10px] text-slate-400">{lz.date}</span>
                      </div>
                      <p className="text-[11px] text-slate-300 font-sans mt-1">{lz.description}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Institutional & Order Block Backtesting Validation */}
          <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-xs font-bold uppercase text-white">
                  Order Block & Institutional Strategy Backtest Validation
                </h3>
                <p className="text-[10px] text-slate-400">
                  Zero-look-ahead sequential simulation over {obCandles.length} verified candles for {obSymbol} ({obTimeframe})
                </p>
              </div>
              <select
                value={btStrategy}
                onChange={(e) => setBtStrategy(e.target.value as InstitutionalStrategyType)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
              >
                <option value="bullish_ob_retest">Bullish Order Block Retest</option>
                <option value="bearish_ob_retest">Bearish Order Block Short Retest</option>
                <option value="institutional_flow_confirm">Institutional Flow Confirmation</option>
                <option value="top3_multi_factor">Top 3 Confluence Strategy</option>
                <option value="multi_timeframe_ob">Multi-Timeframe Trend + OB</option>
              </select>
            </div>

            {btResult && (
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 text-xs tabular-nums">
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <div className="text-[10px] text-slate-400">Total Trades</div>
                  <div className="text-lg font-bold text-white mt-0.5">{btResult.totalTrades}</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <div className="text-[10px] text-slate-400">Win Rate</div>
                  <div className="text-lg font-bold text-emerald-400 mt-0.5">{btResult.winRate}%</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <div className="text-[10px] text-slate-400">Avg R:R</div>
                  <div className="text-lg font-bold text-cyan-300 mt-0.5">{btResult.avgRiskReward}</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <div className="text-[10px] text-slate-400">Profit Factor</div>
                  <div className="text-lg font-bold text-white mt-0.5">{btResult.profitFactor}</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <div className="text-[10px] text-slate-400">Max Drawdown</div>
                  <div className="text-lg font-bold text-rose-400 mt-0.5">
                    {btResult.maxDrawdownPercent}%
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
                  <div className="text-[10px] text-slate-400">Net Return</div>
                  <div
                    className={`text-lg font-bold mt-0.5 ${
                      btResult.netReturnPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {btResult.netReturnPercent >= 0 ? '+' : ''}
                    {btResult.netReturnPercent}%
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 8: MULTI-TIMEFRAME CONFLUENCE MATRIX */}
      {activeTab === 'mtf' && (
        <div className="space-y-4 font-mono">
          <div className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={obSymbol}
                onChange={(e) => setObSymbol(e.target.value.toUpperCase())}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white w-40"
              />
              <select
                value={obMarket}
                onChange={(e) => setObMarket(e.target.value as MarketType)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="indian_equities">India NSE (.NS)</option>
                <option value="stocks">US Equities</option>
                <option value="crypto">Crypto Spot</option>
                <option value="forex">Forex</option>
                <option value="commodities">Commodities</option>
              </select>
              <button
                onClick={() => loadMultiTimeframe(obSymbol, obMarket)}
                disabled={mtfLoading}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                {mtfLoading ? 'Evaluating...' : 'Evaluate 15m / 1H / 4H / 1D'}
              </button>
            </div>
            <span className="text-xs text-slate-400">
              Synchronized Higher & Lower Timeframe Order Block Confluence
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {mtfResults.map((row) => (
              <div
                key={row.timeframe}
                className="rounded-xl border border-slate-800 bg-[#0c1220] p-4 space-y-3"
              >
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <div>
                    <span className="text-sm font-black text-white">{row.timeframe.toUpperCase()}</span>
                    <span className="ml-2 text-[10px] text-slate-400">{row.provider}</span>
                  </div>
                  <span
                    className={`text-xs font-bold ${
                      row.analysis.marketBias === 'Bullish'
                        ? 'text-emerald-400'
                        : row.analysis.marketBias === 'Bearish'
                        ? 'text-rose-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {row.analysis.marketBias}
                  </span>
                </div>

                {row.error ? (
                  <div className="text-xs text-rose-300">{row.error}</div>
                ) : (
                  <div className="space-y-2 text-xs">
                    <p className="text-[11px] text-slate-300 font-sans">{row.analysis.summary}</p>
                    <div className="grid grid-cols-2 gap-2 tabular-nums">
                      <div className="rounded border border-slate-800 bg-slate-900/60 p-2">
                        <div className="text-[10px] text-emerald-400">Nearest Bullish OB</div>
                        <div className="font-bold text-white mt-0.5">
                          {row.analysis.nearestBullishOB
                            ? `${row.analysis.nearestBullishOB.bottom.toFixed(2)} – ${row.analysis.nearestBullishOB.top.toFixed(2)}`
                            : 'None Active'}
                        </div>
                      </div>
                      <div className="rounded border border-slate-800 bg-slate-900/60 p-2">
                        <div className="text-[10px] text-rose-400">Nearest Bearish OB</div>
                        <div className="font-bold text-white mt-0.5">
                          {row.analysis.nearestBearishOB
                            ? `${row.analysis.nearestBearishOB.bottom.toFixed(2)} – ${row.analysis.nearestBearishOB.top.toFixed(2)}`
                            : 'None Active'}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
