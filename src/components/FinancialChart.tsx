import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  LineSeries,
  LineStyle,
  SeriesMarker,
  Time,
  createChart,
  createSeriesMarkers,
} from 'lightweight-charts';
import {
  calculateATR,
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRSI,
  calculateSMA,
  calculateVWAP,
} from '../services/technicalAnalysis';
import {
  clearChartDrawings,
  deleteChartDrawing,
  getChartDrawings,
  saveChartDrawing,
} from '../services/firebase';
import {
  Candle,
  ChartDrawing,
  DrawingToolType,
  MarketDataType,
  OrderBlock,
  Timeframe,
} from '../types/market';
import { PaperOrder, PaperPosition } from '../types/trading';
import {
  ArrowDownRight,
  ArrowUpRight,
  CandlestickChart,
  ChevronDown,
  Fullscreen,
  Layers,
  LineChart,
  Minimize2,
  Minus,
  MousePointer,
  PencilLine,
  Plus,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
} from 'lucide-react';

export interface SymbolOption {
  symbol: string;
  name?: string;
  market?: string;
}

interface FinancialChartProps {
  candles: Candle[];
  symbol: string;
  market?: string;
  provider: string;
  selectedInterval: Timeframe;
  onSelectInterval: (interval: Timeframe) => void;
  height?: number;
  loading?: boolean;
  error?: string | null;
  marketLabel?: string;
  dataType?: MarketDataType;
  dataFreshness?: string;
  supportedIntervals?: Timeframe[];
  aggregatedFrom?: string;
  lastUpdated?: number;
  onSymbolChange?: (symbol: string, market?: string) => void;
  symbolOptions?: SymbolOption[];
  onTradeAction?: (side: 'BUY' | 'SELL') => void;
  openPositions?: PaperPosition[];
  pendingOrders?: PaperOrder[];
  tradeHistory?: PaperOrder[];
  orderBlocks?: OrderBlock[];
  onModifyPosition?: (ticket: number, stopLoss?: number, takeProfit?: number) => Promise<void> | void;
  userId?: string;
  digits?: number;
  bid?: number;
  ask?: number;
}

const ALL_TIMEFRAMES: Array<{ tf: Timeframe; label: string }> = [
  { tf: '1m', label: 'M1' },
  { tf: '5m', label: 'M5' },
  { tf: '15m', label: 'M15' },
  { tf: '30m', label: 'M30' },
  { tf: '1h', label: 'H1' },
  { tf: '4h', label: 'H4' },
  { tf: '1d', label: 'D1' },
  { tf: '1w', label: 'W1' },
  { tf: '1M', label: 'MN1' },
];

const DEFAULT_SYMBOLS: SymbolOption[] = [
  { symbol: 'XAUUSD', name: 'Spot Gold', market: 'commodities' },
  { symbol: 'XAGUSD', name: 'Spot Silver', market: 'commodities' },
  { symbol: 'BTC', name: 'Bitcoin', market: 'crypto' },
  { symbol: 'ETH', name: 'Ethereum', market: 'crypto' },
  { symbol: 'SOL', name: 'Solana', market: 'crypto' },
  { symbol: 'EUR/USD', name: 'EUR/USD', market: 'forex' },
  { symbol: 'GBP/USD', name: 'GBP/USD', market: 'forex' },
  { symbol: 'USD/JPY', name: 'USD/JPY', market: 'forex' },
  { symbol: 'NVDA', name: 'NVIDIA', market: 'stocks' },
  { symbol: 'AAPL', name: 'Apple', market: 'stocks' },
  { symbol: 'MSFT', name: 'Microsoft', market: 'stocks' },
  { symbol: 'SPY', name: 'S&P 500 ETF', market: 'stocks' },
  { symbol: 'RELIANCE.NS', name: 'Reliance (NSE)', market: 'indian_equities' },
  { symbol: 'TCS.NS', name: 'TCS (NSE)', market: 'indian_equities' },
  { symbol: 'HDFCBANK.NS', name: 'HDFC Bank (NSE)', market: 'indian_equities' },
];

function formatPriceValue(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return value.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: Math.max(digits, 2),
  });
}

function getFreshnessMeta(dataType?: MarketDataType, freshness?: string) {
  if (dataType === 'live' || freshness === 'realtime') {
    return { label: 'LIVE STREAM', color: 'text-emerald-400', dot: 'bg-emerald-400' };
  }
  if (dataType === 'delayed' || freshness === 'delayed') {
    return { label: 'DELAYED FEED', color: 'text-amber-300', dot: 'bg-amber-400' };
  }
  if (dataType === 'end_of_day' || dataType === 'historical') {
    return { label: 'HISTORICAL / EOD', color: 'text-sky-300', dot: 'bg-sky-400' };
  }
  if (dataType === 'reference') {
    return { label: 'ECB REFERENCE', color: 'text-amber-300', dot: 'bg-amber-400' };
  }
  return { label: 'VERIFIED OHLCV', color: 'text-slate-300', dot: 'bg-emerald-400' };
}

