import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Coins,
  Edit3,
  Layers,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  Sliders,
  X,
} from 'lucide-react';
import { FinancialChart, SymbolOption } from '../FinancialChart';
import { binanceWS, getMarketCandles, getMarketQuote } from '../../services/marketApi';
import { mt5Broker } from '../../services/brokerAdapter';
import {
  calculatePositionPnl,
  calculateRequiredMargin,
  calculateSpreadCost,
  getInstrumentSpec,
} from '../../services/instrumentSpecs';
import { analyzeOrderBlocks } from '../../services/orderBlockEngine';
import { Candle, MarketQuote, MarketType, OrderBlock, Timeframe } from '../../types/market';
import { OrderSide, OrderType, PaperAccount, PaperOrder, PaperPosition } from '../../types/trading';

interface MT5TerminalViewProps {
  userId: string;
  initialInstrument?: {
    symbol: string;
    market: string;
    size?: number;
    stopLoss?: number;
    takeProfit?: number;
  };
}

interface WatchInstrument {
  symbol: string;
  name: string;
  market: MarketType;
}

const MARKET_WATCH_LIST: WatchInstrument[] = [
  { symbol: 'XAUUSD', name: 'Spot Gold / USD', market: 'commodities' },
  { symbol: 'XAGUSD', name: 'Spot Silver / USD', market: 'commodities' },
  { symbol: 'BTC', name: 'Bitcoin / USDT', market: 'crypto' },
  { symbol: 'ETH', name: 'Ethereum / USDT', market: 'crypto' },
  { symbol: 'SOL', name: 'Solana / USDT', market: 'crypto' },
  { symbol: 'EUR/USD', name: 'Euro / US Dollar', market: 'forex' },
  { symbol: 'GBP/USD', name: 'Pound / US Dollar', market: 'forex' },
  { symbol: 'USD/JPY', name: 'US Dollar / Yen', market: 'forex' },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'stocks' },
  { symbol: 'AAPL', name: 'Apple Inc.', market: 'stocks' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', market: 'stocks' },
  { symbol: 'SPY', name: 'SPDR S&P 500', market: 'stocks' },
  { symbol: 'RELIANCE.NS', name: 'Reliance Ind. (NSE)', market: 'indian_equities' },
  { symbol: 'TCS.NS', name: 'TCS Ltd (NSE)', market: 'indian_equities' },
  { symbol: 'HDFCBANK.NS', name: 'HDFC Bank (NSE)', market: 'indian_equities' },
];

export const MT5TerminalView: React.FC<MT5TerminalViewProps> = ({ userId, initialInstrument }) => {
  const [selectedSymbol, setSelectedSymbol] = useState(initialInstrument?.symbol || 'XAUUSD');
  const [selectedMarket, setSelectedMarket] = useState<MarketType>(
    (initialInstrument?.market as MarketType) || 'commodities'
  );
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [watchFilter, setWatchFilter] = useState('');
  const [watchQuotes, setWatchQuotes] = useState<Record<string, MarketQuote>>({});

  // Chart & Data State
  const [quote, setQuote] = useState<MarketQuote | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [providerName, setProviderName] = useState('');
  const [supportedIntervals, setSupportedIntervals] = useState<Timeframe[] | undefined>(undefined);
  const [dataType, setDataType] = useState<any>('live');
  const [dataFreshness, setDataFreshness] = useState<string>('fresh');
  const [aggregatedFrom, setAggregatedFrom] = useState<string | undefined>(undefined);
  const [chartLoading, setChartLoading] = useState(true);
  const [chartError, setChartError] = useState<string | null>(null);
  const [showOrderBlocksOverlay, setShowOrderBlocksOverlay] = useState(true);

  // Account & Broker State
  const [account, setAccount] = useState<PaperAccount | null>(null);
  const [positions, setPositions] = useState<PaperPosition[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PaperOrder[]>([]);
  const [orderHistory, setOrderHistory] = useState<PaperOrder[]>([]);
  const [toolboxTab, setToolboxTab] = useState<'positions' | 'pending' | 'history'>('positions');
  const [mobileShowOrderPanel, setMobileShowOrderPanel] = useState(false);

  // Order Ticket State
  const spec = useMemo(() => getInstrumentSpec(selectedSymbol), [selectedSymbol]);
  const [side, setSide] = useState<OrderSide>('BUY');
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [lots, setLots] = useState<string>(
    initialInstrument?.size ? String(initialInstrument.size) : String(spec.minLot)
  );
  const [entryPriceInput, setEntryPriceInput] = useState<string>('');
  const [stopLossInput, setStopLossInput] = useState<string>(
    initialInstrument?.stopLoss ? String(initialInstrument.stopLoss) : ''
  );
  const [takeProfitInput, setTakeProfitInput] = useState<string>(
    initialInstrument?.takeProfit ? String(initialInstrument.takeProfit) : ''
  );
  const [confirmRequired, setConfirmRequired] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Modify & Partial Close Modal State
  const [modifyPos, setModifyPos] = useState<PaperPosition | null>(null);
  const [modSl, setModSl] = useState('');
  const [modTp, setModTp] = useState('');
  const [partialPos, setPartialPos] = useState<PaperPosition | null>(null);
  const [partialLots, setPartialLots] = useState('');

  const orderSectionRef = useRef<HTMLDivElement>(null);

  // Sync spec defaults when symbol switches
  useEffect(() => {
    const s = getInstrumentSpec(selectedSymbol);
    setLots(String(s.minLot));
    setEntryPriceInput('');
    setStopLossInput('');
    setTakeProfitInput('');
    setConfirmRequired(false);
  }, [selectedSymbol]);

  const loadBrokerState = async () => {
    if (!userId) return;
    try {
      const [acc, pos, pend, hist] = await Promise.all([
        mt5Broker.getAccount(userId),
        mt5Broker.getPositions(userId),
        mt5Broker.getPendingOrders(userId),
        mt5Broker.getOrderHistory(userId),
      ]);
      setAccount(acc);
      setPositions(pos);
      setPendingOrders(pend);
      setOrderHistory(hist);
    } catch {
      // ignore initial sync issues
    }
  };

  useEffect(() => {
    loadBrokerState();
  }, [userId]);

  // Preload watch quotes in background
  useEffect(() => {
    let active = true;
    const loadWatchBatch = async () => {
      const subset = MARKET_WATCH_LIST.slice(0, 8);
      const settled = await Promise.allSettled(
        subset.map((w) => getMarketQuote(w.symbol, w.market))
      );
      if (!active) return;
      const map: Record<string, MarketQuote> = {};
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          map[subset[idx].symbol] = res.value;
        }
      });
      setWatchQuotes((prev) => ({ ...prev, ...map }));
    };
    loadWatchBatch();
    return () => {
      active = false;
    };
  }, []);

  // Load selected symbol quote + candles + WebSocket ticks
  useEffect(() => {
    let mounted = true;
    const load = async () => {
      setChartLoading(true);
      setChartError(null);
      try {
        const [q, cRes] = await Promise.all([
          getMarketQuote(selectedSymbol, selectedMarket),
          getMarketCandles(selectedSymbol, selectedMarket, timeframe, 180),
        ]);
        if (!mounted) return;
        setQuote(q);
        setWatchQuotes((prev) => ({ ...prev, [selectedSymbol]: q }));
        setCandles(cRes.candles || []);
        setProviderName(cRes.provider || q.provider);
        setSupportedIntervals(cRes.supportedIntervals);
        setDataType(cRes.dataType || q.dataType);
        setDataFreshness(cRes.dataFreshness || q.dataFreshness);
        setAggregatedFrom(cRes.aggregatedFrom);
        if (cRes.unavailableReason) setChartError(cRes.unavailableReason);
      } catch (err: any) {
        if (mounted) setChartError(err?.message || 'Market feed unavailable');
      } finally {
        if (mounted) setChartLoading(false);
      }
    };
    load();

    let unsub: (() => void) | undefined;
    const isWsSupported = selectedMarket === 'crypto' || selectedSymbol === 'XAUUSD';
    if (isWsSupported) {
      const wsSym = selectedSymbol === 'XAUUSD' ? 'PAXG' : selectedSymbol;
      unsub = binanceWS.subscribe(wsSym, (livePrice) => {
        if (!mounted) return;
        setQuote((prev) =>
          prev
            ? {
                ...prev,
                price: livePrice,
                close: livePrice,
                bid: Number((livePrice - (selectedSymbol === 'XAUUSD' ? 0.25 : 0)).toFixed(spec.digits)),
                ask: Number((livePrice + (selectedSymbol === 'XAUUSD' ? 0.25 : 0)).toFixed(spec.digits)),
                timestamp: Date.now(),
              }
            : prev
        );
        setWatchQuotes((prev) =>
          prev[selectedSymbol] ? { ...prev, [selectedSymbol]: { ...prev[selectedSymbol], price: livePrice } } : prev
        );
        setCandles((prev) => {
          if (!prev || prev.length === 0) return prev;
          const next = [...prev];
          const last = { ...next[next.length - 1] };
          last.close = livePrice;
          if (livePrice > last.high) last.high = livePrice;
          if (livePrice < last.low) last.low = livePrice;
          next[next.length - 1] = last;
          return next;
        });
      });
    }

    return () => {
      mounted = false;
      if (unsub) unsub();
    };
  }, [selectedSymbol, selectedMarket, timeframe, spec.digits]);

  // Derived Bid / Ask
  const halfSpread = (spec.defaultSpreadPoints * Math.pow(10, -spec.digits)) / 2;
  const currentMid = quote?.price || candles[candles.length - 1]?.close || 0;
  const bid = quote?.bid ?? (currentMid > 0 ? Number((currentMid - halfSpread).toFixed(spec.digits)) : 0);
  const ask = quote?.ask ?? (currentMid > 0 ? Number((currentMid + halfSpread).toFixed(spec.digits)) : 0);
  const spreadPoints = currentMid > 0 ? Math.round((ask - bid) / Math.pow(10, -spec.digits)) : spec.defaultSpreadPoints;

  // Live mark-to-market positions & account equity
  const livePositions = useMemo(() => {
    return positions.map((pos) => {
      const q = pos.symbol === selectedSymbol ? quote : watchQuotes[pos.symbol];
      const markPrice = q?.price || pos.currentPrice;
      const pSpec = getInstrumentSpec(pos.symbol);
      const { netPnl, pnlPercent } = calculatePositionPnl(
        pSpec,
        pos.side,
        pos.averageEntryPrice,
        markPrice,
        pos.quantity
      );
      return {
        ...pos,
        currentPrice: markPrice,
        unrealizedPnl: netPnl,
        unrealizedPnlPercent: pnlPercent,
      };
    });
  }, [positions, quote, watchQuotes, selectedSymbol]);

  const totalUnrealizedPnl = useMemo(
    () => livePositions.reduce((sum, p) => sum + p.unrealizedPnl, 0),
    [livePositions]
  );
  const liveEquity = (account?.balance ?? 10000) + totalUnrealizedPnl;
  const usedMargin = account?.margin ?? 0;
  const freeMargin = liveEquity - usedMargin;
  const marginLevel = usedMargin > 0 ? (liveEquity / usedMargin) * 100 : 0;

  // Order Blocks overlay
  const orderBlockAnalysis = useMemo(
    () => analyzeOrderBlocks(candles, selectedSymbol, timeframe),
    [candles, selectedSymbol, timeframe]
  );
  const activeOrderBlocks: OrderBlock[] = useMemo(
    () =>
      showOrderBlocksOverlay
        ? orderBlockAnalysis.orderBlocks.filter((o) => o.retestStatus !== 'INVALIDATED').slice(0, 6)
        : [],
    [showOrderBlocksOverlay, orderBlockAnalysis]
  );

  // Order Ticket live financial calculations
  const parsedLots = Math.max(0, parseFloat(lots) || 0);
  const effectiveEntry =
    orderType === 'MARKET'
      ? side === 'BUY'
        ? ask
        : bid
      : parseFloat(entryPriceInput) || (side === 'BUY' ? ask : bid);

  const parsedSl = stopLossInput ? parseFloat(stopLossInput) : undefined;
  const parsedTp = takeProfitInput ? parseFloat(takeProfitInput) : undefined;
  const leverage = account?.leverage || 100;

  const estSpreadCost = calculateSpreadCost(spec, parsedLots);
  const estCommission = Number((spec.commissionPerLot * parsedLots).toFixed(2));
  const estMargin = calculateRequiredMargin(spec, parsedLots, effectiveEntry, leverage);

  const potentialLoss =
    parsedSl && effectiveEntry > 0 && parsedLots > 0
      ? Math.abs(effectiveEntry - parsedSl) * parsedLots * spec.contractSize
      : 0;
  const potentialProfit =
    parsedTp && effectiveEntry > 0 && parsedLots > 0
      ? Math.abs(parsedTp - effectiveEntry) * parsedLots * spec.contractSize
      : 0;
  const riskReward = potentialLoss > 0 && potentialProfit > 0 ? Number((potentialProfit / potentialLoss).toFixed(2)) : 0;

  const handleDirectionChange = (newSide: OrderSide) => {
    setSide(newSide);
    if (orderType === 'BUY_LIMIT' && newSide === 'SELL') setOrderType('SELL_LIMIT');
    if (orderType === 'SELL_LIMIT' && newSide === 'BUY') setOrderType('BUY_LIMIT');
    if (orderType === 'BUY_STOP' && newSide === 'SELL') setOrderType('SELL_STOP');
    if (orderType === 'SELL_STOP' && newSide === 'BUY') setOrderType('BUY_STOP');
  };

  const handleOrderTypeChange = (newType: OrderType) => {
    setOrderType(newType);
    if (newType.startsWith('BUY')) setSide('BUY');
    if (newType.startsWith('SELL')) setSide('SELL');
    if (newType !== 'MARKET' && !entryPriceInput && currentMid > 0) {
      setEntryPriceInput(currentMid.toFixed(spec.digits));
    }
  };

  const validateOrder = (): string | null => {
    if (!quote?.isTradableInPaper) {
      return `Execution blocked: ${selectedSymbol} feed is reference-only (${quote?.provider || 'unverified'}).`;
    }
    if (effectiveEntry <= 0) return 'Valid market price unavailable. Wait for quote sync.';
    if (parsedLots < spec.minLot || parsedLots > spec.maxLot) {
      return `Volume must be between ${spec.minLot} and ${spec.maxLot} lots.`;
    }
    if (parsedSl) {
      if (side === 'BUY' && parsedSl >= effectiveEntry) return 'BUY Stop Loss must be below entry price.';
      if (side === 'SELL' && parsedSl <= effectiveEntry) return 'SELL Stop Loss must be above entry price.';
    }
    if (parsedTp) {
      if (side === 'BUY' && parsedTp <= effectiveEntry) return 'BUY Take Profit must be above entry price.';
      if (side === 'SELL' && parsedTp >= effectiveEntry) return 'SELL Take Profit must be below entry price.';
    }
    return null;
  };

  const handleSubmitOrder = async () => {
    const err = validateOrder();
    if (err) {
      setFeedback({ type: 'error', text: err });
      setConfirmRequired(false);
      return;
    }

    if (!confirmRequired) {
      setConfirmRequired(true);
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const placed = await mt5Broker.placeOrder(
        userId,
        {
          symbol: selectedSymbol,
          side,
          orderType,
          lots: parsedLots,
          price: orderType === 'MARKET' ? undefined : effectiveEntry,
          stopLoss: parsedSl,
          takeProfit: parsedTp,
        },
        side === 'BUY' ? ask : bid
      );
      setConfirmRequired(false);
      setFeedback({
        type: 'success',
        text: `Ticket #${placed.ticket} ${placed.orderType} ${placed.side} ${placed.quantity} lots @ ${(
          placed.executedPrice || placed.price
        ).toFixed(spec.digits)} confirmed (Paper Sandbox).`,
      });
      await loadBrokerState();
    } catch (e: any) {
      setFeedback({ type: 'error', text: e?.message || 'Order execution rejected.' });
      setConfirmRequired(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleChartModifyPosition = async (ticket: number, sl?: number, tp?: number) => {
    try {
      const ok = await mt5Broker.modifyPosition(userId, ticket, sl, tp);
      if (ok) {
        setFeedback({ type: 'success', text: `Position #${ticket} SL/TP updated on chart.` });
        await loadBrokerState();
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: e?.message || 'Failed to modify SL/TP.' });
    }
  };

  const handleClosePosition = async (pos: PaperPosition) => {
    try {
      await mt5Broker.closePosition(userId, pos.ticket!, pos.currentPrice);
      setFeedback({ type: 'success', text: `Closed position #${pos.ticket} @ ${pos.currentPrice.toFixed(spec.digits)}.` });
      await loadBrokerState();
    } catch (e: any) {
      setFeedback({ type: 'error', text: e?.message || 'Failed to close position.' });
    }
  };

  const handlePartialClose = async () => {
    if (!partialPos?.ticket) return;
    const qty = parseFloat(partialLots);
    try {
      await mt5Broker.partialClosePosition(userId, partialPos.ticket, qty, partialPos.currentPrice);
      setPartialPos(null);
      setFeedback({ type: 'success', text: `Partially closed ${qty} lots of #${partialPos.ticket}.` });
      await loadBrokerState();
    } catch (e: any) {
      setFeedback({ type: 'error', text: e?.message || 'Partial close failed.' });
    }
  };

  const handleSaveModifyModal = async () => {
    if (!modifyPos?.ticket) return;
    const sl = modSl ? parseFloat(modSl) : undefined;
    const tp = modTp ? parseFloat(modTp) : undefined;
    await handleChartModifyPosition(modifyPos.ticket, sl, tp);
    setModifyPos(null);
  };

  const handleLeverageChange = async (lev: number) => {
    await mt5Broker.updateAccountLeverage(userId, lev);
    await loadBrokerState();
  };

  const filteredWatch = MARKET_WATCH_LIST.filter(
    (w) =>
      w.symbol.toLowerCase().includes(watchFilter.toLowerCase()) ||
      w.name.toLowerCase().includes(watchFilter.toLowerCase())
  );

  const symbolOptions: SymbolOption[] = MARKET_WATCH_LIST.map((w) => ({
    symbol: w.symbol,
    name: w.name,
    market: w.market,
  }));

  const ccySymbol = spec.quoteCurrency === 'INR' ? '₹' : '$';

  return (
    <div className="p-3 sm:p-4 max-w-[1600px] mx-auto space-y-3">
      {/* Top Account Equity & Leverage Bar */}
      <div className="rounded-xl border border-slate-800 bg-[#0b101b] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Coins size={16} className="text-amber-400" />
            <span className="font-bold text-white tracking-wide">MT5 MULTI-ASSET TERMINAL</span>
          </div>
          <span className="text-slate-500 hidden sm:inline">|</span>
          <span className="text-[11px] text-amber-300 font-semibold">Simulated Paper Broker (Zero Real Risk)</span>
        </div>

        <div className="flex flex-wrap items-center gap-4 tabular-nums">
          <div>
            <span className="text-slate-400">Balance: </span>
            <span className="font-bold text-white">${(account?.balance ?? 10000).toFixed(2)}</span>
          </div>
          <div>
            <span className="text-slate-400">Equity: </span>
            <span className={`font-bold ${liveEquity >= (account?.balance ?? 10000) ? 'text-emerald-400' : 'text-rose-400'}`}>
              ${liveEquity.toFixed(2)}
            </span>
          </div>
          <div>
            <span className="text-slate-400">Margin: </span>
            <span className="font-bold text-slate-200">${usedMargin.toFixed(2)}</span>
          </div>
          <div>
            <span className="text-slate-400">Free: </span>
            <span className="font-bold text-emerald-300">${freeMargin.toFixed(2)}</span>
          </div>
          {usedMargin > 0 && (
            <div>
              <span className="text-slate-400">Margin Lvl: </span>
              <span className="font-bold text-cyan-400">{marginLevel.toFixed(1)}%</span>
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">Lev:</span>
            <select
              value={leverage}
              onChange={(e) => handleLeverageChange(Number(e.target.value))}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-white"
            >
              <option value={20}>1:20</option>
              <option value={50}>1:50</option>
              <option value={100}>1:100</option>
              <option value={200}>1:200</option>
            </select>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-2 text-xs font-mono ${
            feedback.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
              : 'border-rose-500/40 bg-rose-950/30 text-rose-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)} className="opacity-70 hover:opacity-100">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Mobile Quick Instrument Strip */}
      <div className="flex lg:hidden items-center gap-2 overflow-x-auto pb-1">
        {MARKET_WATCH_LIST.slice(0, 8).map((item) => (
          <button
            key={item.symbol}
            onClick={() => {
              setSelectedSymbol(item.symbol);
              setSelectedMarket(item.market);
            }}
            className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-mono ${
              selectedSymbol === item.symbol
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 font-bold'
                : 'border-slate-800 bg-[#0b101b] text-slate-400'
            }`}
          >
            {item.symbol}
          </button>
        ))}
        <button
          onClick={() => setMobileShowOrderPanel(!mobileShowOrderPanel)}
          className="shrink-0 rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-mono font-bold text-slate-950"
        >
          {mobileShowOrderPanel ? 'Hide Ticket' : 'Order Ticket'}
        </button>
      </div>

      {/* Main 3-Column MT5 Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* LEFT: Market Watch (2 cols on xl/lg) */}
        <div className="hidden lg:flex lg:col-span-2 flex-col rounded-xl border border-slate-800 bg-[#0b101b] overflow-hidden">
          <div className="border-b border-slate-800 px-3 py-2 flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-200 font-mono">
              Market Watch
            </span>
            <span className="text-[10px] text-slate-500 font-mono">{filteredWatch.length}</span>
          </div>
          <div className="p-2 border-b border-slate-800/70">
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-2 text-slate-500" />
              <input
                type="text"
                value={watchFilter}
                onChange={(e) => setWatchFilter(e.target.value)}
                placeholder="Filter symbol..."
                className="w-full rounded border border-slate-800 bg-slate-950/70 py-1 pl-7 pr-2 text-[11px] font-mono text-slate-200 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto max-h-[540px] divide-y divide-slate-800/50">
            {filteredWatch.map((item) => {
              const q = watchQuotes[item.symbol];
              const isSelected = selectedSymbol === item.symbol;
              const isUp = (q?.change24hPercent ?? 0) >= 0;
              return (
                <button
                  key={item.symbol}
                  onClick={() => {
                    setSelectedSymbol(item.symbol);
                    setSelectedMarket(item.market);
                  }}
                  className={`w-full px-3 py-2 text-left transition flex items-center justify-between ${
                    isSelected ? 'bg-emerald-500/10 border-l-2 border-l-emerald-400' : 'hover:bg-slate-900/70'
                  }`}
                >
                  <div>
                    <div className="text-xs font-bold font-mono text-white">{item.symbol}</div>
                    <div className="text-[10px] text-slate-400 truncate max-w-[90px]">{item.name}</div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <div className="text-xs font-semibold text-slate-200">
                      {q ? q.price.toFixed(getInstrumentSpec(item.symbol).digits) : '—'}
                    </div>
                    {q && (
                      <div className={`text-[10px] ${isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {isUp ? '+' : ''}
                        {q.change24hPercent}%
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* CENTER: Dominant Interactive Candlestick Chart (7 cols) */}
        <div className="lg:col-span-7 flex flex-col space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0b101b] px-3 py-1.5 text-[11px] font-mono">
            <div className="flex items-center gap-3 tabular-nums">
              <span className="font-bold text-white">{selectedSymbol}</span>
              <span className="text-rose-400">
                BID: <strong>{bid > 0 ? bid.toFixed(spec.digits) : '—'}</strong>
              </span>
              <span className="text-emerald-400">
                ASK: <strong>{ask > 0 ? ask.toFixed(spec.digits) : '—'}</strong>
              </span>
              <span className="text-slate-400">
                Spread: <strong className="text-slate-200">{spreadPoints} pts</strong>
              </span>
            </div>
            <button
              onClick={() => setShowOrderBlocksOverlay((v) => !v)}
              className={`rounded border px-2 py-0.5 text-[10px] transition ${
                showOrderBlocksOverlay
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              Order Blocks: {showOrderBlocksOverlay ? 'ON' : 'OFF'}
            </button>
          </div>

          <FinancialChart
            candles={candles}
            symbol={selectedSymbol}
            market={selectedMarket}
            provider={providerName}
            selectedInterval={timeframe}
            onSelectInterval={setTimeframe}
            height={500}
            loading={chartLoading}
            error={chartError}
            supportedIntervals={supportedIntervals}
            dataType={dataType}
            dataFreshness={dataFreshness}
            aggregatedFrom={aggregatedFrom}
            lastUpdated={quote?.timestamp}
            symbolOptions={symbolOptions}
            onSymbolChange={(sym, mkt) => {
              setSelectedSymbol(sym);
              if (mkt) setSelectedMarket(mkt as MarketType);
            }}
            onTradeAction={(actionSide) => {
              handleDirectionChange(actionSide);
              setOrderType('MARKET');
              setMobileShowOrderPanel(true);
              orderSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }}
            openPositions={livePositions}
            pendingOrders={pendingOrders}
            tradeHistory={orderHistory}
            orderBlocks={activeOrderBlocks}
            onModifyPosition={handleChartModifyPosition}
            userId={userId}
            digits={spec.digits}
            bid={bid}
            ask={ask}
          />
        </div>

        {/* RIGHT: MT5 Order Entry Panel (3 cols) */}
        <div
          ref={orderSectionRef}
          className={`${
            mobileShowOrderPanel ? 'block' : 'hidden'
          } lg:block lg:col-span-3 rounded-xl border border-slate-800 bg-[#0b101b] p-4 space-y-3 font-mono`}
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div>
              <div className="text-xs font-bold text-white uppercase">Order Execution</div>
              <div className="text-[10px] text-slate-400">
                1 Lot = {spec.contractSize.toLocaleString()} units • {spec.quoteCurrency}
              </div>
            </div>
            <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-cyan-300">
              {selectedSymbol}
            </span>
          </div>

          {/* Direction Buttons */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => handleDirectionChange('SELL')}
              className={`rounded-lg border py-2.5 text-center transition ${
                side === 'SELL'
                  ? 'border-rose-500 bg-rose-500/20 text-rose-300'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
              }`}
            >
              <div className="text-[10px] uppercase">Sell / Short</div>
              <div className="text-sm font-black tabular-nums">{bid > 0 ? bid.toFixed(spec.digits) : '—'}</div>
            </button>
            <button
              onClick={() => handleDirectionChange('BUY')}
              className={`rounded-lg border py-2.5 text-center transition ${
                side === 'BUY'
                  ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
              }`}
            >
              <div className="text-[10px] uppercase">Buy / Long</div>
              <div className="text-sm font-black tabular-nums">{ask > 0 ? ask.toFixed(spec.digits) : '—'}</div>
            </button>
          </div>

          {/* Order Type Selector */}
          <div>
            <label className="text-[10px] uppercase text-slate-400">Order Type</label>
            <select
              value={orderType}
              onChange={(e) => handleOrderTypeChange(e.target.value as OrderType)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="MARKET">Market Execution</option>
              <option value="BUY_LIMIT">Buy Limit</option>
              <option value="SELL_LIMIT">Sell Limit</option>
              <option value="BUY_STOP">Buy Stop</option>
              <option value="SELL_STOP">Sell Stop</option>
              <option value="BUY_STOP_LIMIT">Buy Stop Limit</option>
              <option value="SELL_STOP_LIMIT">Sell Stop Limit</option>
            </select>
          </div>

          {/* Volume / Lot Size */}
          <div>
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>Volume (Lots)</span>
              <span>Min {spec.minLot}</span>
            </div>
            <div className="mt-1 flex items-center gap-1">
              <button
                onClick={() =>
                  setLots(String(Math.max(spec.minLot, Number((parsedLots - spec.lotStep * 10).toFixed(2)))))
                }
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                -
              </button>
              <input
                type="number"
                step={spec.lotStep}
                min={spec.minLot}
                max={spec.maxLot}
                value={lots}
                onChange={(e) => {
                  setLots(e.target.value);
                  setConfirmRequired(false);
                }}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-center text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
              <button
                onClick={() =>
                  setLots(String(Math.min(spec.maxLot, Number((parsedLots + spec.lotStep * 10).toFixed(2)))))
                }
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                +
              </button>
            </div>
          </div>

          {/* Pending Entry Price */}
          {orderType !== 'MARKET' && (
            <div>
              <label className="text-[10px] uppercase text-slate-400">Trigger / Limit Price</label>
              <input
                type="number"
                step={spec.tickSize}
                value={entryPriceInput}
                onChange={(e) => {
                  setEntryPriceInput(e.target.value);
                  setConfirmRequired(false);
                }}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white tabular-nums"
              />
            </div>
          )}

          {/* SL & TP */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] uppercase text-rose-400">Stop Loss</label>
              <input
                type="number"
                step={spec.tickSize}
                placeholder="Optional"
                value={stopLossInput}
                onChange={(e) => {
                  setStopLossInput(e.target.value);
                  setConfirmRequired(false);
                }}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white tabular-nums focus:border-rose-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[10px] uppercase text-emerald-400">Take Profit</label>
              <input
                type="number"
                step={spec.tickSize}
                placeholder="Optional"
                value={takeProfitInput}
                onChange={(e) => {
                  setTakeProfitInput(e.target.value);
                  setConfirmRequired(false);
                }}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Pre-Trade Cost & Risk Summary */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 text-[11px] tabular-nums">
            <div className="flex justify-between">
              <span className="text-slate-400">Est. Spread Cost</span>
              <span className="text-slate-200">${estSpreadCost.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Commission</span>
              <span className="text-slate-200">${estCommission.toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Required Margin (1:{leverage})</span>
              <span className={estMargin > freeMargin ? 'text-rose-400 font-bold' : 'text-cyan-300 font-bold'}>
                ${estMargin.toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-800 pt-1.5">
              <span className="text-slate-400">Potential Loss (SL)</span>
              <span className="text-rose-400">{potentialLoss > 0 ? `-$${potentialLoss.toFixed(2)}` : '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Potential Profit (TP)</span>
              <span className="text-emerald-400">{potentialProfit > 0 ? `+$${potentialProfit.toFixed(2)}` : '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Risk : Reward</span>
              <span className="text-white font-bold">{riskReward > 0 ? `1 : ${riskReward}` : '—'}</span>
            </div>
          </div>

          {/* Submit with Explicit Final Confirmation */}
          {confirmRequired ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/25 p-2.5 space-y-2">
              <div className="text-[11px] text-amber-200">
                Confirm {orderType} {side} <strong>{parsedLots}</strong> {selectedSymbol} @{' '}
                {ccySymbol}
                {effectiveEntry.toFixed(spec.digits)}?
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setConfirmRequired(false)}
                  className="rounded border border-slate-700 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSubmitOrder}
                  disabled={submitting}
                  className={`rounded py-1.5 text-[11px] font-bold text-slate-950 ${
                    side === 'BUY' ? 'bg-emerald-500 hover:bg-emerald-400' : 'bg-rose-500 hover:bg-rose-400 text-white'
                  }`}
                >
                  {submitting ? 'Executing...' : 'Confirm Trade'}
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={handleSubmitOrder}
              disabled={!quote?.isTradableInPaper}
              className={`w-full rounded-lg py-2.5 text-xs font-black uppercase tracking-wider transition disabled:opacity-40 ${
                side === 'BUY'
                  ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  : 'bg-rose-500 text-white hover:bg-rose-400'
              }`}
            >
              Place {side} {orderType === 'MARKET' ? 'Market Order' : orderType.replace(/_/g, ' ')}
            </button>
          )}
        </div>
      </div>

      {/* BOTTOM: MT5 Trade Toolbox (Open Positions, Pending Orders, History) */}
      <div className="rounded-xl border border-slate-800 bg-[#0b101b] overflow-hidden font-mono">
        <div className="flex flex-wrap items-center justify-between border-b border-slate-800 px-4 py-2 gap-2">
          <div className="flex items-center gap-1">
            {[
              { id: 'positions', label: `Trade / Positions (${livePositions.length})` },
              { id: 'pending', label: `Pending Orders (${pendingOrders.length})` },
              { id: 'history', label: `Account History (${orderHistory.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setToolboxTab(tab.id as any)}
                className={`rounded-md px-3 py-1.5 text-xs transition ${
                  toolboxTab === tab.id
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-slate-400 tabular-nums">
            Floating P&L:{' '}
            <strong className={totalUnrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              {totalUnrealizedPnl >= 0 ? '+' : ''}${totalUnrealizedPnl.toFixed(2)}
            </strong>
          </div>
        </div>

        <div className="overflow-x-auto">
          {toolboxTab === 'positions' && (
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2">Ticket</th>
                  <th className="px-3 py-2">Symbol</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Volume</th>
                  <th className="px-3 py-2">Entry</th>
                  <th className="px-3 py-2">Market</th>
                  <th className="px-3 py-2">SL</th>
                  <th className="px-3 py-2">TP</th>
                  <th className="px-3 py-2">Profit</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {livePositions.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                      No open positions. Place a Market Order above to open a simulated position.
                    </td>
                  </tr>
                ) : (
                  livePositions.map((pos) => {
                    const pSpec = getInstrumentSpec(pos.symbol);
                    return (
                      <tr key={pos.ticket} className="hover:bg-slate-900/50">
                        <td className="px-3 py-2 text-slate-400">#{pos.ticket}</td>
                        <td
                          onClick={() => {
                            setSelectedSymbol(pos.symbol);
                            setSelectedMarket(pos.market);
                          }}
                          className="px-3 py-2 font-bold text-white cursor-pointer hover:text-emerald-400"
                        >
                          {pos.symbol}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`font-bold ${
                              pos.side === 'LONG' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {pos.side === 'LONG' ? 'BUY' : 'SELL'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-200">{pos.quantity}</td>
                        <td className="px-3 py-2 text-slate-300">
                          {pos.averageEntryPrice.toFixed(pSpec.digits)}
                        </td>
                        <td className="px-3 py-2 text-white">
                          {pos.currentPrice.toFixed(pSpec.digits)}
                        </td>
                        <td className="px-3 py-2 text-rose-300">
                          {pos.stopLoss ? pos.stopLoss.toFixed(pSpec.digits) : '—'}
                        </td>
                        <td className="px-3 py-2 text-emerald-300">
                          {pos.takeProfit ? pos.takeProfit.toFixed(pSpec.digits) : '—'}
                        </td>
                        <td
                          className={`px-3 py-2 font-bold ${
                            pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {pos.unrealizedPnl >= 0 ? '+' : ''}${pos.unrealizedPnl.toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            onClick={() => {
                              setModifyPos(pos);
                              setModSl(pos.stopLoss ? String(pos.stopLoss) : '');
                              setModTp(pos.takeProfit ? String(pos.takeProfit) : '');
                            }}
                            className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                          >
                            Modify
                          </button>
                          {pos.quantity > pSpec.minLot && (
                            <button
                              onClick={() => {
                                setPartialPos(pos);
                                setPartialLots(String(Number((pos.quantity / 2).toFixed(2))));
                              }}
                              className="rounded border border-cyan-500/40 px-2 py-1 text-[10px] text-cyan-300 hover:bg-cyan-500/10"
                            >
                              Partial
                            </button>
                          )}
                          <button
                            onClick={() => handleClosePosition(pos)}
                            className="rounded bg-rose-500/20 border border-rose-500/40 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/30"
                          >
                            Close
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {toolboxTab === 'pending' && (
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2">Ticket</th>
                  <th className="px-3 py-2">Symbol</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Lots</th>
                  <th className="px-3 py-2">Target Price</th>
                  <th className="px-3 py-2">SL / TP</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {pendingOrders.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      No active pending limit or stop orders.
                    </td>
                  </tr>
                ) : (
                  pendingOrders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-slate-900/50">
                      <td className="px-3 py-2 text-slate-400">#{ord.ticket}</td>
                      <td className="px-3 py-2 font-bold text-white">{ord.symbol}</td>
                      <td className="px-3 py-2 text-amber-300">{ord.orderType}</td>
                      <td className="px-3 py-2 text-slate-200">{ord.quantity}</td>
                      <td className="px-3 py-2 text-white">{ord.price}</td>
                      <td className="px-3 py-2 text-slate-400">
                        {ord.stopLoss || '—'} / {ord.takeProfit || '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          onClick={async () => {
                            await mt5Broker.cancelPendingOrder(userId, ord.id);
                            await loadBrokerState();
                          }}
                          className="rounded border border-rose-500/40 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/20"
                        >
                          Cancel Order
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {toolboxTab === 'history' && (
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2">Closed</th>
                  <th className="px-3 py-2">Symbol</th>
                  <th className="px-3 py-2">Side</th>
                  <th className="px-3 py-2">Lots</th>
                  <th className="px-3 py-2">Entry</th>
                  <th className="px-3 py-2">Close</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Realized P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {orderHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No closed trades yet.
                    </td>
                  </tr>
                ) : (
                  orderHistory.slice(0, 25).map((ord) => (
                    <tr key={ord.id} className="hover:bg-slate-900/50">
                      <td className="px-3 py-2 text-slate-400">
                        {ord.closedAt ? new Date(ord.closedAt).toLocaleString() : '—'}
                      </td>
                      <td className="px-3 py-2 font-bold text-white">{ord.symbol}</td>
                      <td className={ord.side === 'BUY' ? 'px-3 py-2 text-emerald-400' : 'px-3 py-2 text-rose-400'}>
                        {ord.side}
                      </td>
                      <td className="px-3 py-2 text-slate-200">{ord.quantity}</td>
                      <td className="px-3 py-2 text-slate-300">{ord.executedPrice || ord.price}</td>
                      <td className="px-3 py-2 text-slate-300">{ord.closePrice ?? '—'}</td>
                      <td className="px-3 py-2 text-slate-400">{ord.status}</td>
                      <td
                        className={`px-3 py-2 text-right font-bold ${
                          (ord.realizedPnl || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {ord.realizedPnl !== undefined
                          ? `${ord.realizedPnl >= 0 ? '+' : ''}$${ord.realizedPnl.toFixed(2)}`
                          : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Modify SL/TP Modal */}
      {modifyPos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 font-mono">
          <div className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#0b101b] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="text-xs font-bold text-white">
                Modify Position #{modifyPos.ticket} ({modifyPos.symbol})
              </span>
              <button onClick={() => setModifyPos(null)} className="text-slate-400 hover:text-white">
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-[10px] uppercase text-rose-400">Stop Loss</label>
                <input
                  type="number"
                  step={getInstrumentSpec(modifyPos.symbol).tickSize}
                  value={modSl}
                  onChange={(e) => setModSl(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-[10px] uppercase text-emerald-400">Take Profit</label>
                <input
                  type="number"
                  step={getInstrumentSpec(modifyPos.symbol).tickSize}
                  value={modTp}
                  onChange={(e) => setModTp(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setModifyPos(null)}
                className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveModifyModal}
                className="rounded bg-emerald-500 px-4 py-1.5 text-xs font-bold text-slate-950"
              >
                Save Levels
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Partial Close Modal */}
      {partialPos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 font-mono">
          <div className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#0b101b] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="text-xs font-bold text-white">
                Partial Close #{partialPos.ticket} ({partialPos.symbol})
              </span>
              <button onClick={() => setPartialPos(null)} className="text-slate-400 hover:text-white">
                <X size={16} />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <div className="text-slate-400">
                Open Volume: <strong className="text-white">{partialPos.quantity} lots</strong>
              </div>
              <label className="block text-[10px] uppercase text-cyan-400">Lots to Close</label>
              <input
                type="number"
                step={getInstrumentSpec(partialPos.symbol).lotStep}
                value={partialLots}
                onChange={(e) => setPartialLots(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPartialPos(null)}
                className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                onClick={handlePartialClose}
                className="rounded bg-cyan-500 px-4 py-1.5 text-xs font-bold text-slate-950"
              >
                Confirm Partial Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