export const FinancialChart: React.FC<FinancialChartProps> = ({
  candles,
  symbol,
  market = 'crypto',
  provider,
  selectedInterval,
  onSelectInterval,
  height = 520,
  loading = false,
  error = null,
  marketLabel,
  dataType,
  dataFreshness,
  supportedIntervals,
  aggregatedFrom,
  lastUpdated,
  onSymbolChange,
  symbolOptions = DEFAULT_SYMBOLS,
  onTradeAction,
  openPositions = [],
  pendingOrders = [],
  tradeHistory = [],
  orderBlocks = [],
  onModifyPosition,
  userId = '',
  digits,
  bid,
  ask,
}) => {
  const chartWrapperRef = useRef<HTMLDivElement | null>(null);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<ISeriesApi<'Candlestick'> | ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);

  // Display state
  const [chartMode, setChartMode] = useState<'candles' | 'line'>('candles');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showIndicatorsMenu, setShowIndicatorsMenu] = useState(false);

  // Indicator toggles
  const [showEMA9, setShowEMA9] = useState(true);
  const [showEMA21, setShowEMA21] = useState(true);
  const [showEMA55, setShowEMA55] = useState(false);
  const [showSMA50, setShowSMA50] = useState(false);
  const [showSMA200, setShowSMA200] = useState(false);
  const [showBB, setShowBB] = useState(false);
  const [showVWAP, setShowVWAP] = useState(false);
  const [showVolume, setShowVolume] = useState(true);
  const [showRSI, setShowRSI] = useState(true);
  const [showMACD, setShowMACD] = useState(false);
  const [showATR, setShowATR] = useState(false);
  const [showOrderBlocks, setShowOrderBlocks] = useState(true);

  // Crosshair live HUD
  const [hoveredBar, setHoveredBar] = useState<Candle | null>(null);

  // Drawing tools state
  const [activeTool, setActiveTool] = useState<DrawingToolType>('cursor');
  const [trendlineAnchor, setTrendlineAnchor] = useState<{ time: number; price: number } | null>(null);
  const [drawings, setDrawings] = useState<ChartDrawing[]>([]);
  const [overlayTick, setOverlayTick] = useState(0);

  // Interactive SL/TP Drag state
  const [dragState, setDragState] = useState<{
    ticket: number;
    field: 'SL' | 'TP';
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    originalValue: number;
    draftValue: number;
    otherValue?: number;
  } | null>(null);
  const [pendingModification, setPendingModification] = useState<{
    ticket: number;
    field: 'SL' | 'TP';
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    newValue: number;
    otherValue?: number;
    error?: string;
  } | null>(null);

  const effectiveDigits = useMemo(() => {
    if (digits !== undefined) return digits;
    if (symbol.includes('JPY')) return 3;
    if (symbol.includes('/')) return 5;
    if (symbol.includes('XAU') || symbol.includes('XAG')) return 2;
    const sample = candles[candles.length - 1]?.close || 100;
    return sample < 10 ? 4 : 2;
  }, [digits, symbol, candles]);

  // Deduplicate & sort ascending candles by timestamp (required by Lightweight Charts)
  const cleanCandles = useMemo(() => {
    if (!candles || candles.length === 0) return [];
    const map = new Map<number, Candle>();
    for (const c of candles) {
      const t = Math.floor(c.time);
      if (
        Number.isFinite(t) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close)
      ) {
        map.set(t, { ...c, time: t });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }, [candles]);

  const hasValidVolume = useMemo(
    () => cleanCandles.some((c) => Number.isFinite(c.volume) && c.volume > 0),
    [cleanCandles]
  );

  // Load saved drawings per instrument & user (Firestore + localStorage)
  useEffect(() => {
    let mounted = true;
    getChartDrawings(userId || 'guest', symbol)
      .then((list) => {
        if (mounted) setDrawings(list);
      })
      .catch(() => {});
    setTrendlineAnchor(null);
    return () => {
      mounted = false;
    };
  }, [symbol, userId]);

  // Calculate technical indicators deterministically
  const closes = useMemo(() => cleanCandles.map((c) => c.close), [cleanCandles]);
  const ema9 = useMemo(() => calculateEMA(closes, 9), [closes]);
  const ema21 = useMemo(() => calculateEMA(closes, 21), [closes]);
  const ema55 = useMemo(() => calculateEMA(closes, 55), [closes]);
  const sma50 = useMemo(() => calculateSMA(closes, 50), [closes]);
  const sma200 = useMemo(() => calculateSMA(closes, 200), [closes]);
  const bollinger = useMemo(() => calculateBollingerBands(closes, 20, 2), [closes]);
  const vwap = useMemo(
    () => (hasValidVolume ? calculateVWAP(cleanCandles) : []),
    [cleanCandles, hasValidVolume]
  );
  const rsi = useMemo(() => calculateRSI(closes, 14), [closes]);
  const macd = useMemo(() => calculateMACD(closes, 12, 26, 9), [closes]);
  const atr = useMemo(() => calculateATR(cleanCandles, 14), [cleanCandles]);

  // Filter trading objects for the currently displayed symbol
  const cleanSymKey = symbol.toUpperCase().replace('/', '');
  const symbolPositions = useMemo(
    () => openPositions.filter((p) => p.symbol.toUpperCase().replace('/', '') === cleanSymKey),
    [openPositions, cleanSymKey]
  );
  const symbolPending = useMemo(
    () => pendingOrders.filter((o) => o.symbol.toUpperCase().replace('/', '') === cleanSymKey),
    [pendingOrders, cleanSymKey]
  );
  const symbolHistory = useMemo(
    () =>
      tradeHistory.filter(
        (o) =>
          o.symbol.toUpperCase().replace('/', '') === cleanSymKey &&
          (o.status === 'FILLED' || o.status === 'CLOSED')
      ),
    [tradeHistory, cleanSymKey]
  );

  const activeToolRef = useRef(activeTool);
  const trendlineAnchorRef = useRef(trendlineAnchor);
  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);
  useEffect(() => {
    trendlineAnchorRef.current = trendlineAnchor;
  }, [trendlineAnchor]);

  // Build / rebuild Lightweight Charts instance
  useEffect(() => {
    if (!chartContainerRef.current || cleanCandles.length === 0) return;

    const container = chartContainerRef.current;
    const chart = createChart(container, {
      width: container.clientWidth,
      height: container.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: '#090e1a' },
        textColor: '#94a3b8',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(16, 185, 129, 0.45)', labelBackgroundColor: '#0f172a' },
        horzLine: { color: 'rgba(16, 185, 129, 0.45)', labelBackgroundColor: '#0f172a' },
      },
      rightPriceScale: {
        borderColor: '#1e293b',
        visible: true,
        scaleMargins: { top: 0.08, bottom: showVolume && hasValidVolume ? 0.22 : 0.08 },
      },
      timeScale: {
        borderColor: '#1e293b',
        timeVisible: true,
        secondsVisible: selectedInterval === '1m',
        rightOffset: 6,
      },
      localization: {
        priceFormatter: (p: number) => p.toFixed(effectiveDigits),
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    });

    // Primary Price Series (Pane 0)
    const primarySeries =
      chartMode === 'candles'
        ? chart.addSeries(
            CandlestickSeries,
            {
              upColor: '#10b981',
              downColor: '#ef4444',
              borderVisible: true,
              borderUpColor: '#10b981',
              borderDownColor: '#ef4444',
              wickUpColor: '#10b981',
              wickDownColor: '#ef4444',
              lastValueVisible: true,
              priceLineVisible: true,
              priceFormat: {
                type: 'price',
                precision: effectiveDigits,
                minMove: Math.pow(10, -effectiveDigits),
              },
            },
            0
          )
        : chart.addSeries(
            LineSeries,
            {
              color: '#10b981',
              lineWidth: 2,
              crosshairMarkerVisible: true,
              lastValueVisible: true,
              priceFormat: {
                type: 'price',
                precision: effectiveDigits,
                minMove: Math.pow(10, -effectiveDigits),
              },
            },
            0
          );

    if (chartMode === 'candles') {
      (primarySeries as ISeriesApi<'Candlestick'>).setData(
        cleanCandles.map((c) => ({
          time: c.time as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
    } else {
      (primarySeries as ISeriesApi<'Line'>).setData(
        cleanCandles.map((c) => ({
          time: c.time as Time,
          value: c.close,
        }))
      );
    }

    mainSeriesRef.current = primarySeries;

    // Volume Histogram (Bottom of Pane 0)
    if (showVolume && hasValidVolume) {
      const volSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          priceScaleId: 'volume',
        },
        0
      );
      chart.priceScale('volume').applyOptions({
        scaleMargins: { top: 0.8, bottom: 0 },
      });
      volSeries.setData(
        cleanCandles.map((c) => ({
          time: c.time as Time,
          value: c.volume || 0,
          color: c.close >= c.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)',
        }))
      );
    }

    // Helper to add overlay line series on Pane 0
    const addOverlay = (values: (number | null)[], color: string, lineWidth = 1.5, style = LineStyle.Solid) => {
      const pts = cleanCandles
        .map((c, idx) =>
          values[idx] !== null && values[idx] !== undefined
            ? { time: c.time as Time, value: values[idx] as number }
            : null
        )
        .filter((p): p is { time: Time; value: number } => p !== null);
      if (pts.length === 0) return;
      const s = chart.addSeries(
        LineSeries,
        {
          color,
          lineWidth: lineWidth as any,
          lineStyle: style,
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
        },
        0
      );
      s.setData(pts);
    };

    if (showEMA9) addOverlay(ema9, '#22d3ee', 1.5);
    if (showEMA21) addOverlay(ema21, '#f59e0b', 1.5);
    if (showEMA55) addOverlay(ema55, '#a855f7', 1.5);
    if (showSMA50) addOverlay(sma50, '#c084fc', 1.5, LineStyle.Dashed);
    if (showSMA200) addOverlay(sma200, '#f472b6', 1.5, LineStyle.Dotted);
    if (showBB) {
      addOverlay(bollinger.upper, 'rgba(129, 140, 248, 0.75)', 1, LineStyle.Dashed);
      addOverlay(bollinger.middle, 'rgba(129, 140, 248, 0.45)', 1, LineStyle.Dotted);
      addOverlay(bollinger.lower, 'rgba(129, 140, 248, 0.75)', 1, LineStyle.Dashed);
    }
    if (showVWAP && hasValidVolume) {
      addOverlay(vwap, '#14b8a6', 1.75);
    }

    // Execution Trade Markers (BUY / SELL)
    const markers: SeriesMarker<Time>[] = [];
    const earliestTime = cleanCandles[0].time;
    const latestTime = cleanCandles[cleanCandles.length - 1].time;

    const findNearestCandleTime = (tsMs: number): Time => {
      const tsSec = Math.floor(tsMs / 1000);
      if (tsSec <= earliestTime) return earliestTime as Time;
      if (tsSec >= latestTime) return latestTime as Time;
      let closest = cleanCandles[0].time;
      let minDiff = Math.abs(closest - tsSec);
      for (const c of cleanCandles) {
        const diff = Math.abs(c.time - tsSec);
        if (diff < minDiff) {
          minDiff = diff;
          closest = c.time;
        }
      }
      return closest as Time;
    };

    for (const ord of symbolHistory) {
      const tMs = new Date(ord.filledAt || ord.createdAt).getTime();
      if (!Number.isFinite(tMs)) continue;
      const barTime = findNearestCandleTime(tMs);
      const isBuy = ord.side === 'BUY';
      markers.push({
        time: barTime,
        position: isBuy ? 'belowBar' : 'aboveBar',
        color: isBuy ? '#10b981' : '#ef4444',
        shape: isBuy ? 'arrowUp' : 'arrowDown',
        text: `${ord.side} ${ord.quantity}`,
      });
    }

    for (const pos of symbolPositions) {
      if (pos.openTime) {
        const tMs = new Date(pos.openTime).getTime();
        if (Number.isFinite(tMs)) {
          const isBuy = pos.side === 'LONG';
          markers.push({
            time: findNearestCandleTime(tMs),
            position: isBuy ? 'belowBar' : 'aboveBar',
            color: isBuy ? '#34d399' : '#fb7185',
            shape: isBuy ? 'arrowUp' : 'arrowDown',
            text: `#${pos.ticket || ''} ${pos.side} ${pos.quantity}`,
          });
        }
      }
    }

    if (markers.length > 0) {
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      createSeriesMarkers(primarySeries, markers);
    }

    // Separate Lower Indicator Panes (Pane 1+)
    let nextPaneIndex = 1;

    if (showRSI) {
      const rsiPane = nextPaneIndex++;
      const rsiPoints = cleanCandles
        .map((c, idx) => (rsi[idx] !== null ? { time: c.time as Time, value: rsi[idx] as number } : null))
        .filter((p): p is { time: Time; value: number } => p !== null);

      if (rsiPoints.length > 0) {
        const rsiSeries = chart.addSeries(
          LineSeries,
          {
            color: '#10b981',
            lineWidth: 2,
            title: 'RSI (14)',
            priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
          },
          rsiPane
        );
        rsiSeries.setData(rsiPoints);
        rsiSeries.createPriceLine({
          price: 70,
          color: 'rgba(239, 68, 68, 0.5)',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'OB 70',
        });
        rsiSeries.createPriceLine({
          price: 30,
          color: 'rgba(16, 185, 129, 0.5)',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'OS 30',
        });
      }
    }

    if (showMACD) {
      const macdPane = nextPaneIndex++;
      const histPoints = cleanCandles
        .map((c, idx) =>
          macd.histogram[idx] !== null
            ? {
                time: c.time as Time,
                value: macd.histogram[idx] as number,
                color: (macd.histogram[idx] as number) >= 0 ? 'rgba(16, 185, 129, 0.6)' : 'rgba(239, 68, 68, 0.6)',
              }
            : null
        )
        .filter((p): p is { time: Time; value: number; color: string } => p !== null);

      const macdPoints = cleanCandles
        .map((c, idx) => (macd.macdLine[idx] !== null ? { time: c.time as Time, value: macd.macdLine[idx] as number } : null))
        .filter((p): p is { time: Time; value: number } => p !== null);

      const sigPoints = cleanCandles
        .map((c, idx) => (macd.signalLine[idx] !== null ? { time: c.time as Time, value: macd.signalLine[idx] as number } : null))
        .filter((p): p is { time: Time; value: number } => p !== null);

      if (histPoints.length > 0) {
        const histSeries = chart.addSeries(HistogramSeries, { title: 'MACD Hist' }, macdPane);
        histSeries.setData(histPoints);
      }
      if (macdPoints.length > 0) {
        const macdLine = chart.addSeries(LineSeries, { color: '#38bdf8', lineWidth: 2, title: 'MACD' }, macdPane);
        macdLine.setData(macdPoints);
      }
      if (sigPoints.length > 0) {
        const sigLine = chart.addSeries(LineSeries, { color: '#f59e0b', lineWidth: 1, title: 'Signal' }, macdPane);
        sigLine.setData(sigPoints);
      }
    }

    if (showATR) {
      const atrPane = nextPaneIndex++;
      const atrPoints = cleanCandles
        .map((c, idx) => (atr[idx] !== null ? { time: c.time as Time, value: atr[idx] as number } : null))
        .filter((p): p is { time: Time; value: number } => p !== null);

      if (atrPoints.length > 0) {
        const atrSeries = chart.addSeries(
          LineSeries,
          { color: '#f59e0b', lineWidth: 2, title: 'ATR (14)' },
          atrPane
        );
        atrSeries.setData(atrPoints);
      }
    }

    // Set pane stretch factors so main chart stays dominant
    try {
      const panes = chart.panes();
      if (panes.length > 1) {
        panes[0].setStretchFactor(3);
        for (let i = 1; i < panes.length; i++) {
          panes[i].setStretchFactor(1);
        }
      }
    } catch {
      // ignore if pane API differs
    }

    // Crosshair hover HUD
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoveredBar(null);
        return;
      }
      const t = Number(param.time);
      const found = cleanCandles.find((c) => c.time === t);
      if (found) setHoveredBar(found);
      setOverlayTick((v) => v + 1);
    });

    // Click handler for drawing tools
    chart.subscribeClick((param) => {
      const tool = activeToolRef.current;
      if (tool === 'cursor' || !param.point || !mainSeriesRef.current) return;
      const clickedPrice = mainSeriesRef.current.coordinateToPrice(param.point.y);
      if (clickedPrice === null || !Number.isFinite(clickedPrice)) return;
      const roundedPrice = Number(clickedPrice.toFixed(effectiveDigits));
      const clickedTime = param.time ? Number(param.time) : cleanCandles[cleanCandles.length - 1].time;

      if (tool === 'trendline') {
        const anchor = trendlineAnchorRef.current;
        if (!anchor) {
          setTrendlineAnchor({ time: clickedTime, price: roundedPrice });
        } else {
          const newDrawing: ChartDrawing = {
            id: `drw_${Date.now()}`,
            userId: userId || 'guest',
            symbol: symbol.toUpperCase(),
            market,
            type: 'trendline',
            price: anchor.price,
            price2: roundedPrice,
            time1: anchor.time,
            time2: clickedTime,
            label: `TL ${anchor.price.toFixed(effectiveDigits)} → ${roundedPrice.toFixed(effectiveDigits)}`,
            color: '#38bdf8',
            createdAt: new Date().toISOString(),
          };
          setDrawings((prev) => [...prev, newDrawing]);
          saveChartDrawing(newDrawing);
          setTrendlineAnchor(null);
          setActiveTool('cursor');
        }
      } else {
        const colorMap: Record<string, string> = {
          horizontal: '#f59e0b',
          support: '#10b981',
          resistance: '#ef4444',
        };
        const prefixMap: Record<string, string> = {
          horizontal: 'Level',
          support: 'Support',
          resistance: 'Resistance',
        };
        const newDrawing: ChartDrawing = {
          id: `drw_${Date.now()}`,
          userId: userId || 'guest',
          symbol: symbol.toUpperCase(),
          market,
          type: tool,
          price: roundedPrice,
          label: `${prefixMap[tool]} ${roundedPrice.toFixed(effectiveDigits)}`,
          color: colorMap[tool],
          createdAt: new Date().toISOString(),
        };
        setDrawings((prev) => [...prev, newDrawing]);
        saveChartDrawing(newDrawing);
        setActiveTool('cursor');
      }
    });

    // Re-sync SVG/drag overlays when user scrolls or zooms
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      setOverlayTick((v) => v + 1);
    });

    chart.timeScale().fitContent();
    chartRef.current = chart;

    const resizeObserver = new ResizeObserver((entries) => {
      const { width, height: h } = entries[0].contentRect;
      if (width > 0 && h > 0) {
        chart.applyOptions({ width, height: h });
        setOverlayTick((v) => v + 1);
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      priceLinesRef.current = [];
      mainSeriesRef.current = null;
      chart.remove();
      chartRef.current = null;
    };
  }, [
    cleanCandles,
    chartMode,
    effectiveDigits,
    hasValidVolume,
    showATR,
    showBB,
    showEMA21,
    showEMA55,
    showEMA9,
    showMACD,
    showRSI,
    showSMA200,
    showSMA50,
    showVWAP,
    showVolume,
    symbol,
    selectedInterval,
  ]);

  // Synchronize Price Lines (Drawings, Positions, Pending Orders, Order Blocks) without tearing down chart!
  useEffect(() => {
    const series = mainSeriesRef.current;
    if (!series) return;

    // Clear previous price lines
    for (const pl of priceLinesRef.current) {
      try {
        series.removePriceLine(pl);
      } catch {
        // ignore
      }
    }
    priceLinesRef.current = [];

    const addLine = (
      price: number,
      color: string,
      title: string,
      lineStyle: LineStyle = LineStyle.Solid,
      lineWidth: 1 | 2 | 3 | 4 = 1
    ) => {
      if (!Number.isFinite(price) || price <= 0) return;
      const pl = series.createPriceLine({
        price,
        color,
        lineWidth,
        lineStyle,
        axisLabelVisible: true,
        title,
      });
      priceLinesRef.current.push(pl);
    };

    // 1. Horizontal / Support / Resistance User Drawings
    for (const d of drawings) {
      if (d.type === 'trendline') continue;
      const style = d.type === 'horizontal' ? LineStyle.Solid : LineStyle.Dashed;
      addLine(d.price, d.color || '#f59e0b', d.label, style, 1);
    }

    // 2. Open Positions (Entry + SL + TP)
    for (const pos of symbolPositions) {
      const isLong = pos.side === 'LONG';
      addLine(
        pos.averageEntryPrice,
        isLong ? '#10b981' : '#ef4444',
        `#${pos.ticket || ''} ${pos.side} ${pos.quantity}`,
        LineStyle.Solid,
        2
      );
      if (pos.stopLoss) {
        addLine(pos.stopLoss, '#f43f5e', `SL #${pos.ticket || ''}`, LineStyle.Dashed, 1);
      }
      if (pos.takeProfit) {
        addLine(pos.takeProfit, '#22d3ee', `TP #${pos.ticket || ''}`, LineStyle.Dashed, 1);
      }
    }

    // 3. Pending Orders
    for (const ord of symbolPending) {
      addLine(
        ord.price,
        '#fbbf24',
        `${ord.orderType} ${ord.quantity}`,
        LineStyle.Dotted,
        1
      );
    }

    // 4. Institutional Order Blocks (Active zones)
    if (showOrderBlocks && orderBlocks.length > 0) {
      for (const ob of orderBlocks.filter((o) => o.retestStatus !== 'INVALIDATED').slice(0, 4)) {
        const isBull = ob.type === 'BULLISH_OB';
        const col = isBull ? 'rgba(16, 185, 129, 0.65)' : 'rgba(239, 68, 68, 0.65)';
        addLine(ob.top, col, `${isBull ? 'Bull OB' : 'Bear OB'} High`, LineStyle.Dotted, 1);
        addLine(ob.bottom, col, `${isBull ? 'Bull OB' : 'Bear OB'} Low`, LineStyle.Dotted, 1);
      }
    }
  }, [drawings, symbolPositions, symbolPending, showOrderBlocks, orderBlocks, cleanCandles, chartMode]);

  // Pointer drag handlers for SL / TP lines
  useEffect(() => {
    if (!dragState) return;

    const handleMove = (e: MouseEvent) => {
      if (!chartContainerRef.current || !mainSeriesRef.current) return;
      const rect = chartContainerRef.current.getBoundingClientRect();
      const relY = e.clientY - rect.top;
      const price = mainSeriesRef.current.coordinateToPrice(relY);
      if (price !== null && Number.isFinite(price) && price > 0) {
        setDragState((prev) => (prev ? { ...prev, draftValue: Number(price.toFixed(effectiveDigits)) } : null));
      }
    };

    const handleUp = () => {
      setDragState((current) => {
        if (!current) return null;
        if (Math.abs(current.draftValue - current.originalValue) > 0) {
          let validationError: string | undefined;
          const latestClose = cleanCandles[cleanCandles.length - 1]?.close || current.entryPrice;
          if (current.field === 'SL') {
            if (current.side === 'LONG' && current.draftValue >= latestClose) {
              validationError = 'For LONG positions, Stop Loss should be below current price.';
            } else if (current.side === 'SHORT' && current.draftValue <= latestClose) {
              validationError = 'For SHORT positions, Stop Loss should be above current price.';
            }
          } else if (current.field === 'TP') {
            if (current.side === 'LONG' && current.draftValue <= latestClose) {
              validationError = 'For LONG positions, Take Profit should be above current price.';
            } else if (current.side === 'SHORT' && current.draftValue >= latestClose) {
              validationError = 'For SHORT positions, Take Profit should be below current price.';
            }
          }
          setPendingModification({
            ticket: current.ticket,
            field: current.field,
            side: current.side,
            entryPrice: current.entryPrice,
            newValue: current.draftValue,
            otherValue: current.otherValue,
            error: validationError,
          });
        }
        return null;
      });
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [dragState, effectiveDigits, cleanCandles]);

  // Zoom / Reset Controls using v5 Logical Range API
  const handleZoom = (factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const newSpan = Math.max(10, Math.min(cleanCandles.length + 20, span * factor));
    const newFrom = range.to - newSpan;
    chart.timeScale().setVisibleLogicalRange({ from: newFrom, to: range.to });
  };

  const handleResetView = () => {
    chartRef.current?.timeScale().fitContent();
  };

  const handleClearDrawings = async () => {
    setDrawings([]);
    setTrendlineAnchor(null);
    await clearChartDrawings(userId || 'guest', symbol);
  };

  const handleDeleteSingleDrawing = async (id: string) => {
    setDrawings((prev) => prev.filter((d) => d.id !== id));
    await deleteChartDrawing(userId || 'guest', symbol, id);
  };

  const toggleFullscreen = () => {
    setIsFullscreen((prev) => !prev);
  };

  const latest = cleanCandles[cleanCandles.length - 1];
  const displayBar = hoveredBar || latest;
  const firstClose = cleanCandles[0]?.close ?? latest?.close ?? 0;
  const netChange = (latest?.close ?? 0) - firstClose;
  const netPct = firstClose > 0 ? (netChange / firstClose) * 100 : 0;
  const isUp = netChange >= 0;
  const freshnessMeta = getFreshnessMeta(dataType, dataFreshness);

  // Compute SVG trendline coordinates synced to visible chart viewport
  const trendlineSegments = useMemo(() => {
    void overlayTick;
    const chart = chartRef.current;
    const series = mainSeriesRef.current;
    if (!chart || !series) return [];
    const ts = chart.timeScale();
    return drawings
      .filter((d) => d.type === 'trendline' && d.time1 && d.time2 && d.price2 !== undefined)
      .map((d) => {
        const x1 = ts.timeToCoordinate(d.time1 as Time);
        const x2 = ts.timeToCoordinate(d.time2 as Time);
        const y1 = series.priceToCoordinate(d.price);
        const y2 = series.priceToCoordinate(d.price2!);
        if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
        return {
          id: d.id,
          x1: Number(x1),
          y1: Number(y1),
          x2: Number(x2),
          y2: Number(y2),
          color: d.color || '#38bdf8',
        };
      })
      .filter((s): s is { id: string; x1: number; y1: number; x2: number; y2: number; color: string } => s !== null);
  }, [drawings, overlayTick]);

  // Compute interactive SL / TP drag handles
  const draggableHandles = useMemo(() => {
    void overlayTick;
    const series = mainSeriesRef.current;
    if (!series || !onModifyPosition) return [];
    const handles: Array<{
      ticket: number;
      field: 'SL' | 'TP';
      side: 'LONG' | 'SHORT';
      entryPrice: number;
      price: number;
      otherValue?: number;
      y: number;
    }> = [];

    for (const pos of symbolPositions) {
      if (!pos.ticket) continue;
      if (pos.stopLoss) {
        const activePrice =
          dragState?.ticket === pos.ticket && dragState.field === 'SL'
            ? dragState.draftValue
            : pos.stopLoss;
        const y = series.priceToCoordinate(activePrice);
        if (y !== null && y > 10) {
          handles.push({
            ticket: pos.ticket,
            field: 'SL',
            side: pos.side,
            entryPrice: pos.averageEntryPrice,
            price: activePrice,
            otherValue: pos.takeProfit,
            y,
          });
        }
      }
      if (pos.takeProfit) {
        const activePrice =
          dragState?.ticket === pos.ticket && dragState.field === 'TP'
            ? dragState.draftValue
            : pos.takeProfit;
        const y = series.priceToCoordinate(activePrice);
        if (y !== null && y > 10) {
          handles.push({
            ticket: pos.ticket,
            field: 'TP',
            side: pos.side,
            entryPrice: pos.averageEntryPrice,
            price: activePrice,
            otherValue: pos.stopLoss,
            y,
          });
        }
      }
    }
    return handles;
  }, [symbolPositions, dragState, overlayTick, onModifyPosition]);

  const activeHeight = isFullscreen
    ? typeof window !== 'undefined'
      ? Math.max(480, window.innerHeight - 170)
      : 680
    : height;

  return (
    <div
      ref={chartWrapperRef}
      className={`border border-slate-800 bg-[#090e1a] shadow-2xl overflow-hidden ${
        isFullscreen ? 'fixed inset-0 z-[100] flex flex-col rounded-none' : 'rounded-xl'
      }`}
    >
      {/* Top MT5 Toolbar */}
      <div className="border-b border-slate-800 bg-[#0d1424] px-3 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Symbol Selector + Quote */}
          <div className="flex flex-wrap items-center gap-2.5">
            {onSymbolChange ? (
              <select
                value={symbol}
                onChange={(e) => {
                  const chosen = symbolOptions.find((o) => o.symbol === e.target.value);
                  onSymbolChange(e.target.value, chosen?.market);
                }}
                aria-label="Select trading symbol"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-bold font-mono text-white focus:border-emerald-500 focus:outline-none"
              >
                {!symbolOptions.some((o) => o.symbol === symbol) && (
                  <option value={symbol}>{symbol}</option>
                )}
                {symbolOptions.map((opt) => (
                  <option key={`${opt.market || 'm'}-${opt.symbol}`} value={opt.symbol}>
                    {opt.symbol} {opt.name ? `— ${opt.name}` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <span className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-bold font-mono text-white">
                {symbol}
              </span>
            )}

            <div className="flex items-baseline gap-2 tabular-nums font-mono">
              <span className="text-base sm:text-lg font-extrabold text-white">
                {formatPriceValue(latest?.close, effectiveDigits)}
              </span>
              {latest && (
                <span className={`text-xs font-semibold ${isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {isUp ? '+' : ''}
                  {netPct.toFixed(2)}%
                </span>
              )}
              {bid !== undefined && ask !== undefined && (
                <span className="hidden md:inline text-[11px] text-slate-400">
                  Bid <span className="text-rose-300">{formatPriceValue(bid, effectiveDigits)}</span> / Ask{' '}
                  <span className="text-emerald-300">{formatPriceValue(ask, effectiveDigits)}</span>
                </span>
              )}
            </div>
          </div>

          {/* Right Action Controls: Chart Mode, Zoom, Fullscreen, BUY/SELL */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center rounded-lg border border-slate-700/80 bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setChartMode('candles')}
                className={`rounded-md p-1.5 transition ${
                  chartMode === 'candles' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
                }`}
                title="Candlestick Chart"
              >
                <CandlestickChart size={15} />
              </button>
              <button
                type="button"
                onClick={() => setChartMode('line')}
                className={`rounded-md p-1.5 transition ${
                  chartMode === 'line' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
                }`}
                title="Line Chart"
              >
                <LineChart size={15} />
              </button>
            </div>

            <div className="flex items-center rounded-lg border border-slate-700/80 bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => handleZoom(0.75)}
                className="rounded-md p-1.5 text-slate-400 hover:text-white transition"
                title="Zoom In"
              >
                <Plus size={15} />
              </button>
              <button
                type="button"
                onClick={() => handleZoom(1.33)}
                className="rounded-md p-1.5 text-slate-400 hover:text-white transition"
                title="Zoom Out"
              >
                <Minus size={15} />
              </button>
              <button
                type="button"
                onClick={handleResetView}
                className="rounded-md p-1.5 text-slate-400 hover:text-white transition"
                title="Reset Chart View"
              >
                <RotateCcw size={15} />
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                className="rounded-md p-1.5 text-slate-400 hover:text-white transition"
                title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Chart'}
              >
                {isFullscreen ? <Minimize2 size={15} /> : <Fullscreen size={15} />}
              </button>
            </div>

            {onTradeAction && (
              <div className="flex items-center gap-1.5 ml-1">
                <button
                  type="button"
                  onClick={() => onTradeAction('SELL')}
                  className="flex items-center gap-1 rounded-lg bg-rose-600/90 hover:bg-rose-500 px-3 py-1.5 text-xs font-bold font-mono text-white transition whitespace-nowrap"
                >
                  <ArrowDownRight size={13} />
                  <span>SELL</span>
                </button>
                <button
                  type="button"
                  onClick={() => onTradeAction('BUY')}
                  className="flex items-center gap-1 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 px-3 py-1.5 text-xs font-bold font-mono text-white transition whitespace-nowrap"
                >
                  <ArrowUpRight size={13} />
                  <span>BUY</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Second Row: Timeframes + Indicators Menu + Drawing Tools */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
          {/* Timeframe Selector M1 -> MN1 */}
          <div className="flex items-center gap-0.5 overflow-x-auto rounded-lg border border-slate-800 bg-slate-900/90 p-0.5 max-w-full">
            {ALL_TIMEFRAMES.map(({ tf, label }) => {
              const isSupported = !supportedIntervals || supportedIntervals.includes(tf);
              const active = selectedInterval === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  disabled={!isSupported}
                  onClick={() => isSupported && onSelectInterval(tf)}
                  title={isSupported ? `Switch to ${label}` : `${label} unavailable for this provider`}
                  className={`rounded px-2 py-1 text-[11px] font-bold font-mono transition whitespace-nowrap ${
                    active
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : isSupported
                      ? 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                      : 'text-slate-600 cursor-not-allowed opacity-50'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Drawing Tools & Indicators Dropdown */}
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Drawing Tools */}
            <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900/90 p-0.5 text-[11px] font-mono">
              <button
                type="button"
                onClick={() => {
                  setActiveTool('cursor');
                  setTrendlineAnchor(null);
                }}
                className={`flex items-center gap-1 rounded px-2 py-1 transition ${
                  activeTool === 'cursor' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                }`}
                title="Crosshair Cursor"
              >
                <MousePointer size={12} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTool('horizontal');
                  setTrendlineAnchor(null);
                }}
                className={`flex items-center gap-1 rounded px-2 py-1 transition whitespace-nowrap ${
                  activeTool === 'horizontal' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-white'
                }`}
                title="Click chart to place Horizontal Price Line"
              >
                <Minus size={12} />
                <span className="hidden sm:inline">H-Line</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTool('trendline');
                  setTrendlineAnchor(null);
                }}
                className={`flex items-center gap-1 rounded px-2 py-1 transition whitespace-nowrap ${
                  activeTool === 'trendline' ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-white'
                }`}
                title="Click two points on chart to draw a Trendline"
              >
                <TrendingUp size={12} />
                <span className="hidden sm:inline">Trend</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTool('support');
                  setTrendlineAnchor(null);
                }}
                className={`flex items-center gap-1 rounded px-2 py-1 transition whitespace-nowrap ${
                  activeTool === 'support' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
                }`}
                title="Click chart to mark Support Level"
              >
                <PencilLine size={12} />
                <span className="hidden sm:inline">Supp</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTool('resistance');
                  setTrendlineAnchor(null);
                }}
                className={`flex items-center gap-1 rounded px-2 py-1 transition whitespace-nowrap ${
                  activeTool === 'resistance' ? 'bg-rose-500/20 text-rose-300' : 'text-slate-400 hover:text-white'
                }`}
                title="Click chart to mark Resistance Level"
              >
                <Shield size={12} />
                <span className="hidden sm:inline">Res</span>
              </button>
              {drawings.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearDrawings}
                  className="flex items-center gap-1 rounded px-2 py-1 text-rose-400 hover:bg-rose-500/10 transition"
                  title="Clear all saved drawings"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>

            {/* Indicators Menu Button */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowIndicatorsMenu((p) => !p)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold font-mono text-slate-200 hover:border-emerald-500/40 transition whitespace-nowrap"
              >
                <SlidersHorizontal size={13} className="text-emerald-400" />
                <span>Indicators</span>
                <ChevronDown size={12} />
              </button>

              {showIndicatorsMenu && (
                <div className="absolute right-0 top-9 z-50 w-72 rounded-xl border border-slate-700 bg-[#0d1424] p-3 shadow-2xl text-xs font-mono space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <span className="font-bold text-white">Technical Overlays & Panes</span>
                    <button
                      type="button"
                      onClick={() => setShowIndicatorsMenu(false)}
                      className="text-slate-400 hover:text-white text-[10px]"
                    >
                      Close
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] text-slate-400 uppercase">Price Overlays</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {[
                        { label: 'EMA 9', active: showEMA9, toggle: () => setShowEMA9((v) => !v), color: 'text-cyan-300' },
                        { label: 'EMA 21', active: showEMA21, toggle: () => setShowEMA21((v) => !v), color: 'text-amber-300' },
                        { label: 'EMA 55', active: showEMA55, toggle: () => setShowEMA55((v) => !v), color: 'text-purple-300' },
                        { label: 'SMA 50', active: showSMA50, toggle: () => setShowSMA50((v) => !v), color: 'text-violet-300' },
                        { label: 'SMA 200', active: showSMA200, toggle: () => setShowSMA200((v) => !v), color: 'text-pink-300' },
                        { label: 'Bollinger (20,2)', active: showBB, toggle: () => setShowBB((v) => !v), color: 'text-indigo-300' },
                        {
                          label: hasValidVolume ? 'VWAP' : 'VWAP (No Vol)',
                          active: showVWAP && hasValidVolume,
                          toggle: () => hasValidVolume && setShowVWAP((v) => !v),
                          color: hasValidVolume ? 'text-teal-300' : 'text-slate-500',
                        },
                        { label: 'Order Blocks', active: showOrderBlocks, toggle: () => setShowOrderBlocks((v) => !v), color: 'text-emerald-300' },
                      ].map((ind) => (
                        <button
                          key={ind.label}
                          type="button"
                          onClick={ind.toggle}
                          className={`rounded border px-2 py-1.5 text-left text-[11px] transition ${
                            ind.active
                              ? `border-emerald-500/40 bg-emerald-500/10 ${ind.color}`
                              : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {ind.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5 border-t border-slate-800 pt-2">
                    <div className="text-[10px] text-slate-400 uppercase">Sub-Panels & Volume</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {[
                        { label: hasValidVolume ? 'Volume' : 'Volume (N/A)', active: showVolume && hasValidVolume, toggle: () => hasValidVolume && setShowVolume((v) => !v) },
                        { label: 'RSI (14)', active: showRSI, toggle: () => setShowRSI((v) => !v) },
                        { label: 'MACD (12,26,9)', active: showMACD, toggle: () => setShowMACD((v) => !v) },
                        { label: 'ATR (14)', active: showATR, toggle: () => setShowATR((v) => !v) },
                      ].map((sub) => (
                        <button
                          key={sub.label}
                          type="button"
                          onClick={sub.toggle}
                          className={`rounded border px-2 py-1.5 text-left text-[11px] transition ${
                            sub.active
                              ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                              : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {sub.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Drawing Tool Prompt Banner */}
      {activeTool !== 'cursor' && (
        <div className="flex items-center justify-between border-b border-amber-500/30 bg-amber-950/20 px-3 py-1.5 text-[11px] font-mono text-amber-200">
          <span>
            {activeTool === 'trendline'
              ? trendlineAnchor
                ? `Click second point on the chart to complete Trendline (Anchor: ${trendlineAnchor.price.toFixed(effectiveDigits)})`
                : 'Trendline Tool Active: Click first point on the chart'
              : `Click anywhere on the chart to place a ${activeTool.toUpperCase()} level`}
          </span>
          <button
            type="button"
            onClick={() => {
              setActiveTool('cursor');
              setTrendlineAnchor(null);
            }}
            className="text-amber-300 underline hover:text-white"
          >
            Cancel
          </button>
        </div>
      )}

      {/* SL/TP Drag Confirmation Modal / Bar */}
      {pendingModification && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-500/40 bg-sky-950/30 px-3 py-2 text-xs font-mono">
          <div className="text-slate-100">
            Modify Ticket <strong>#{pendingModification.ticket}</strong> {pendingModification.field} to{' '}
            <strong className="text-sky-300">{pendingModification.newValue.toFixed(effectiveDigits)}</strong>?
            {pendingModification.error && (
              <span className="ml-2 text-rose-400">({pendingModification.error})</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!pendingModification.error && (
              <button
                type="button"
                onClick={async () => {
                  if (onModifyPosition) {
                    const sl =
                      pendingModification.field === 'SL'
                        ? pendingModification.newValue
                        : pendingModification.otherValue;
                    const tp =
                      pendingModification.field === 'TP'
                        ? pendingModification.newValue
                        : pendingModification.otherValue;
                    await onModifyPosition(pendingModification.ticket, sl, tp);
                  }
                  setPendingModification(null);
                }}
                className="rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-400"
              >
                Confirm Modify
              </button>
            )}
            <button
              type="button"
              onClick={() => setPendingModification(null)}
              className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Main Chart Viewport */}
      <div className={`relative w-full ${isFullscreen ? 'flex-1' : ''}`}>
        {/* Loading State */}
        {loading && (
          <div
            style={{ height: `${activeHeight}px` }}
            className="flex flex-col items-center justify-center gap-3 bg-[#090e1a] text-xs font-mono text-slate-400"
          >
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-700 border-t-emerald-400" />
            <span>Loading verified OHLCV data for {symbol} ({selectedInterval.toUpperCase()})...</span>
          </div>
        )}

        {/* Error State */}
        {!loading && error && (
          <div
            style={{ height: `${activeHeight}px` }}
            className="flex flex-col items-center justify-center gap-2 bg-[#090e1a] p-6 text-center text-xs font-mono text-rose-300"
          >
            <span className="font-bold">Historical Chart Data Unavailable</span>
            <span className="max-w-md text-slate-400">{error}</span>
          </div>
        )}

        {/* Empty / No-Data State */}
        {!loading && !error && cleanCandles.length === 0 && (
          <div
            style={{ height: `${activeHeight}px` }}
            className="flex flex-col items-center justify-center gap-2 bg-[#090e1a] p-6 text-center text-xs font-mono text-slate-400"
          >
            <Layers size={24} className="text-slate-500" />
            <span>No verified OHLC candles available for {symbol} on {selectedInterval.toUpperCase()}.</span>
            <span className="text-[11px] text-slate-500">
              Select a provider-supported timeframe (e.g. D1 for EOD equities) or configure an intraday data key.
            </span>
          </div>
        )}

        {/* Lightweight Charts Canvas */}
        {!loading && !error && cleanCandles.length > 0 && (
          <>
            {/* OHLCV Crosshair HUD */}
            {displayBar && (
              <div className="pointer-events-none absolute left-3 top-2 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-[#090e1a]/80 px-2 py-1 text-[10px] font-mono tabular-nums backdrop-blur-sm border border-slate-800/70">
                <span className="font-bold text-slate-200">{symbol}</span>
                <span className="text-slate-400">
                  O <strong className="text-slate-200">{displayBar.open.toFixed(effectiveDigits)}</strong>
                </span>
                <span className="text-slate-400">
                  H <strong className="text-emerald-400">{displayBar.high.toFixed(effectiveDigits)}</strong>
                </span>
                <span className="text-slate-400">
                  L <strong className="text-rose-400">{displayBar.low.toFixed(effectiveDigits)}</strong>
                </span>
                <span className="text-slate-400">
                  C{' '}
                  <strong className={displayBar.close >= displayBar.open ? 'text-emerald-400' : 'text-rose-400'}>
                    {displayBar.close.toFixed(effectiveDigits)}
                  </strong>
                </span>
                {hasValidVolume && (
                  <span className="text-slate-400">
                    V <strong className="text-sky-300">{displayBar.volume.toLocaleString()}</strong>
                  </span>
                )}
              </div>
            )}

            <div
              ref={chartContainerRef}
              style={{
                height: `${activeHeight}px`,
                width: '100%',
                cursor: activeTool === 'cursor' ? 'crosshair' : 'cell',
              }}
            />

            {/* Trendline SVG Overlay */}
            {trendlineSegments.length > 0 && (
              <svg className="pointer-events-none absolute inset-0 h-full w-full z-10">
                {trendlineSegments.map((seg) => (
                  <g key={seg.id}>
                    <line
                      x1={seg.x1}
                      y1={seg.y1}
                      x2={seg.x2}
                      y2={seg.y2}
                      stroke={seg.color}
                      strokeWidth={1.75}
                    />
                    <circle cx={seg.x1} cy={seg.y1} r={3} fill={seg.color} />
                    <circle cx={seg.x2} cy={seg.y2} r={3} fill={seg.color} />
                  </g>
                ))}
              </svg>
            )}

            {/* Draggable SL/TP Handles */}
            {draggableHandles.length > 0 && (
              <div className="pointer-events-none absolute inset-y-0 left-3 z-20">
                {draggableHandles.map((h) => (
                  <div
                    key={`${h.ticket}-${h.field}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setDragState({
                        ticket: h.ticket,
                        field: h.field,
                        side: h.side,
                        entryPrice: h.entryPrice,
                        originalValue: h.price,
                        draftValue: h.price,
                        otherValue: h.otherValue,
                      });
                    }}
                    style={{ top: `${Math.max(24, h.y - 11)}px` }}
                    title={`Drag vertically to adjust ${h.field} for #${h.ticket}`}
                    className={`pointer-events-auto absolute flex cursor-ns-resize items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold font-mono shadow-md select-none ${
                      h.field === 'SL'
                        ? 'bg-rose-950/90 border border-rose-500/60 text-rose-200'
                        : 'bg-cyan-950/90 border border-cyan-500/60 text-cyan-200'
                    }`}
                  >
                    <span>⇅ {h.field}</span>
                    <span>{h.price.toFixed(effectiveDigits)}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Saved Drawings Chip Bar (if any) */}
      {drawings.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 bg-[#0c1322] px-3 py-1.5 text-[10px] font-mono">
          <span className="text-slate-400">Saved Drawings ({drawings.length}):</span>
          {drawings.map((d) => (
            <span
              key={d.id}
              className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300"
            >
              <span>{d.label}</span>
              <button
                type="button"
                onClick={() => handleDeleteSingleDrawing(d.id)}
                className="text-slate-500 hover:text-rose-400"
                title="Delete drawing"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Bottom Data Provenance & Freshness Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[#0d1424] px-3 py-2 text-[10px] font-mono text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`inline-flex items-center gap-1.5 font-semibold ${freshnessMeta.color}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${freshnessMeta.dot}`} />
            <span>{freshnessMeta.label}</span>
          </span>
          <span>·</span>
          <span>
            Source: <strong className="text-slate-200">{provider || 'Market Engine'}</strong>
          </span>
          {marketLabel && (
            <>
              <span>·</span>
              <span>{marketLabel}</span>
            </>
          )}
          {aggregatedFrom && (
            <>
              <span>·</span>
              <span className="text-sky-300">Aggregated from {aggregatedFrom}</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-3 tabular-nums">
          <span>Bars: {cleanCandles.length}</span>
          <span>·</span>
          <span>
            Updated:{' '}
            {lastUpdated
              ? new Date(lastUpdated).toLocaleTimeString()
              : latest
              ? new Date(latest.time * 1000).toLocaleTimeString()
              : '—'}
          </span>
        </div>
      </div>
    </div>
  );
};

export default FinancialChart;
