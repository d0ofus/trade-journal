"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  AutoscaleInfo,
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  IChartApi,
  ISeriesApi,
  LineSeries,
  type MouseEventParams,
  UTCTimestamp,
} from "lightweight-charts";
import { Crosshair, Download, Maximize2, Minimize2, Info, X, Eye, EyeOff, BookOpen } from "lucide-react";
import { assertCaptureSize, captureRenderFrame, chartBitmapRatio, type CaptureFrame } from "@/lib/workstation/capture-resolution";
import {
  Candle,
  CandleResult,
  ChartPanel,
  Drawing,
  Interval,
  Point,
  Tool,
  Trade,
  WorkstationAdapter,
  WorkspacePreferences,
  intervals,
  seconds,
} from "@/lib/workstation/types";
import {
  completedCandles,
  executionBar,
  movingAverage,
  volumeMovingAverage,
  logicalTimeIndex,
  visibleDrawings,
} from "@/lib/workstation/math";
import {
  CandleHistory,
  HistoryRange,
  HistoryState,
  initialHistoryRange,
  indicatorWarmupRange,
  preloadHistoryRange,
  fitTradeHistoryRange,
  preserveHistoryViewport,
} from "@/lib/workstation/history";
import { Hit, hitAt, PaintOptions, paintChart } from "./chart-paint";
import { translateMeasurement } from "@/lib/workstation/measurement-drag";
import { volumeColor } from "@/lib/workstation/volume-style";
import { drawingStyleFor } from "@/lib/workstation/drawing-style";
import { matchMouseCommand, type ShortcutPreferences } from "@/lib/workstation/shortcuts";
import {
  ChartDateTarget,
  dateTargetAnchor,
  dateTargetIsVisible,
} from "@/lib/workstation/date-link";

export type ChartHandle = {
  timezone: () => import("@/lib/workstation/chart-timezone").ChartTimezone;
  focus: () => void;
  inspect: (id: string) => void;
  cancel: () => void;
  capture: (light?: boolean, scale?: number) => Promise<HTMLCanvasElement>;
  captureFrame: () => CaptureFrame;
  fit: () => void;
  resetPriceScale: () => void;
  beforeTrade: () => void;
  toggleSession: () => void;
  toggleComparison: () => void;
  toggleLabels: () => void;
  reveal: (target: ChartDateTarget) => void;
  view: () => HistoryRange | null;
};
type Props = {
  systemTimezone?: string;
  onTimezoneChange?: (mode: import("@/lib/workstation/chart-timezone").ChartTimezoneMode) => void;
  onTimezoneSession?: (tradeId: string, panel: string, session: CandleResult["session"]) => void;
  indicatorScheduler: IndicatorScheduler;
  onToggleRvol: () => void;
  captureLocked: boolean;
  drawingStore?: DrawingStore;
  panel: ChartPanel;
  trade: Trade;
  adapter: WorkstationAdapter;
  preferences: WorkspacePreferences;
  labelMode: WorkspacePreferences["labels"];
  drawings: Drawing[];
  temporarilyHiddenIds?: ReadonlySet<string>;
  selected: string | null;
  selectedExecution: string | null;
  tool: Tool;
  shortcuts?: ShortcutPreferences;
  onCommand: (id: string) => void;
  replay: number | null;
  active: boolean;
  onActive: () => void;
  onInterval: (interval: Interval) => void;
  onPanel?: (patch: Partial<ChartPanel>) => void;
  onDrawing: (drawing: Drawing) => void;
  onSelect: (id: string | null) => void;
  onEditDrawing?: (id: string) => void;
  onExecution: (id: string) => void;
  onToolDone: () => void;
  register: (id: string, handle: ChartHandle | null) => void;
  onDownload: () => void;
  onDateClick: (target: ChartDateTarget) => void;
  fullscreen: boolean;
  fullscreenJournal?: boolean;
  onJournal?: () => void;
  onFullscreen: () => void;
  fullscreenTitle: string;
  beforeTradeTitle: string;
  fitTitle: string;
  sessionTitle: string;
  comparisonTitle: string;
  labelsTitle: string;
  style?: CSSProperties;
  onToggleLabels: () => void;
  onPriceAdjustment?: (adjustment: SplitAdjustment | undefined) => void;
  onBenchmarkAdjustment?: (context: BenchmarkDrawingContext | null) => void;
  onHistoryReady?: (tradeId: string) => void;
  initialRange?: HistoryRange | null;
  onViewChange?: (range: HistoryRange) => void;
};
import { diagnoseExecution, executionDiagnosticSummary } from "@/lib/workstation/execution-diagnostics";
import { executionVisibility, visibilityLabels, visibilitySummary, type ExecutionVisibility } from "@/lib/workstation/execution-visibility";
import { ExecutionDetails } from "./execution-details";
import { createOhlcLegend } from "./ohlc-legend";
import { hasExtendedSession, SessionBackground } from "./session-background";

import { beforeEntryBoundary, beforeEntryCandles, beforeEntryDrawings } from "@/lib/workstation/before-entry";
import { executionColors, benchmarkColor, selectBenchmark, toggleBenchmark } from "@/lib/workstation/comparison";
import { createBenchmarkLayer, benchmarkStyle, benchmarkScale, benchmarkPaneScale, sizeBenchmarkPanes } from "./benchmark-layer";
import { useBenchmark } from "./use-benchmark";
import { splitAdjustedTrade, type SplitAdjustment } from "@/lib/workstation/split-adjustment";
import { tradeChartSession } from "@/lib/workstation/chart-session";
import type { DrawingStore } from "./annotation-text-input";
import { matchesDrawingTarget, projectDrawing, supportsBenchmarkDrawing, type BenchmarkDrawingContext } from "@/lib/workstation/drawing-target";
import { drawingPane, insideDrawingPane, panePoint, offsetPaneHits } from "./drawing-pane";
import { restoreRvol, rvolDescription, rvolMode, rvolPaneRatio, rvolTitle } from "@/lib/workstation/rvol";
import { IndicatorScheduler } from "@/lib/workstation/indicator-scheduler";
import { useRvol } from "./use-rvol";
import { addRvolSeries, paintRvolLegend, setRvolData, sizeWorkspacePanes } from "./rvol-layer";
import { chartTimestamp } from "@/lib/workstation/chart-timezone";
import { applyChartTimezone, useChartTimezone } from "./use-chart-timezone";
import { ChartTimezoneSelector } from "./chart-timezone-selector";

const asTime = (time: number) => time as UTCTimestamp;

export function TradeChart(input: Props) {
  // A panel's session is part of its data identity. Sibling preference changes
  // must not recreate this trade object and restart its history session.
  const trade = useMemo(() => ({ ...input.trade, chartSession: tradeChartSession(input.trade, input.panel.session) }), [input.trade, input.panel.session]);
  const [historyState, setHistoryState] = useState<HistoryState | null>(null);
  const result = historyState?.result ?? { candles: [], warning: "", source: "" };
  const timezone = useChartTimezone(input.preferences.chartTimezone, result.session, input.systemTimezone);
  const timezoneRef = useRef(timezone); timezoneRef.current = timezone;
  const timezoneSessionCallback = useRef(input.onTimezoneSession); timezoneSessionCallback.current = input.onTimezoneSession;
  useEffect(() => { timezoneSessionCallback.current?.(input.trade.id, input.panel.id, result.session); }, [input.trade.id, input.panel.id, result.session]);
  const adjustedTrade = useMemo(() => splitAdjustedTrade(trade, result.splitAdjustment), [trade, result.splitAdjustment]);
  const benchmarkContext = useRef<BenchmarkDrawingContext | null>(null);
  const drawings = input.drawings.map(d => projectDrawing(d, result.splitAdjustment, benchmarkContext.current));
  const props = { ...input, trade: adjustedTrade, drawings,
    currentDrawings: () => (input.drawingStore?.getSnapshot()?.value.drawings ?? input.drawings).map(d => projectDrawing(d, result.splitAdjustment, benchmarkContext.current)),
    onDrawing: (drawing: Drawing) => input.onDrawing(projectDrawing(drawing, result.splitAdjustment, benchmarkContext.current, true)) };
  const adjustmentCallback = useRef(input.onPriceAdjustment); adjustmentCallback.current = input.onPriceAdjustment;
  useEffect(() => { adjustmentCallback.current?.(result.splitAdjustment); }, [result.splitAdjustment]);
  const container = useRef<HTMLElement>(null);
  const ohlcHost = useRef<HTMLDivElement>(null);
  const ohlcLegend = useRef<ReturnType<typeof createOhlcLegend> | null>(null);
  const ohlcContext = useRef("");
  const benchmarkHost = useRef<HTMLDivElement>(null);
  const benchmarkLayer = useRef<ReturnType<typeof createBenchmarkLayer> | null>(null);
  const rvolSeries = useRef<ISeriesApi<"Histogram"> | null>(null);
  const rvolActivation = useRef<Promise<void>>(Promise.resolve());
  const rawVolumeSeries = useRef<ISeriesApi<"Histogram"> | null>(null);
  const rvolLegend = useRef<HTMLDivElement>(null);
  const inspectedRvolTime = useRef<number | null>(null);
  const paneGesture = useRef(0);
  const rvolSettings = useMemo(() => restoreRvol(input.preferences.rvol), [input.preferences.rvol]);
  const beforeEntryView = useRef<{ range: { from: number; to: number }; candles: Candle[]; interval: Interval; context: string } | null>(null);
  const wasBeforeEntry = useRef(false);
  const sessionBackground = useRef<SessionBackground | null>(null);
  const host = useRef<HTMLDivElement>(null),
    overlay = useRef<HTMLCanvasElement>(null),
    chart = useRef<IChartApi | null>(null),
    series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const bars = useRef<Candle[]>([]),
    hits = useRef<Hit[]>([]),
    paintRef = useRef<() => void>(() => {});
  const getSnapshot = input.drawingStore?.getSnapshot, subscribe = input.drawingStore?.subscribe;
  const drawingStore = useMemo(() => getSnapshot && subscribe ? { getSnapshot, subscribe } : undefined, [getSnapshot, subscribe]);
  useEffect(() => {
    if (!drawingStore) return;
    let prior = drawingStore.getSnapshot()?.value.drawings;
    return drawingStore.subscribe(() => { const next = drawingStore.getSnapshot()?.value.drawings; if (next !== prior) { prior = next; paintRef.current(); } });
  }, [drawingStore]);
  const history = useRef<CandleHistory | null>(null),
    checkHistory = useRef<() => void>(() => {}),
    autoPages = useRef(0);
  const loading = (!!historyState?.interval && historyState.interval !== props.panel.interval) || ((!historyState || historyState.loading === "initial") && !result.candles.length);
  const failure = historyState?.failed === "initial" && !result.candles.length ? historyState.error : "";
  const [reload, setReload] = useState(0);
  const [visibility, setVisibility] = useState<ExecutionVisibility[]>([]);
  const visibilityKey = useRef("");
  const ownHandle = useRef<ChartHandle | null>(null);
  const [fillsOpen, setFillsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const historyResult = useRef(result); historyResult.current = result;
  const [visibleWindow, setVisibleWindow] = useState<HistoryRange | null>(null);
  const [visibleBars, setVisibleBars] = useState(0);
  const clickGesture = useRef<{
    pointerId: number;
    x: number;
    y: number;
    moved: boolean;
    target?: ChartDateTarget;
    execution?: string;
  } | null>(null);
  const focusedWindow = useRef<HistoryRange | null>(null);
  const focusedTarget = useRef<{
    target: ChartDateTarget;
    width: number;
  } | null>(null);
  const interpretationVersion = useRef(props.trade.timeInterpretationVersion);
  const historyPopover = useRef<HTMLDivElement>(null);
  const navigation = useRef<{
    time: number;
    trade: string;
    fit: boolean;
    range?: HistoryRange;
    reveal?: { target: ChartDateTarget; width: number };
  } | null>(null);
  const destination = useRef<{
    time: number;
    fit: boolean;
    range?: HistoryRange;
    reveal?: { target: ChartDateTarget; width: number };
  } | null>(null);
  const requestFit = useRef<() => void>(() => {});
  const revealRef = useRef<(target: ChartDateTarget, width: number) => void>(
    () => {},
  );
  const pending = useRef<Point | null>(null),
    draft = useRef<Drawing | null>(null),
    drag = useRef<{ drawing: Drawing; point?: number; resizeNote?: { startX: number; width: number; direction: 1 | -1 }; offset?: { x: number; y: number }; whole?: { start: { x: number; y: number }; candles: Candle[] } } | null>(null);
  const previewPin = useRef<string | null>(null), touchPin = useRef<string | null>(null);
  const shortcutButton = useRef<number | null>(null);
  const dimensions = useRef({ width: 0, height: 0 }),
    currentInterval = useRef<Interval>(props.panel.interval),
    currentSession = useRef(props.trade.chartSession),
    lastData = useRef<Candle[]>([]);
  const renderedData = useRef<Candle[]>([]),
    currentTrade = useRef(props.trade.id);
  const changingData = useRef(false);
  const viewBeforeUpdate = useRef<{ from: number; to: number } | null>(null);
  const wasReplaying = useRef(props.replay !== null);
  const beforeReplay = useRef<{
    range: { from: number; to: number };
    candles: Candle[];
    interval: Interval;
    trade: string;
  } | null>(null);
  const fitRef = useRef<() => void>(() => {}),
    dataReady = useRef(false);
  const entryBoundary = beforeEntryBoundary(props.trade, props.panel.interval, result.session);
  const beforeEntry = !!props.panel.beforeEntry && entryBoundary !== null;
  const beforeEntryActive = useRef(beforeEntry); beforeEntryActive.current = beforeEntry;
  const data = useMemo(() => {
    const completed = completedCandles(result.candles, props.panel.interval, props.replay, result.session);
    return beforeEntry ? beforeEntryCandles(completed, props.trade, props.panel.interval, result.session) : completed;
  }, [result.candles, result.session, props.panel.interval, props.replay, props.trade, beforeEntry]);
  bars.current = data;
  const rvol = useRvol({ settings: rvolSettings, result, candles: data, interval: props.panel.interval, trade, adapter: props.adapter, scheduler: props.indicatorScheduler, visible: visibleWindow, cutoff: Math.min(props.replay ?? Infinity, beforeEntry ? entryBoundary ?? Infinity : Infinity), paused: loading || !!failure || props.captureLocked });
  const rvolState = useRef({ ...rvol, mode: rvolMode(rvolSettings.mode, props.panel.interval), settings: rvolSettings });
  rvolState.current = { ...rvol, mode: rvolMode(rvolSettings.mode, props.panel.interval), settings: rvolSettings };

  useEffect(() => {
    const changedTimeBasis = interpretationVersion.current !== trade.timeInterpretationVersion;
    interpretationVersion.current = trade.timeInterpretationVersion;
    if (changedTimeBasis) { focusedWindow.current = null; focusedTarget.current = null; beforeReplay.current = null; }
    const visible =
      !changedTimeBasis && currentTrade.current === trade.id
        ? chart.current?.timeScale().getVisibleRange()
        : null;
    const intervalContext =
      (currentInterval.current !== props.panel.interval || currentSession.current !== trade.chartSession) &&
      visible &&
      typeof visible.from === "number" &&
      typeof visible.to === "number"
        ? {
            time: (visible.from + visible.to) / 2,
            range: { from: visible.from, to: visible.to },
            fit: false,
            trade: trade.id,
          }
        : null;
    // A timezone confirmation changes markers and auto session, while a saved viewport stays put.
    const requested: typeof navigation.current = changedTimeBasis && !latest.current.initialRange ? { time: trade.openTime, trade: trade.id, fit: true } :
      navigation.current?.trade === trade.id
        ? navigation.current
        : intervalContext ?? (latest.current.initialRange ? { time: (latest.current.initialRange.from + latest.current.initialRange.to) / 2, trade: trade.id, fit: false, range: latest.current.initialRange } : null);
    if (
      currentTrade.current !== trade.id ||
      currentInterval.current !== props.panel.interval || currentSession.current !== trade.chartSession
    ) {
      focusedWindow.current = requested?.range ?? null;
      focusedTarget.current = requested?.reveal ?? null;
    }
    navigation.current = null;
    destination.current = requested;
    const context = requested
      ? (requested.range ?? {
          from: requested.time - seconds[props.panel.interval] * 24,
          to: requested.time + seconds[props.panel.interval] * 24,
        })
      : visible &&
          typeof visible.from === "number" &&
          typeof visible.to === "number"
        ? { from: visible.from, to: visible.to }
        : null;
    dataReady.current = false;
    sessionBackground.current?.setData([], props.panel.interval, undefined, latest.current.preferences.theme === "light");
    const nextOhlcContext = JSON.stringify([trade.id, props.panel.interval, trade.chartSession, trade.timeInterpretationVersion]);
    if (ohlcContext.current !== nextOhlcContext) ohlcLegend.current?.reset();
    else ohlcLegend.current?.update(null);
    ohlcContext.current = nextOhlcContext;
    pending.current = null;
    draft.current = null;
    autoPages.current = 0;
    setHistoryState(null);
    let disposed = false;
    latest.current.indicatorScheduler.foreground(latest.current.panel.id, true);
    const indicatorPeriods = Math.max(0, ...latest.current.preferences.averages,
      latest.current.preferences.volume && latest.current.preferences.volumeAverage.enabled ? latest.current.preferences.volumeAverage.period : 0);
    const restoredHistory = requested?.range ? indicatorWarmupRange(requested.range, props.panel.interval, indicatorPeriods) : null;
    const session = new CandleHistory(
      props.adapter,
      trade,
      props.panel.interval,
      // Restore the exact viewport, including bounded indicator warm-up context
      // so longer averages do not disappear after a narrow saved view is reloaded.
      restoredHistory && !(intervalContext && beforeEntryActive.current) ? { from: restoredHistory.from, to: Math.min(restoredHistory.to, restoredHistory.from + ({ "5m": 14, "10m": 21, "15m": 28, "1h": 90, "1d": 365, "1wk": 1825 }[props.panel.interval]) * 86400) } : initialHistoryRange(trade, props.panel.interval, context),
      (state) => {
        latest.current.indicatorScheduler.foreground(latest.current.panel.id, !!state.loading);
        setHistoryState(state);
        dataReady.current = state.result.candles.length > 0 || (!state.loading && !state.failed);
      },
    );
    history.current = session;
    void (async () => {
      const started = await session.start();
      if (started && requested?.range) await session.cover(requested.range);
      if (disposed) return;
      if (requested?.fit && session.state.result.candles.length) { destination.current = requested; }
      dataReady.current = session.state.result.candles.length > 0 || session.state.failed !== "initial";
      setHistoryState(session.state);
      if (session.state.result.candles.length) latest.current.onHistoryReady?.(trade.id);
      if (started && !requested && !context && props.panel.interval === "1h") {
        void session.preload(preloadHistoryRange(trade, props.panel.interval));
      }
    })();
    return () => {
      disposed = true;
      session.dispose();
      latest.current.indicatorScheduler.foreground(latest.current.panel.id, false);
      if (history.current === session) history.current = null;
    };
  }, [props.adapter, trade, props.panel.interval, reload]);

  useEffect(() => {
    if (!historyOpen) return;
    const close = (event: PointerEvent) => {
      if (
        !historyPopover.current?.contains(event.target as Node) &&
        !(event.target as Element).closest(".ws-history-toggle")
      )
        setHistoryOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [historyOpen]);

  useEffect(() => {
    if (!host.current || !overlay.current || !ohlcHost.current) return;
    ohlcLegend.current = createOhlcLegend(ohlcHost.current);
    const p = latest.current;
    const api = createChart(host.current, {
      autoSize: false,
      layout: {
        background: { type: ColorType.Solid, color: "#10151f" },
        textColor: "#7e899e",
        fontFamily: "Inter, system-ui, sans-serif",
        fontSize: 10,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "#1b2230", visible: p.preferences.gridlines.vertical },
        horzLines: { color: "#1b2230", visible: p.preferences.gridlines.horizontal },
      },
      rightPriceScale: {
        borderVisible: false,
        minimumWidth: 60,
        scaleMargins: { top: 0.16, bottom: 0.22 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        barSpacing: 7,
        // Shared calendar windows may contain thousands of intraday bars.
        minBarSpacing: 0.001,
      },
      crosshair: {
        mode: 0,
        vertLine: { color: "#68758c", labelBackgroundColor: "#39465e" },
        horzLine: { color: "#68758c", labelBackgroundColor: "#39465e" },
      },
    });
    const candles = api.addSeries(CandlestickSeries, {
      upColor: "#38bfa6",
      downColor: "#e47886",
      wickUpColor: "#38bfa6",
      wickDownColor: "#e47886",
      borderVisible: false,
      priceLineVisible: false,
      lastValueVisible: false,
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original();
        if (!info?.priceRange) return info;
        const range = api.timeScale().getVisibleRange();
        const lowTime =
            typeof range?.from === "number" ? range.from : -Infinity,
          highTime = typeof range?.to === "number" ? range.to : Infinity;
        for (const e of latest.current.trade.executions) {
          const markerTime = executionBar(e, bars.current, latest.current.panel.interval, historyResult.current.session)?.time;
          if (
            markerTime !== undefined && markerTime >= lowTime &&
            markerTime <= highTime &&
            (latest.current.replay === null || e.time <= latest.current.replay)
          ) {
            info.priceRange.minValue = Math.min(
              info.priceRange.minValue,
              e.price,
            );
            info.priceRange.maxValue = Math.max(
              info.priceRange.maxValue,
              e.price,
            );
          }
        }
        return info;
      },
    });
    api.timeScale().applyOptions({
      shiftVisibleRangeOnNewBar: false,
      lockVisibleTimeRangeOnResize: true,
    });
    chart.current = api;
    series.current = candles;
    if (benchmarkHost.current) benchmarkLayer.current = createBenchmarkLayer(api, benchmarkHost.current);
    const x = (time: number) => {
      const list = bars.current;
      if (!list.length) return null;
      let lo = 0,
        hi = list.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].time < time) lo = mid + 1;
        else hi = mid - 1;
      }
      let logical: number;
      if (lo < list.length && list[lo].time === time) logical = lo;
      else if (lo === 0)
        logical =
          (time - list[0].time) / seconds[latest.current.panel.interval];
      else if (lo >= list.length)
        logical =
          list.length -
          1 +
          (time - list[list.length - 1].time) /
            seconds[latest.current.panel.interval];
      else
        logical =
          lo -
          1 +
          (time - list[lo - 1].time) / (list[lo].time - list[lo - 1].time);
      return api.timeScale().logicalToCoordinate(logical as never);
    };
    const options = (
      exporting = false,
      light = latest.current.preferences.theme === "light",
    ): PaintOptions => ({
      ...dimensions.current,
      plotWidth: api.timeScale().width(),
      plotHeight: api.paneSize(0).height,
      x,
      y: (price) => candles.priceToCoordinate(price),
      drawings: visibleDrawings([
        ...(beforeEntryActive.current ? beforeEntryDrawings(latest.current.currentDrawings(), bars.current, latest.current.panel.interval, historyResult.current.session) : latest.current.currentDrawings()).filter((d) => d.id !== draft.current?.id),
        ...(draft.current ? beforeEntryActive.current ? beforeEntryDrawings([draft.current], bars.current, latest.current.panel.interval, historyResult.current.session) : [draft.current] : []),
      ], p.panel.id, latest.current.replay, latest.current.temporarilyHiddenIds),
      trade: beforeEntryActive.current ? { ...latest.current.trade, executions: [] } : latest.current.trade,
      executionColors: executionColors(latest.current.preferences.executionColors),
      beforeEntry: beforeEntryActive.current,
      candles: bars.current,
      interval: latest.current.panel.interval,
      labels: latest.current.labelMode,
      session: historyResult.current.session,
      covered: historyResult.current.cache?.covered,
      visibleRange: api.timeScale().getVisibleRange() as HistoryRange | null,
      selected: latest.current.selected,
      selectedExecution: latest.current.selectedExecution,
      pinPreview: previewPin.current,
      capturePinNotes: latest.current.preferences.capturePinNotes,
      light,
      export: exporting,
      replay: latest.current.replay,
    });
    let frame = 0;
    const paint = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const canvas = overlay.current,
          ctx = canvas?.getContext("2d");
        if (!ctx || !canvas) return;
        const { width, height } = dimensions.current,
          ratio = window.devicePixelRatio || 1;
        if (
          canvas.width !== Math.round(width * ratio) ||
          canvas.height !== Math.round(height * ratio)
        ) {
          canvas.width = Math.round(width * ratio);
          canvas.height = Math.round(height * ratio);
          canvas.style.width = `${width}px`;
          canvas.style.height = `${height}px`;
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        if (dataReady.current) {
          const o = options();
          if (container.current) container.current.dataset.primaryPaneHeight = String(o.plotHeight);
          const rows = executionVisibility({ ...o, executions: o.trade.executions });
          hits.current = paintChart(ctx, { ...o, drawings: o.drawings.filter(d => !d.target) }, rows);
          const benchmark = benchmarkLayer.current?.drawingSurface(), pane = host.current && benchmark && drawingPane(api, benchmark.series.getPane(), host.current);
          if (benchmark && pane && latest.current.panel.benchmarkMode === "pane" && latest.current.panel.benchmark === benchmark.symbol && benchmarkContext.current?.ready && benchmarkContext.current.symbol === benchmark.symbol) {
            const target = { kind: "benchmark" as const, symbol: benchmark.symbol };
            ctx.save(); ctx.translate(0, pane.top);
            const paneHits = paintChart(ctx, { ...o, height: pane.height, plotHeight: pane.height, plotWidth: pane.width, drawings: o.drawings.filter(d => matchesDrawingTarget(d, target)), y: price => benchmark.series.priceToCoordinate(price), candles: benchmark.candles, trade: { ...o.trade, executions: [] }, labels: "hidden", selectedExecution: null }, []);
            ctx.restore(); hits.current.push(...offsetPaneHits(paneHits, pane.top));
            if (container.current) { container.current.dataset.benchmarkPaneTop = String(pane.top); container.current.dataset.benchmarkPaneHeight = String(pane.height); }
          } else if (container.current) { delete container.current.dataset.benchmarkPaneTop; delete container.current.dataset.benchmarkPaneHeight; }
          const rvolPane = rvolSeries.current && host.current ? drawingPane(api, rvolSeries.current.getPane(), host.current) : null;
          if (rvolPane && rvolLegend.current) {
            rvolLegend.current.style.top = `${rvolPane.top + 3}px`;
            rvolLegend.current.style.maxWidth = `${rvolPane.width - 12}px`;
            const state = rvolState.current, visible = api.timeScale().getVisibleRange();
            const time = inspectedRvolTime.current ?? (visible && typeof visible.to === "number" ? visible.to : Infinity);
            const point = state.points.findLast(p => p.time <= time);
            const title = rvolLegend.current.querySelector("[data-rvol-title]");
            const description = rvolLegend.current.querySelector("[data-rvol-description]");
            if (title) title.textContent = rvolTitle(state.mode, state.settings.lookback);
            if (description) { description.textContent = rvolDescription(point, state.loading, state.error); description.setAttribute("title", description.textContent); }
            rvolLegend.current.style.visibility = "visible";
            if (container.current) { container.current.dataset.rvolPaneTop = String(rvolPane.top); container.current.dataset.rvolPaneHeight = String(rvolPane.height); }
          } else { if (rvolLegend.current) rvolLegend.current.style.visibility = "hidden"; if (container.current) { delete container.current.dataset.rvolPaneTop; delete container.current.dataset.rvolPaneHeight; } }
          container.current?.querySelectorAll<HTMLButtonElement>("[data-pin-target]").forEach(button => {
            const hit = hits.current.find(h => h.id === button.dataset.pinTarget && h.kind === "drawing" && h.point === undefined);
            button.hidden = !hit;
            if (hit) { button.style.left = `${hit.x}px`; button.style.top = `${hit.y}px`; button.style.width = `${hit.w}px`; button.style.height = `${hit.h}px`; }
          });
          if (container.current) container.current.dataset.pinPreview = previewPin.current ?? "";
          const key = JSON.stringify([latest.current.trade.id, latest.current.trade.timeInterpretationVersion, rows.map(r => [r.diagnostic.execution.id, r.reason, r.diagnostic.status, r.diagnostic.candle?.time])]);
          if (key !== visibilityKey.current) { visibilityKey.current = key; setVisibility(rows); }
        }
      });
    };
    paintRef.current = paint;
    let resizedFullscreen = false;
    const resize = new ResizeObserver((entries) => {
      autoPages.current = 0;
      const { width, height } = entries[0].contentRect;
      if (width < 20 || height < 20) return;
      dimensions.current = {
        width: Math.floor(width),
        height: Math.floor(height),
      };
      const visible = latest.current.fullscreen || resizedFullscreen ? api.timeScale().getVisibleLogicalRange() : null;
      resizedFullscreen = latest.current.fullscreen;
      api.resize(Math.floor(width), Math.floor(height));
      if (visible) api.timeScale().setVisibleLogicalRange(visible);
      paint();
    });
    resize.observe(host.current);
    let historyTimer: ReturnType<typeof setTimeout>;
    checkHistory.current = () => {
      const session = history.current,
        range = api.timeScale().getVisibleLogicalRange();
      if (
        !session ||
        !range ||
        !dataReady.current ||
        session.state.loading ||
        session.state.failed ||
        !bars.current.length ||
        autoPages.current <= 0
      )
        return;
      const threshold = Math.min(
        200,
        Math.max(20, (range.to - range.from) * 0.2),
      );
      const direction =
        range.from < threshold && !session.state.messages.older
          ? "older"
          : !beforeEntryActive.current && latest.current.replay === null &&
              range.to > bars.current.length - 1 - threshold &&
              !session.state.messages.newer
            ? "newer"
            : null;
      if (direction) {
        autoPages.current--;
        void session.extend(direction, false, Math.ceil(threshold + (direction === "older" ? Math.max(0, -range.from) : Math.max(0, range.to - bars.current.length))));
      }
    };
    const rangeChanged = () => {
      if (!changingData.current) benchmarkLayer.current?.refresh();
      paint();
      clearTimeout(historyTimer);
      historyTimer = setTimeout(() => {
        const range = api.timeScale().getVisibleRange();
        const logical = api.timeScale().getVisibleLogicalRange();
        setVisibleBars(logical ? logical.to - logical.from : 0);
        if (
          range &&
          typeof range.from === "number" &&
          typeof range.to === "number"
        ) {
          const window = { from: range.from, to: range.to };
          if (latest.current.replay === null && !changingData.current && dataReady.current && window.to > window.from) latest.current.onViewChange?.(window);
          setVisibleWindow((previous) =>
            previous?.from === window.from && previous?.to === window.to
              ? previous
              : window,
          );
        }
        if (!range) setVisibleWindow(null);
        checkHistory.current();
      }, 180);
    };
    const background = new SessionBackground();
    sessionBackground.current = background;
    candles.attachPrimitive(background);
    api.timeScale().subscribeVisibleLogicalRangeChange(rangeChanged);
    let syncing = false;
    const crosshairMoved = (event: MouseEventParams) => {
      paint();
      if (
        syncing ||
        changingData.current ||
        !dataReady.current ||
        !event.sourceEvent ||
        !event.point ||
        typeof event.time !== "number"
      )
        return;
      inspectedRvolTime.current = event.time;
      ohlcLegend.current?.inspect(event.seriesData.get(candles));
      benchmarkLayer.current?.inspect(event.time);
      if (!latest.current.preferences.linked) return;
      window.dispatchEvent(
        new CustomEvent("workstation-crosshair", {
          detail: { source: p.panel.id, time: event.time },
        }),
      );
    };
    api.subscribeCrosshairMove(crosshairMoved);
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ source: string; time: number }>)
        .detail;
      if (
        detail.source === p.panel.id ||
        !latest.current.preferences.linked ||
        changingData.current ||
        !dataReady.current
      )
        return;
      inspectedRvolTime.current = detail.time;
      const bar = executionBar(
        { time: detail.time } as never,
        renderedData.current,
        latest.current.panel.interval,
        historyResult.current.session,
      );
      syncing = true;
      try {
        if (
          bar &&
          api.timeScale().timeToCoordinate(asTime(bar.time)) !== null &&
          candles.priceToCoordinate(bar.close) !== null
        ) {
          api.setCrosshairPosition(bar.close, asTime(bar.time), candles);
          // Lightweight Charts does not emit crosshair events for synthetic positions.
          ohlcLegend.current?.inspect(bar);
          benchmarkLayer.current?.inspect(bar.time);
        } else api.clearCrosshairPosition();
      } finally {
        syncing = false;
      }
    };
    window.addEventListener("workstation-crosshair", sync);
    const resetPriceScale = () => {
      candles.priceScale().setAutoScale(true);
      paint();
    };
    const fit = () => {
      focusedWindow.current = null;
      focusedTarget.current = null;
      if (!bars.current.length) return;
      const trade = latest.current.trade,
        interval = latest.current.panel.interval;
      const padding = Math.max(
        seconds[interval] * 10,
        (trade.closeTime - trade.openTime) * 0.35,
      );
      const min = bars.current[0].time,
        max = bars.current[bars.current.length - 1].time;
      const from = Math.max(min, trade.openTime - padding),
        to = Math.min(max, trade.closeTime + padding);
      if (to > from)
        api.timeScale().setVisibleRange({ from: asTime(from), to: asTime(to) });
      else api.timeScale().fitContent();
      resetPriceScale();
    };
    fitRef.current = fit;
    const navigate = (
      time: number,
      fitTrade: boolean,
      range?: HistoryRange,
      reveal?: { target: ChartDateTarget; width: number },
    ) => {
      const p = latest.current;
      navigation.current = {
        time,
        trade: p.trade.id,
        fit: fitTrade,
        range,
        reveal,
      };
      setReload((n) => n + 1);
    };
    requestFit.current = () => {
      if (beforeEntryActive.current) {
        const size = api.timeScale().getVisibleLogicalRange();
        api.timeScale().setVisibleLogicalRange({ from: bars.current.length - Math.max(30, size ? size.to - size.from : 120), to: bars.current.length + 2 });
        return;
      }
      focusedWindow.current = null; focusedTarget.current = null;
      const p = latest.current;
      if (
        p.replay === null &&
        (!executionBar(
          { time: p.trade.openTime } as never,
          bars.current,
          p.panel.interval,
          historyResult.current.session,
        ) ||
          !executionBar(
            { time: p.trade.closeTime } as never,
            bars.current,
            p.panel.interval,
            historyResult.current.session,
          ))
      )
        navigate((p.trade.openTime + p.trade.closeTime) / 2, true, fitTradeHistoryRange(p.trade, p.panel.interval));
      else fit();
    };
    const targetAnchor = (target: ChartDateTarget) =>
      dateTargetAnchor(
        target,
        bars.current,
        latest.current.trade.executions.filter(
          (fill) =>
            latest.current.replay === null ||
            fill.time <= latest.current.replay,
        ),
      );
    revealRef.current = (target, width) => {
      if (!bars.current.length) return;
      const time = targetAnchor(target);
      const containing = executionBar(
        { time } as never,
        bars.current,
        latest.current.panel.interval,
        historyResult.current.session,
      );
      let index = containing
        ? bars.current.indexOf(containing)
        : bars.current.findIndex((bar) => bar.time >= time);
      if (index < 0) index = bars.current.length - 1;
      api.timeScale().setVisibleLogicalRange({
        from: index - width / 2,
        to: index + width / 2,
      });
      paint();
    };
    const handle: ChartHandle = {
      timezone: () => timezoneRef.current,
      inspect: (id) => setInspectedId(id),
      focus: () => container.current?.focus({ preventScroll: true }),
      cancel: () => {
        pending.current = null;
        draft.current = null;
        drag.current = null;
        paintRef.current();
      },
      fit: () => { autoPages.current = 0; requestFit.current(); },
      resetPriceScale,
      beforeTrade: () => {
        const p = latest.current;
        if (beforeEntryBoundary(p.trade, p.panel.interval, historyResult.current.session) === null) return;
        p.onPanel?.({ beforeEntry: !p.panel.beforeEntry });
      },
      toggleLabels: () => latest.current.onToggleLabels(),
      toggleComparison: () => {
        const p = latest.current;
        p.onPanel?.(toggleBenchmark(p.panel));
      },
      toggleSession: () => {
        const p = latest.current;
        p.onPanel?.({ session: p.trade.chartSession === "regular" ? "extended" : "regular" });
      },
      view() {
        const range = api.timeScale().getVisibleRange();
        return range &&
          typeof range.from === "number" &&
          typeof range.to === "number"
          ? { from: range.from, to: range.to }
          : null;
      },
      reveal(target) {
        if (!Number.isFinite(target.time)) return;
        const range = api.timeScale().getVisibleRange();
        const visible =
          range &&
          typeof range.from === "number" &&
          typeof range.to === "number"
            ? { from: range.from, to: range.to }
            : null;
        if (dateTargetIsVisible(target, visible, latest.current.panel.interval))
          return;
        const time = targetAnchor(target);
        const logical = api.timeScale().getVisibleLogicalRange();
        const width = logical ? logical.to - logical.from : 40;
        const duration =
          range &&
          typeof range.to === "number" &&
          typeof range.from === "number"
            ? range.to - range.from
            : seconds[latest.current.panel.interval] * 40;
        const desired = {
          from: time - duration / 2,
          to: time + duration / 2,
        };
        focusedWindow.current = null;
        focusedTarget.current = { target, width };
        const coverage = history.current?.state.range;
        if (
          !coverage ||
          !dataReady.current ||
          desired.from < coverage.from ||
          Math.min(desired.to, Date.now() / 1000) > coverage.to
        ) {
          navigate(time, false, desired, { target, width });
          return;
        }
        revealRef.current(target, width);
      },
      captureFrame: () => ({ width: dimensions.current.width, height: dimensions.current.height + (benchmarkLayer.current?.snapshot()?.symbol ? 48 : 30) }),
      async capture(
        light = latest.current.preferences.theme === "light",
        scale = 2,
      ) {
        if (latest.current.preferences.rvol?.enabled) await rvolActivation.current;
        if (chart.current !== api) throw new Error("Chart changed before exporting. Retry the capture.");
        if (!dataReady.current || !bars.current.length)
          throw new Error("Wait for chart candles before exporting.");
        const frozen = options(true, light),
          snapshotBars = [...bars.current],
          prefs = latest.current.preferences;
        const frozenBenchmark = benchmarkLayer.current?.snapshot();
        const rv = rvolState.current, rvTime = inspectedRvolTime.current ?? (api.timeScale().getVisibleRange()?.to as number | undefined) ?? Infinity;
        const frozenRvol = rvolSeries.current ? { points: structuredClone(rv.points), mode: rv.mode, lookback: rv.settings.lookback, point: rv.points.findLast(p => p.time <= rvTime), loading: rv.loading, error: rv.error, priceRange: rvolSeries.current.priceScale().getVisibleRange() } : null;
        frozen.drawings = structuredClone(frozen.drawings);
        const liveOptions = api.options(), liveCandleOptions = candles.options();
        const frozenLogicalRange = api.timeScale().getVisibleLogicalRange();
        const paneHeights = api.panes().map(pane => pane.getHeight());
        const header = frozenBenchmark?.symbol ? 48 : 30;
        const { width, height } = dimensions.current;
        const ratio = chartBitmapRatio(host.current, window.devicePixelRatio || 1);
        assertCaptureSize(width * scale, (height + header) * scale);
        const render = captureRenderFrame({ width, height }, scale, ratio);
        const frozenBeforeEntry = beforeEntryActive.current;
        const frozenTimezone = timezoneRef.current;
        const frozenTrade = frozenBeforeEntry ? { ...latest.current.trade, executions: [] } : latest.current.trade, frozenInterval = latest.current.panel.interval, frozenHistory = historyResult.current;
        const priceRange = candles.priceScale().getVisibleRange();
        const container = document.createElement("div");
        container.style.cssText = `position:fixed;left:-100000px;top:0;width:${render.width}px;height:${render.height}px;`;
        document.body.appendChild(container);
        const clone = createChart(container, {
          ...liveOptions,
          autoSize: false,
          width: render.width,
          height: render.height,
          layout: {
            background: {
              type: ColorType.Solid,
              color: light ? "#ffffff" : "#10151f",
            },
            textColor: light ? "#68758a" : "#7e899e",
            fontFamily: liveOptions.layout.fontFamily,
            fontSize: liveOptions.layout.fontSize * render.x,
            attributionLogo: false,
          },
          grid: {
            vertLines: { color: light ? "#edf0f5" : "#1b2230", visible: prefs.gridlines.vertical },
            horzLines: { color: light ? "#edf0f5" : "#1b2230", visible: prefs.gridlines.horizontal },
          },
          rightPriceScale: {
            ...candles.priceScale().options(),
            borderVisible: false,
            minimumWidth: api.priceScale("right").width() * render.x,
            scaleMargins: { top: 0.16, bottom: 0.22 },
          },
          timeScale: {
            ...api.timeScale().options(),
            borderVisible: false,
            timeVisible: true,
            // Font scaling alone does not scale the axis's fixed padding.
            minimumHeight: Math.ceil(api.timeScale().height() * render.y),
            barSpacing: api.timeScale().options().barSpacing * render.x,
            minBarSpacing: api.timeScale().options().minBarSpacing * render.x,
          },
        });
        let detachExportBackground = () => {};
        try {
          const cs = clone.addSeries(CandlestickSeries, {
            ...liveCandleOptions,
            // Autoscaling callbacks belong to the live chart; the capture uses
            // its frozen visible price range instead.
            autoscaleInfoProvider: undefined,
            upColor: "#38bfa6",
            downColor: "#e47886",
            wickUpColor: "#38bfa6",
            wickDownColor: "#e47886",
            borderVisible: false,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          cs.setData(snapshotBars.map((b) => ({ ...b, time: asTime(b.time) })));
          let comparison: ISeriesApi<"Candlestick"> | null = null;
          if (frozenBenchmark?.symbol) {
            comparison = clone.addSeries(CandlestickSeries, benchmarkStyle(light, prefs.benchmarkColor, prefs.benchmarkTransparency, frozenBenchmark.mode), frozenBenchmark.mode === "pane" ? 1 : 0);
            comparison.priceScale().applyOptions(frozenBenchmark.mode === "pane" ? benchmarkPaneScale : benchmarkScale);
            comparison.setData(frozenBenchmark.candles.map(b => ({ ...b, time: asTime(b.time) })));
            if (frozenBenchmark.mode === "pane") {
              sizeBenchmarkPanes(clone, paneHeights[1] / (paneHeights[0] + paneHeights[1]));
              if (frozenBenchmark.priceRange) { comparison.priceScale().setAutoScale(false); comparison.priceScale().setVisibleRange(frozenBenchmark.priceRange); }
            }
          }
          const exportRvol = frozenRvol ? addRvolSeries(clone, frozenRvol.points, light) : null;
          if (exportRvol && frozenRvol?.priceRange) { exportRvol.priceScale().setAutoScale(false); exportRvol.priceScale().setVisibleRange(frozenRvol.priceRange); }
          const exportBackground = new SessionBackground();
          exportBackground.setData(snapshotBars, frozenInterval, frozenHistory.session, light);
          cs.attachPrimitive(exportBackground);
          detachExportBackground = () => cs.detachPrimitive(exportBackground);
          if (prefs.volume) {
            const vs = clone.addSeries(HistogramSeries, {
              priceFormat: { type: "volume" },
              priceScaleId: "volume",
              lastValueVisible: false,
              priceLineVisible: false,
            });
            vs.priceScale().applyOptions({
              scaleMargins: { top: 0.84, bottom: 0 },
            });
            vs.setData(
              snapshotBars.map((b) => ({
                time: asTime(b.time),
                value: b.volume,
                color: volumeColor(prefs.volumeStyle, b.close >= b.open ? "up" : "down", light),
              })),
            );
            if (prefs.volumeAverage.enabled) {
              const average = clone.addSeries(LineSeries, {
                priceScaleId: "volume", priceFormat: { type: "volume" },
                color: volumeColor(prefs.volumeStyle, "average", light), lineWidth: Math.min(4, Math.max(1, Math.round(render.x))) as 1 | 2 | 3 | 4,
                lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
              });
              average.setData(volumeMovingAverage(snapshotBars, prefs.volumeAverage.period).map(b => ({ ...b, time: asTime(b.time) })));
            }
          }
          prefs.averages.forEach((period, i) => {
            const sma = clone.addSeries(LineSeries, {
              color: ["#c4a36c", "#8a8ac8", "#609fce", "#ba7997"][i % 4],
              lineWidth: Math.min(4, Math.max(1, Math.round(render.x))) as 1 | 2 | 3 | 4,
              lastValueVisible: false,
              priceLineVisible: false,
              crosshairMarkerVisible: false,
            });
            sma.setData(
              movingAverage(snapshotBars, period).map((b) => ({
                ...b,
                time: asTime(b.time),
              })),
            );
          });
          const range = frozenLogicalRange;
          if (range) clone.timeScale().setVisibleLogicalRange(range);
          if (priceRange) { cs.priceScale().setAutoScale(false); cs.priceScale().setVisibleRange(priceRange); }
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
          if (clone.panes().length > 1) {
            clone.panes().forEach((pane, index) => pane.setStretchFactor(paneHeights[index]));
            await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          }
          const native = clone.takeScreenshot(true, false),
            output = document.createElement("canvas");
          const headerPixels = Math.ceil(header * scale);
          assertCaptureSize(native.width, native.height + headerPixels);
          output.width = native.width;
          output.height = native.height + headerPixels;
          const ctx = output.getContext("2d")!;
          ctx.fillStyle = light ? "#ffffff" : "#10151f";
          ctx.fillRect(0, 0, output.width, output.height);
          ctx.drawImage(native, 0, headerPixels);
          ctx.save();
          ctx.translate(0, headerPixels);
          ctx.scale(native.width / width, native.height / height);
          const exportOptions: PaintOptions = { ...frozen, width, height, plotWidth: clone.timeScale().width() / render.x, plotHeight: clone.paneSize(0).height / render.y, x: time => { const x = clone.timeScale().logicalToCoordinate(logicalTimeIndex(time, snapshotBars, frozenInterval) as never); return x === null ? null : x / render.x; }, y: price => { const y = cs.priceToCoordinate(price); return y === null ? null : y / render.y; } };
          paintChart(ctx, { ...exportOptions, drawings: frozen.drawings.filter(d => !d.target) });
          const indexPane = frozenBenchmark?.mode === "pane" && comparison ? drawingPane(clone, comparison.getPane(), container) : null;
          if (indexPane && comparison && frozenBenchmark) {
            const indexSeries = comparison;
            ctx.save(); ctx.translate(0, indexPane.top / render.y);
            paintChart(ctx, { ...exportOptions, height: indexPane.height / render.y, plotHeight: indexPane.height / render.y, plotWidth: indexPane.width / render.x, drawings: frozen.drawings.filter(d => d.target?.symbol === frozenBenchmark.symbol), y: price => { const y = indexSeries.priceToCoordinate(price); return y === null ? null : y / render.y; }, candles: frozenBenchmark.candles, trade: { ...frozen.trade, executions: [] }, labels: "hidden", selectedExecution: null }, []);
            ctx.restore();
          }
          if (exportRvol && frozenRvol) { const pane = drawingPane(clone, exportRvol.getPane(), container); if (pane) paintRvolLegend(ctx, pane.top / render.y, pane.width / render.x, frozenRvol.mode, frozenRvol.lookback, frozenRvol.point, light, frozenRvol.loading, frozenRvol.error); }
          ctx.restore();
          ctx.scale(scale, scale);
          ctx.fillStyle = light ? "#243149" : "#dde5f3";
          ctx.font = "600 13px system-ui";
          ctx.fillText(
            `${frozenTrade.symbol} / ${frozenInterval}${frozenBeforeEntry ? " · BEFORE ENTRY" : ""}${frozenBenchmark?.symbol ? ` · ${frozenBenchmark.symbol} comparison` : ""} · ${frozenTrade.direction} · ${frozenTimezone.label}${frozenHistory.splitAdjustment ? " \u00b7 SPLIT ADJUSTED" : ""}${frozen.replay !== null ? ` · REPLAY ${chartTimestamp(frozen.replay, frozenTimezone)}` : ""}`,
            16,
            21,
          );
          ctx.fillStyle = light ? "#526077" : "#8996ad";
          ctx.font = "10px system-ui";
          if (frozenBenchmark?.symbol) { ctx.fillStyle = benchmarkColor(light, prefs.benchmarkColor); ctx.fillText(frozenBenchmark.legend, 16, 38, width - 32); ctx.fillStyle = light ? "#526077" : "#8996ad"; }
          return output;
        } finally {
          detachExportBackground();
          clone.remove();
          container.remove();
        }
      },
    };
    ownHandle.current = handle;
    p.register(p.panel.id, handle);
    const paneObserver = new ResizeObserver(paint);
    const primaryPane = api.panes()[0]?.getHTMLElement();
    if (primaryPane) paneObserver.observe(primaryPane);
    return () => {
      ownHandle.current = null;
      p.register(p.panel.id, null);
      resize.disconnect();
      paneObserver.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(historyTimer);
      window.removeEventListener("workstation-crosshair", sync);
      api.unsubscribeCrosshairMove(crosshairMoved);
      candles.detachPrimitive(background);
      sessionBackground.current = null;
      ohlcLegend.current?.reset();
      ohlcLegend.current = null;
      benchmarkLayer.current?.dispose();
      benchmarkLayer.current = null;
      api.remove();
      chart.current = null;
      series.current = null;
      rawVolumeSeries.current = null;
    };
  }, []);

  // Formatting has no dependency on history, series or indicator lifecycles.
  useEffect(() => {
    if (chart.current) applyChartTimezone(chart.current, timezone, input.panel.interval, result.session);
  }, [timezone, input.panel.interval, result.session]);

  useEffect(() => {
    const api = chart.current,
      cs = series.current;
    if (!api || !cs || loading || failure) return;
    const previousRange = api.timeScale().getVisibleRange(),
      previousLogical =
        viewBeforeUpdate.current ?? api.timeScale().getVisibleLogicalRange(),
      changedInterval = currentInterval.current !== props.panel.interval;
    viewBeforeUpdate.current = null;
    const changedTrade = currentTrade.current !== props.trade.id;
    if (!wasReplaying.current && props.replay !== null && previousLogical)
      beforeReplay.current = {
        range: previousLogical,
        candles: renderedData.current,
        interval: props.panel.interval,
        trade: props.trade.id,
      };
    const replayRestore =
      wasReplaying.current &&
      props.replay === null &&
      beforeReplay.current?.interval === props.panel.interval &&
      beforeReplay.current.trade === props.trade.id
        ? beforeReplay.current
        : null;
    wasReplaying.current = props.replay !== null;
    if (props.replay === null) beforeReplay.current = null;
    const entryContext = `${props.trade.id}:${props.trade.timeInterpretationVersion}:${props.panel.interval}:${JSON.stringify(result.session)}`;
    if (!wasBeforeEntry.current && beforeEntry && previousLogical) beforeEntryView.current = { range: previousLogical, candles: renderedData.current, interval: props.panel.interval, context: entryContext };
    const entryRestore = wasBeforeEntry.current && !beforeEntry && beforeEntryView.current?.context === entryContext ? beforeEntryView.current : null;
    const entryStart = beforeEntry && (!wasBeforeEntry.current || changedInterval || changedTrade);
    wasBeforeEntry.current = beforeEntry;
    if (!beforeEntry) beforeEntryView.current = null;
    changingData.current = true;
    // Remove old comparison timestamps before primary history contracts for replay.
    benchmarkLayer.current?.update({ primary: [], benchmark: [], symbol: "", light: props.preferences.theme === "light" });
    cs.setData(data.map((b) => ({ ...b, time: asTime(b.time) })));
    sessionBackground.current?.setData(data, props.panel.interval, result.session, props.preferences.theme === "light");
    // Keep a populated companion series during history updates. Removing every
    // companion triggers LWC's single-series timeline reset before subset RVOL data.
    const volume = rawVolumeSeries.current ??= api.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
      visible: props.preferences.volume,
    });
    volume.applyOptions({ visible: props.preferences.volume });
    volume
      .priceScale()
      .applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    volume.setData(
      data.map((b) => ({
        time: asTime(b.time),
        value: b.volume,
        color: volumeColor(props.preferences.volumeStyle, b.close >= b.open ? "up" : "down", props.preferences.theme === "light"),
      })),
    );
    const averages = props.preferences.averages.map((period, i) => {
      const sma = api.addSeries(LineSeries, {
        color: ["#c4a36c", "#8a8ac8", "#609fce", "#ba7997"][i % 4],
        lineWidth: 1,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      sma.setData(
        movingAverage(data, period).map((b) => ({
          ...b,
          time: asTime(b.time),
        })),
      );
      return sma;
    });
    if (destination.current) {
      const target = destination.current;
      destination.current = null;
      if (target.fit) fitRef.current();
      else if (target.reveal)
        revealRef.current(target.reveal.target, target.reveal.width);
      else if (data.length)
        api.timeScale().setVisibleRange({
          from: asTime(
            target.range?.from ??
              target.time - seconds[props.panel.interval] * 24,
          ),
          to: asTime(
            target.range?.to ??
              target.time + seconds[props.panel.interval] * 24,
          ),
        });
    } else if (replayRestore)
      api
        .timeScale()
        .setVisibleLogicalRange(
          preserveHistoryViewport(
            replayRestore.candles,
            data,
            replayRestore.range,
          ),
        );
    else if (focusedTarget.current && data.length && props.replay === null)
      revealRef.current(
        focusedTarget.current.target,
        focusedTarget.current.width,
      );
    else if (focusedWindow.current && data.length && props.replay === null)
      api.timeScale().setVisibleRange({
        from: asTime(focusedWindow.current.from),
        to: asTime(focusedWindow.current.to),
      });
    else if (!lastData.current.length || changedTrade) fitRef.current();
    else if (
      changedInterval &&
      previousRange &&
      typeof previousRange.from === "number" &&
      typeof previousRange.to === "number"
    ) {
      const center = (previousRange.from + previousRange.to) / 2;
      const radius = Math.max(
        (previousRange.to - previousRange.from) / 2,
        seconds[props.panel.interval] * 12,
      );
      api.timeScale().setVisibleRange({
        from: asTime(center - radius),
        to: asTime(center + radius),
      });
    } else if (previousLogical)
      api
        .timeScale()
        .setVisibleLogicalRange(
          preserveHistoryViewport(renderedData.current, data, previousLogical),
        );
    if (entryStart && data.length) {
      const width = Math.max(20, previousLogical ? previousLogical.to - previousLogical.from : 120);
      api.timeScale().setVisibleLogicalRange({ from: data.length - 1 - width, to: data.length + 2 });
    } else if (entryRestore) api.timeScale().setVisibleLogicalRange(preserveHistoryViewport(entryRestore.candles, data, entryRestore.range));
    currentInterval.current = props.panel.interval;
    currentSession.current = props.trade.chartSession;
    currentTrade.current = props.trade.id;
    lastData.current = result.candles;
    renderedData.current = data;
    changingData.current = false;
    paintRef.current();
    return () => {
      changingData.current = true;
      if (chart.current === api) {
        viewBeforeUpdate.current = api.timeScale().getVisibleLogicalRange();
        averages.forEach((s) => api.removeSeries(s));
      }
    };
    // Candles are deliberately updated without recreating the chart or losing its visible range.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    result.candles,
    props.panel.interval,
    props.preferences.volume,
    props.preferences.volumeStyle,
    props.preferences.averages,
    beforeEntry,
    props.replay,
    loading,
    failure,
  ]);
  useEffect(() => {
    const api = chart.current;
    if (!api || loading || failure || !props.preferences.volume || !props.preferences.volumeAverage.enabled) return;
    const average = api.addSeries(LineSeries, {
      priceScaleId: "volume", priceFormat: { type: "volume" },
      color: volumeColor(props.preferences.volumeStyle, "average", props.preferences.theme === "light"), lineWidth: 1,
      lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
    });
    average.setData(volumeMovingAverage(data, props.preferences.volumeAverage.period).map(b => ({ ...b, time: asTime(b.time) })));
    return () => { if (chart.current === api) api.removeSeries(average); };
  }, [data, props.preferences.volume, props.preferences.volumeAverage.enabled, props.preferences.volumeAverage.period, props.preferences.volumeStyle, props.preferences.theme, loading, failure]);
  useEffect(() => {
    if (loading || failure || changingData.current) return;
    // Reconcile after setData; hover itself never enters React or the data effects.
    ohlcLegend.current?.reconcile(renderedData.current, visibleWindow?.to);
  }, [result.candles, props.panel.interval, props.replay, beforeEntry, visibleWindow, loading, failure]);
  const benchmark = useBenchmark(props.adapter, trade, props.panel, visibleWindow ?? props.initialRange ?? null);
  const benchmarkCallback = useRef(input.onBenchmarkAdjustment); benchmarkCallback.current = input.onBenchmarkAdjustment;
  useEffect(() => {
    const symbol = props.panel.benchmark;
    const context = symbol === "SPY" || symbol === "QQQ" ? { symbol, ready: benchmark.ready, adjustment: benchmark.splitAdjustment } : null;
    benchmarkContext.current = context;
    benchmarkCallback.current?.(context);
    paintRef.current();
  }, [props.panel.benchmark, benchmark.ready, benchmark.splitAdjustment, props.trade.id, props.trade.timeInterpretationVersion]);
  useEffect(() => {
    if (!chart.current || loading || changingData.current) return;
    benchmarkLayer.current?.update({ primary: renderedData.current, benchmark: benchmark.candles, symbol: props.panel.benchmark === "off" ? "" : props.panel.benchmark ?? "", light: props.preferences.theme === "light", color: props.preferences.benchmarkColor, transparency: props.preferences.benchmarkTransparency, mode: props.panel.benchmarkMode, paneRatio: props.panel.benchmarkPaneRatio });
    if (series.current) sizeWorkspacePanes(chart.current, series.current, benchmarkLayer.current?.paneSeries(), rvolSeries.current ?? undefined, props.panel.benchmarkPaneRatio, props.panel.rvolPaneRatio);
    paintRef.current();
  }, [benchmark.candles, props.preferences.benchmarkColor, props.preferences.benchmarkTransparency, result.candles, props.panel.benchmark, props.panel.benchmarkMode, props.panel.benchmarkPaneRatio, props.panel.rvolPaneRatio, props.panel.interval, props.preferences.theme, props.preferences.volume, props.preferences.averages, props.replay, beforeEntry, loading, failure]);
  useEffect(() => {
    const api = chart.current, price = series.current;
    if (!api || !price || !rvolSettings.enabled || loading || failure) return;
    const controller = new AbortController();
    let histogram: ISeriesApi<"Histogram"> | null = null, observer: ResizeObserver | null = null;
    const painted = new Promise<void>(resolve => {
      if (!renderedData.current.length || !host.current) { resolve(); return; }
      const owner = `${props.panel.id}:indicator-price-paint`;
      let complete = false;
      const visibility = new ResizeObserver(([entry]) => { if (entry && (entry.contentRect.width < 20 || entry.contentRect.height < 20)) finish(); });
      // A top primitive draws after the native candles. Its microtask acknowledges
      // the completed canvas paint, including partial-cache price updates.
      const gate = { attached: ({ requestUpdate }: { requestUpdate: () => void }) => requestUpdate(), paneViews: () => [{ zOrder: () => "top" as const, renderer: () => ({ draw: () => { if (dimensions.current.width >= 20 && dimensions.current.height >= 20) queueMicrotask(finish); } }) }] };
      function finish() {
        if (complete) return; complete = true;
        visibility.disconnect(); controller.signal.removeEventListener("abort", finish);
        if (chart.current === api) price!.detachPrimitive(gate);
        props.indicatorScheduler.foreground(owner, false); resolve();
      }
      props.indicatorScheduler.foreground(owner, true);
      controller.signal.addEventListener("abort", finish, { once: true });
      visibility.observe(host.current); price.attachPrimitive(gate);
    });
    rvolActivation.current = painted.then(() => props.indicatorScheduler.settled(controller.signal)).then(async () => {
      if (controller.signal.aborted || chart.current !== api) return;
      window.dispatchEvent(new CustomEvent("workstation-rvol-pane-started"));
      histogram = addRvolSeries(api, rvolState.current.points, latest.current.preferences.theme === "light");
      rvolSeries.current = histogram;
      sizeWorkspacePanes(api, price, benchmarkLayer.current?.paneSeries(), histogram, latest.current.panel.benchmarkPaneRatio, latest.current.panel.rvolPaneRatio);
      observer = new ResizeObserver(() => paintRef.current());
      const node = histogram.getPane().getHTMLElement(); if (node) observer.observe(node);
      paintRef.current();
      await props.indicatorScheduler.settled(controller.signal);
    }, () => { /* Obsolete pane activation is cancelled with its chart. */ }).catch(error => { if (!controller.signal.aborted) throw error; });
    return () => {
      controller.abort(); observer?.disconnect();
      if (histogram) {
        rvolSeries.current = null;
        if (chart.current === api) { api.removeSeries(histogram); sizeWorkspacePanes(api, price, benchmarkLayer.current?.paneSeries(), undefined, latest.current.panel.benchmarkPaneRatio); paintRef.current(); }
      }
    };
  }, [rvolSettings.enabled, loading, failure, props.indicatorScheduler, props.panel.id]);
  useEffect(() => {
    if (!rvolSeries.current || !chart.current || !series.current) return;
    setRvolData(rvolSeries.current, rvol.points, props.preferences.theme === "light");
    sizeWorkspacePanes(chart.current, series.current, benchmarkLayer.current?.paneSeries(), rvolSeries.current, props.panel.benchmarkPaneRatio, props.panel.rvolPaneRatio);
    paintRef.current();
  }, [rvol.points, rvol.loading, rvol.error, rvolSettings.enabled, rvolSettings.mode, rvolSettings.lookback, props.preferences.theme, props.panel.benchmarkPaneRatio, props.panel.rvolPaneRatio]);
  useEffect(() => {
    const light = props.preferences.theme === "light";
    sessionBackground.current?.setTheme(light);
    chart.current?.applyOptions({
      layout: {
        background: {
          type: ColorType.Solid,
          color: light ? "#ffffff" : "#10151f",
        },
        textColor: light ? "#68758a" : "#7e899e",
      },
      grid: {
        vertLines: { color: light ? "#edf0f5" : "#1b2230", visible: props.preferences.gridlines.vertical },
        horzLines: { color: light ? "#edf0f5" : "#1b2230", visible: props.preferences.gridlines.horizontal },
      },
    });
    paintRef.current();
  }, [props.preferences.theme, props.preferences.gridlines.horizontal, props.preferences.gridlines.vertical]);
  useEffect(() => {
    paintRef.current();
  }, [
    props.drawings,
    props.temporarilyHiddenIds,
    props.selected,
    props.selectedExecution,
    props.labelMode,
    props.preferences.executionColors,
    beforeEntry,
    props.replay,
  ]);
  const resetInteraction = useCallback(() => {
    pending.current = null;
    draft.current = null;
    drag.current = null;
    previewPin.current = null; touchPin.current = null;
    paintRef.current();
  }, []);
  useEffect(resetInteraction, [resetInteraction, props.trade.id, props.trade.timeInterpretationVersion, props.panel.interval, props.trade.chartSession, props.panel.benchmark, props.panel.benchmarkMode, benchmark.ready, benchmark.splitAdjustment, beforeEntry, props.replay, props.temporarilyHiddenIds, result.splitAdjustment, loading, failure, rvolSettings.enabled]);
  useEffect(() => {
    // A mouse shortcut can place the first point before the new tool prop arrives.
    if (!pending.current || draft.current?.tool !== props.tool) resetInteraction();
  }, [props.tool, resetInteraction]);

  const pointer = (event: React.PointerEvent) => {
    const rect = host.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const surfaceFor = (target?: Drawing["target"]) => {
    if (!chart.current || !host.current || !series.current) return null;
    if (!target) { const pane = drawingPane(chart.current, 0, host.current); return pane ? { ...pane, series: series.current, candles: bars.current } : null; }
    const benchmark = benchmarkLayer.current?.drawingSurface(), context = benchmarkContext.current;
    const pane = benchmark ? drawingPane(chart.current, benchmark.series.getPane(), host.current) : null;
    return pane && benchmark && props.panel.benchmarkMode === "pane" && props.panel.benchmark === target.symbol && benchmark.symbol === target.symbol && context?.symbol === target.symbol && context.ready ? { ...pane, ...benchmark } : null;
  };
  const pointAt = (pos: { x: number; y: number }, free = false, target?: Drawing["target"]): Point | null => {
    const surface = surfaceFor(target); if (!surface) return null;
    const local = target ? panePoint(pos, surface) : { x: pos.x, y: pos.y - surface.top };
    let logical = chart.current?.timeScale().coordinateToLogical(local.x);
    const price = surface.series.coordinateToPrice(local.y);
    if (
      logical === null ||
      logical === undefined ||
      price === null ||
      price === undefined ||
      !bars.current.length
    )
      return null;
    if (target && (beforeEntry || props.replay !== null)) logical = Math.min(logical, logicalTimeIndex(surface.candles.at(-1)!.time, bars.current, props.panel.interval)) as typeof logical;
    if (free) {
      const list = bars.current, index = Math.floor(logical);
      const time = logical < 0 ? list[0].time + logical * seconds[props.panel.interval]
        : logical >= list.length - 1 ? list.at(-1)!.time + (logical - list.length + 1) * seconds[props.panel.interval]
        : list[index].time + (logical - index) * (list[index + 1].time - list[index].time);
      return { time: Math.max(0, time), price };
    }
    const index = Math.max(
        0,
        Math.min(bars.current.length - 1, Math.round(logical)),
      ),
      primaryBar = bars.current[index], bar = target ? surface.candles.find(c => c.time === primaryBar.time) : primaryBar;
    if (!bar) return null;
    return {
      time: bar.time,
      price: props.preferences.magnet
        ? [bar.open, bar.high, bar.low, bar.close].sort(
            (a, b) => Math.abs(a - price) - Math.abs(b - price),
          )[0]
        : Math.round(price * 10000) / 10000,
    };
  };
  const makeDrawing = (tool: Drawing["tool"], points: Point[], target?: Drawing["target"]): Drawing => ({
    id: crypto.randomUUID(),
    tool,
    points,
    ...(target ? { target } : {}),
    text: "",
    ...drawingStyleFor(tool, props.preferences.drawingStyles),
    locked: false,
    hidden: false,
    panel: props.panel.id,
    createdAt: props.replay ?? Date.now() / 1000,
  });
  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    // Windows can deliver contextmenu after auxclick. Retain the match for both events.
    shortcutButton.current = null;
    const command = props.shortcuts && !props.captureLocked && event.pointerType === "mouse" && !event.defaultPrevented &&
      !(event.target as Element).closest("button,input,select,textarea,a,[contenteditable],[role=dialog]")
      ? matchMouseCommand(event, props.shortcuts) : undefined;
    if (event.button !== 0 && !command) return;
    paneGesture.current = 0;
    focusedWindow.current = null;
    focusedTarget.current = null;
    clickGesture.current = null;
    props.onActive();
    if (!dataReady.current || loading || failure) return;
    const pos = pointer(event);
    const symbol = props.panel.benchmark;
    const benchmarkTarget = symbol === "SPY" || symbol === "QQQ" ? { kind: "benchmark" as const, symbol } : undefined;
    const primary = surfaceFor(), index = benchmarkTarget && surfaceFor(benchmarkTarget);
    const target = primary && insideDrawingPane(pos, primary) ? undefined : index && insideDrawingPane(pos, index) ? benchmarkTarget : null;
    // Native separator hit areas overlap the neighboring pane canvas.
    const separator = chart.current && host.current && pos.x >= 0 && pos.x < dimensions.current.width ? chart.current.panes().slice(1).find(p => { const bounds = drawingPane(chart.current!, p, host.current!); return bounds && pos.y >= bounds.top - 7 && pos.y < bounds.top + 3; }) : undefined;
    if (separator) {
      if (event.button === 0) { paneGesture.current = separator.paneIndex(); pending.current = null; draft.current = null; drag.current = null; }
      return;
    }
    if (target === null) return;
    const tool = command ? command.tool : props.tool;
    if (tool && tool !== "cursor" && (props.trade.stale || target && !supportsBenchmarkDrawing(tool))) return;
    if (command) {
      shortcutButton.current = event.button;
      event.preventDefault();
      event.stopPropagation();
      // Repeating the same shortcut should finish the pending drawing, not restart it.
      if (!tool || !pending.current || tool !== draft.current?.tool) props.onCommand(command.id);
      if (tool === "cursor") return;
    }
    if (!tool) return;
    const displayed = new Map(props.currentDrawings().map(drawing => [drawing.id, drawing]));
    const hit = hitAt(hits.current.filter(h => { const drawing = displayed.get(h.id); return h.kind === "execution" ? !target : !!drawing && matchesDrawingTarget(drawing, target); }), pos);
    if (event.pointerType === "touch") {
      const pin = props.drawings.find(d => d.id === hit?.id && d.tool === "pin");
      touchPin.current = pin && touchPin.current !== pin.id ? pin.id : null;
      previewPin.current = touchPin.current; paintRef.current();
    }
    if (tool === "cursor") {
      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        if (hit.kind === "execution")
          clickGesture.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            moved: false,
            execution: hit.id,
          };
        else {
          props.onSelect(hit.id);
          const wholeDrawing = props.currentDrawings().find(d => d.id === hit.id);
          if (hit.resizeNote && wholeDrawing && !wholeDrawing.locked && !props.trade.stale) {
            drag.current = { drawing: wholeDrawing, resizeNote: { ...hit.resizeNote, startX: pos.x } };
            event.currentTarget.setPointerCapture(event.pointerId);
            return;
          }
          if (hit.point === undefined && wholeDrawing && (["measure", "ray", "pin"].includes(wholeDrawing.tool) || !!wholeDrawing.target && wholeDrawing.tool === "horizontal") && !wholeDrawing.locked && !props.trade.stale) {
            const logical = chart.current?.timeScale().coordinateToLogical(pos.x), price = pointAt(pos, true, wholeDrawing.target)?.price;
            if (logical != null && price != null) {
              drag.current = { drawing: wholeDrawing, whole: { start: pos, candles: [...bars.current] } };
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          }
          if (hit.point !== undefined) {
            let drawing = props.currentDrawings().find((d) => d.id === hit.id);
            if (drawing && !drawing.locked && !props.trade.stale) {
              const note = drawing.tool === "text" || drawing.tool === "price-note";
              // Materialize a legacy note's implicit box anchor only when it is moved.
              const box = note ? hits.current.find(h => h.id === hit.id && h.point === 1 && h.anchor)?.anchor : undefined;
              if (box && !drawing.points[1]) {
                const end = pointAt(box, true, drawing.target);
                if (end) drawing = { ...drawing, points: [drawing.points[0], end] };
              }
              const anchor = hit.anchor ?? (note ? { x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 } : undefined);
              drag.current = { drawing, point: hit.point, offset: anchor ? { x: pos.x - anchor.x, y: pos.y - anchor.y } : undefined };
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          }
        }
      } else {
        props.onSelect(null);
        const time = chart.current?.timeScale().coordinateToTime(pos.x);
        if (!target && typeof time === "number" && event.isPrimary)
          clickGesture.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            moved: false,
            target: { time, end: time + seconds[props.panel.interval] },
          };
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const point = pointAt(pos, false, target);
    if (!point) return;
    const twoPoint = [
      "trend",
      "arrow",
      "zone",
      "measure",
      "long",
      "short",
    ].includes(tool);
    if (twoPoint && !pending.current) {
      pending.current = point;
      draft.current = makeDrawing(tool, [point, point], target);
      paintRef.current();
      return;
    }
    const drawing = makeDrawing(
      tool, pending.current ? [pending.current, point] : [point], target,
    );
    if (drawing.tool === "long" || drawing.tool === "short") {
      const direction = drawing.tool === "long" ? 1 : -1;
      drawing.points.push({
        time: point.time,
        price:
          drawing.points[0].price -
          (direction * Math.abs(point.price - drawing.points[0].price)) / 2,
      });
    }
    props.onDrawing(drawing);
    props.onSelect(drawing.id);
    pending.current = null;
    draft.current = null;
    if (!props.preferences.keepTool) props.onToolDone();
    if (["text", "pin", "price-note"].includes(drawing.tool)) props.onEditDrawing?.(drawing.id);
    paintRef.current();
  };
  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    const click = clickGesture.current;
    if (
      click &&
      (event.pointerId !== click.pointerId ||
        Math.hypot(event.clientX - click.x, event.clientY - click.y) > 4)
    )
      click.moved = true;
    if (click?.moved && click.target && event.buttons === 1 && props.tool === "cursor") autoPages.current = 3;
    if (!dataReady.current) return;
    if (!event.buttons && event.pointerType !== "touch") {
      const hit = hitAt(hits.current, pointer(event));
      const pin = props.drawings.find(d => d.id === hit?.id && d.tool === "pin");
      const next = pin?.id ?? touchPin.current;
      if (next !== previewPin.current) { previewPin.current = next; paintRef.current(); }
    }
    const current = drag.current;
    if (current?.resizeNote) {
      event.preventDefault(); event.stopPropagation();
      const resize = current.resizeNote;
      draft.current = { ...current.drawing, noteWidth: Math.max(80, Math.min(800, Math.round(resize.width + (pointer(event).x - resize.startX) * resize.direction))) };
      paintRef.current(); return;
    }
    if (current?.whole) {
      event.preventDefault(); event.stopPropagation();
      const pos = pointer(event), state = current.whole;
      if (Math.hypot(pos.x - state.start.x, pos.y - state.start.y) < 4 && !draft.current) return;
      const surface = surfaceFor(current.drawing.target); if (!surface) return;
      const location = current.drawing.target ? panePoint(pos, surface) : pos, start = current.drawing.target ? panePoint(state.start, surface) : state.start;
      const logical = chart.current?.timeScale().coordinateToLogical(location.x), price = pointAt(pos, true, current.drawing.target)?.price;
      // Selection may resize the plot when the properties banner opens. Compute
      // both pointer coordinates against the current scale to avoid a jump.
      const startLogical = chart.current?.timeScale().coordinateToLogical(start.x), startPrice = pointAt(state.start, true, current.drawing.target)?.price;
      if (logical == null || price == null || startLogical == null || startPrice == null) return;
      let logicalDelta = logical - startLogical, priceDelta = price - startPrice;
      if (props.preferences.magnet) {
        const referenceIndex = logicalTimeIndex(current.drawing.points[0].time, state.candles, props.panel.interval);
        const snapped = Math.max(0, Math.min(state.candles.length - 1, Math.round(referenceIndex + logicalDelta)));
        logicalDelta = snapped - referenceIndex;
        const primaryBar = state.candles[snapped], bar = current.drawing.target ? surfaceFor(current.drawing.target)?.candles.find(c => c.time === primaryBar.time) : primaryBar;
        if (!bar) return;
        const desired = current.drawing.points[0].price + priceDelta;
        priceDelta = [bar.open, bar.high, bar.low, bar.close].sort((a, b) => Math.abs(a - desired) - Math.abs(b - desired))[0] - current.drawing.points[0].price;
      }
      const maximum = beforeEntry || props.replay !== null ? (current.drawing.target ? surfaceFor(current.drawing.target)?.candles : state.candles)?.at(-1)?.time : undefined;
      draft.current = { ...current.drawing, points: translateMeasurement(current.drawing.points, state.candles, props.panel.interval, logicalDelta, priceDelta, maximum) };
      paintRef.current();
      return;
    }
    const pos = pointer(event), offset = drag.current?.offset;
    const point = pointAt(offset ? { x: pos.x - offset.x, y: pos.y - offset.y } : pos, !!offset, current?.drawing.target ?? draft.current?.target);
    if (!point) return;
    if (drag.current) {
      draft.current = {
        ...drag.current.drawing,
        points: drag.current.drawing.points.map((p, i) =>
          i === drag.current!.point ? point : p,
        ),
      };
      paintRef.current();
    } else if (pending.current && draft.current) {
      draft.current = { ...draft.current, points: [pending.current, point] };
      paintRef.current();
    }
  };
  const up = () => {
    const panePatch: Partial<ChartPanel> = {}, pricePane = series.current?.getPane(), indexPane = benchmarkLayer.current?.paneSeries()?.getPane(), volumePane = rvolSeries.current?.getPane();
    if (paneGesture.current && pricePane && indexPane && paneGesture.current === indexPane.paneIndex()) {
      const main = pricePane.getHeight(), index = indexPane.getHeight();
      const ratio = Math.max(.15, Math.min(.5, Math.round(index / (main + index) * 1000) / 1000));
      if (Math.abs(ratio - (props.panel.benchmarkPaneRatio ?? .25)) > .005) panePatch.benchmarkPaneRatio = ratio;
    }
    if (paneGesture.current && pricePane && volumePane && paneGesture.current === volumePane.paneIndex()) { const total = pricePane.getHeight() + (indexPane?.getHeight() ?? 0) + volumePane.getHeight(), ratio = rvolPaneRatio(Math.round(volumePane.getHeight() / total * 1000) / 1000); if (Math.abs(ratio - rvolPaneRatio(props.panel.rvolPaneRatio)) > .005) panePatch.rvolPaneRatio = ratio; }
    if (paneGesture.current && chart.current && series.current) sizeWorkspacePanes(chart.current, series.current, benchmarkLayer.current?.paneSeries(), rvolSeries.current ?? undefined, panePatch.benchmarkPaneRatio ?? props.panel.benchmarkPaneRatio, panePatch.rvolPaneRatio ?? props.panel.rvolPaneRatio);
    if (Object.keys(panePatch).length && !props.captureLocked) props.onPanel?.(panePatch);
    paneGesture.current = 0;
    if (drag.current && draft.current && (draft.current.noteWidth !== drag.current.drawing.noteWidth || draft.current.points.some((p, i) => p.time !== drag.current!.drawing.points[i]?.time || p.price !== drag.current!.drawing.points[i]?.price))) props.onDrawing(draft.current);
    drag.current = null;
    // A two-point tool still needs its placement preview after the first click.
    if (!pending.current) draft.current = null;
    paintRef.current();
  };
  const clickDate = (event: React.PointerEvent<HTMLDivElement>) => {
    const click = clickGesture.current;
    clickGesture.current = null;
    if (
      !click ||
      click.moved ||
      click.pointerId !== event.pointerId ||
      Math.hypot(event.clientX - click.x, event.clientY - click.y) > 4
    )
      return;
    if (click.execution) { setInspectedId(click.execution); props.onExecution(click.execution); }
    else if (click.target) props.onDateClick(click.target);
  };
  const visibleExecutions = (beforeEntry ? [] : props.trade.executions).filter(
    (e) => props.replay === null || e.time <= props.replay,
  );
  const diagnostics = loading ? [] : visibleExecutions.map(e => diagnoseExecution(e, data, props.panel.interval, result.session));
  const currentVisibility = visibility.filter(r => visibleExecutions.some(e => e.id === r.diagnostic.execution.id));
  const missing = diagnostics.filter(d => d.status === "missing").length;
  const outside = diagnostics.filter(d => d.status === "price-outside").length;
  const inspected = diagnostics.find(d => d.execution.id === inspectedId);
  const coverageLabel = loading ? "Loading execution comparison" : executionDiagnosticSummary(diagnostics);
  const historyWarning =
    !!historyState?.error ||
    missing > 0 || outside > 0 || diagnostics.some(d => d.timezoneUnverified || d.periodUnverified) ||
    (!!result.warning && props.adapter.mode !== "demo");
  return (
    <section
      ref={container}
      tabIndex={0}
      data-chart-id={props.panel.id}
      style={props.fullscreen ? undefined : props.style}
      data-label-mode={props.labelMode}
      data-price-adjustment={result.provider?.adjustment ?? "unverified"}
      data-history-identity={result.identity}
      data-rvol-enabled={rvolSettings.enabled}
      data-rvol-mode={rvolMode(rvolSettings.mode, props.panel.interval)}
      data-rvol-points={rvol.points.filter(p => p.value !== null).length}
      data-rvol-last-time={rvol.points.at(-1)?.time}
      data-rvol-status={!rvolSettings.enabled ? "hidden" : rvol.loading ? "loading" : rvol.error ? "partial" : rvol.points.length ? "ready" : "pending"}
      data-session={props.trade.chartSession}
      onFocusCapture={props.onActive}
      onPointerDownCapture={(event) => {
        props.onActive();
        if (!(event.target as Element).closest("button,input,select,a,textarea,[contenteditable]")) container.current?.focus({ preventScroll: true });
      }}
      className={`ws-chart ${props.active ? "ws-chart-active" : ""} ${props.fullscreen ? "ws-chart-fullscreen" : ""}`}
      aria-label={`${props.trade.symbol} ${props.panel.interval} chart`}
      data-visible-from={visibleWindow?.from}
      data-visible-to={visibleWindow?.to}
      data-chart-timezone={timezone.zone}
      data-timezone-mode={timezone.mode}
      data-visible-bars={visibleBars}
      data-benchmark-mode={props.panel.benchmarkMode ?? "overlay"}
      data-history-interval={historyState?.interval}
      data-visible-executions={loading ? 0 : currentVisibility.filter(r => r.reason === "visible").length}
    >
      <div className="ws-chart-heading" onClick={props.onActive}>
        <div className="ws-chart-symbol">
          <strong>{props.trade.symbol}</strong>
          <span>·</span>
          <select
            aria-label={`Timeframe ${props.panel.id}`}
            value={props.panel.interval}
            onChange={(e) => props.onInterval(e.target.value as Interval)}
          >
            {intervals.map((i) => (
              <option key={i}>{i}</option>
            ))}
          </select>
          <select aria-label={`Comparison ${props.panel.id}`} title={props.comparisonTitle} value={props.panel.benchmark ?? "off"} onChange={e => props.onPanel?.(selectBenchmark(props.panel, e.target.value as NonNullable<ChartPanel["benchmark"]>))}>
            <option value="off">Off</option><option>SPY</option><option>QQQ</option>
          </select>
          {props.panel.benchmark && props.panel.benchmark !== "off" && <button type="button" aria-label={`Index display ${props.panel.id}`} aria-pressed={props.panel.benchmarkMode === "pane"} title={props.panel.benchmarkMode === "pane" ? "Move index onto price chart" : "Show index in a separate lower pane"} onClick={() => props.onPanel?.({ benchmarkMode: props.panel.benchmarkMode === "pane" ? "overlay" : "pane" })}>{props.panel.benchmarkMode === "pane" ? "Pane" : "Overlay"}</button>}
          <select className="ws-chart-session" aria-label={`Chart session ${props.panel.id}`} value={props.panel.session ?? "auto"} title={`${props.sessionTitle}${props.panel.interval === "1d" || props.panel.interval === "1wk" ? "; daily and weekly bars retain provider aggregation" : ""}`} onChange={e => props.onPanel?.({ session: e.target.value as ChartPanel["session"] })}>
            <option value="auto">Auto ({props.trade.chartSession})</option><option value="regular">Regular</option><option value="extended">Extended</option>
          </select>
          <button className={beforeEntry ? "active" : ""} aria-label={`Before entry ${props.panel.id}`} aria-pressed={beforeEntry} disabled={entryBoundary === null} title={entryBoundary === null ? "Resolve the execution time and candle session before using Before entry" : props.beforeTradeTitle} onClick={() => ownHandle.current?.beforeTrade()}>Before entry</button>
          <span className="ws-session">
            {props.panel.interval === "5m" ? "EXECUTION" : "CONTEXT"}
          </span>
        </div>
        <div className="ws-chart-actions">
          <button className="ws-fill-toggle" aria-label={`Execution visibility ${props.panel.id}`} aria-expanded={fillsOpen} title={loading ? "Loading execution visibility" : visibilitySummary(currentVisibility)} onClick={() => setFillsOpen(v => !v)}>
            {loading ? "?" : `${currentVisibility.filter(r => r.reason === "visible").length}/${visibleExecutions.length}`} fills
          </button>
          <button aria-label={`${props.labelMode === "labels" ? "Hide" : "Show"} execution labels ${props.panel.id}`} aria-pressed={props.labelMode === "labels"} title={props.labelsTitle} onClick={props.onToggleLabels}>{props.labelMode === "labels" ? <Eye size={14} /> : <EyeOff size={14} />}</button>
          <button
            className={`ws-history-toggle ${historyWarning ? "ws-history-warning" : ""}`}
            aria-label={`Chart history ${props.panel.id}`}
            aria-expanded={historyOpen}
            title={`${result.source || "History"} · ${coverageLabel}${historyState?.error ? ` · ${historyState.error}` : ""}`}
            onClick={() => setHistoryOpen((value) => !value)}
          >
            <Info size={13} />
            <span>
              {historyState?.loading
                ? "Loading"
                : missing || outside
                  ? "Check fills"
                  : result.source || "History"}
            </span>
          </button>
          <button
            title={props.fitTitle}
            aria-label={`Fit trade ${props.panel.id}`}
            onClick={() => ownHandle.current?.fit()}
          >
            <Crosshair size={13} />
          </button>
          <button
            title="Export chart"
            aria-label={`Export ${props.panel.id}`}
            onClick={props.onDownload}
          >
            <Download size={13} />
          </button>
          <button
            title={props.fullscreenTitle}
            aria-label={`Focus ${props.panel.id}`}
            aria-pressed={props.fullscreen}
            onClick={props.onFullscreen}
          >
            {props.fullscreen ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          {props.fullscreen && <button type="button" aria-label="Show relative volume" aria-pressed={rvolSettings.enabled} disabled={props.captureLocked} onClick={props.onToggleRvol}>RVOL</button>}
          {props.fullscreen && props.onTimezoneChange && <ChartTimezoneSelector value={timezone} onChange={props.onTimezoneChange} disabled={props.captureLocked} label="Fullscreen chart timezone" />}
          {props.fullscreen && <button type="button" data-fullscreen-journal-toggle aria-label={props.fullscreenJournal ? "Hide fullscreen journal" : "Show fullscreen journal"} aria-expanded={!!props.fullscreenJournal} onClick={props.onJournal}><BookOpen size={13} /><span>Journal</span></button>}
        </div>
      </div>
      <div className="ws-benchmark-legend" ref={benchmarkHost} style={{ color: benchmarkColor(props.preferences.theme === "light", props.preferences.benchmarkColor) }} />
      {props.panel.benchmark && props.panel.benchmark !== "off" && benchmark.error && <button className="ws-benchmark-error" onClick={benchmark.retry}>{benchmark.error}</button>}
      {beforeEntry && !loading && !data.length && <div className="ws-before-entry-empty" role="status">No completed candles before entry</div>}
      <div
        className={`ws-plot ${props.tool !== "cursor" ? "ws-drawing" : ""}`}
        inert={props.captureLocked}
        onWheelCapture={() => {
          focusedWindow.current = null;
          focusedTarget.current = null;
          clickGesture.current = null;
          autoPages.current = 3;
          props.onActive();
        }}
        onPointerDownCapture={down}
        onContextMenuCapture={event => {
          if (shortcutButton.current === event.button) event.preventDefault();
        }}
        onAuxClickCapture={event => {
          if (shortcutButton.current === event.button) event.preventDefault();
        }}
        onPointerMoveCapture={move}
        onPointerLeave={() => { if (!container.current?.querySelector("[data-pin-target]:focus-visible")) { previewPin.current = touchPin.current; paintRef.current(); } }}
        onDoubleClick={event => {
          if (shortcutButton.current === event.button) return;
          const rect = host.current!.getBoundingClientRect();
          const hit = hitAt(hits.current, { x: event.clientX - rect.left, y: event.clientY - rect.top });
          const drawing = props.drawings.find(d => d.id === hit?.id);
          if (drawing?.tool === "pin" && !drawing.locked && !props.trade.stale) props.onEditDrawing?.(drawing.id);
        }}
        onPointerUpCapture={clickDate}
        onPointerUp={up}
        onPointerCancel={() => {
          clickGesture.current = null;
          drag.current = null;
          draft.current = null;
          paintRef.current();
        }}
        onLostPointerCapture={() => {
          clickGesture.current = null; drag.current = null; draft.current = null; paintRef.current();
        }}
      >
      {visibleDrawings(beforeEntry ? beforeEntryDrawings(props.drawings, data, props.panel.interval, result.session) : props.drawings, props.panel.id, props.replay, props.temporarilyHiddenIds).filter(d => d.tool === "pin").map(d => <button
        key={d.id} type="button" className="ws-pin-target" data-pin-target={d.id} hidden
        aria-label={`Pin: ${d.text || "Empty note"}`}
        onFocus={() => { previewPin.current = d.id; paintRef.current(); }}
        onBlur={() => { previewPin.current = touchPin.current; paintRef.current(); }}
        onClick={event => { if (event.detail === 0) { props.onSelect(d.id); previewPin.current = d.id; paintRef.current(); } }}
        onKeyDown={event => {
          if (event.key === "F2" && !d.locked && !props.trade.stale) { event.preventDefault(); props.onEditDrawing?.(d.id); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); previewPin.current = null; touchPin.current = null; container.current?.focus(); paintRef.current(); }
        }} />)}
      <div className="ws-ohlc" ref={ohlcHost}>
        {/* The legend controller owns these text slots, classes and hidden flags. */}
        <span hidden>O <b data-ohlc="open" /></span>
        <span hidden>H <b data-ohlc="high" /></span>
        <span hidden>L <b data-ohlc="low" /></span>
        <span hidden>C <b data-ohlc="close" /></span>
        <b hidden data-ohlc-percent title="Change from the previous candle close" aria-label="Change from previous close" />
        <span data-ohlc-empty>No completed candles</span>
        {!loading && data.length > 0 && hasExtendedSession(props.panel.interval, result.session) && <span className="ws-session-legend"><i aria-hidden="true" />Extended hours</span>}
        <span className="ws-indicator-legend">
          {props.preferences.averages.map((n, i) => (
            <span
              key={n}
              style={{
                color: ["#c4a36c", "#8a8ac8", "#609fce", "#ba7997"][i % 4],
              }}
            >
              SMA {n}
            </span>
          ))}
        </span>
      </div>
        {rvolSettings.enabled && <div className="ws-rvol-legend" ref={rvolLegend} role="status"><strong data-rvol-title>{rvolTitle(rvolMode(rvolSettings.mode, props.panel.interval), rvolSettings.lookback)}</strong><span data-rvol-description title={rvolDescription(rvol.points.at(-1), rvol.loading, rvol.error)}>{rvolDescription(rvol.points.at(-1), rvol.loading, rvol.error)}</span>{rvol.error && <button type="button" disabled={props.captureLocked} onClick={rvol.retry}>Retry RVOL</button>}</div>}
        <div ref={host} className="ws-chart-canvas" />
        <canvas ref={overlay} className="ws-chart-overlay" />
        {!!historyState?.loading && !!result.candles.length && <div className="ws-history-progress" role="status">Loading additional history</div>}
        {result.cache?.persistencePaused && <div className="ws-history-progress" role="status">Storage limit reached—this history was not saved</div>}
        {loading && <div className="ws-chart-state">Loading candles…</div>}
        {failure && (
          <div className="ws-chart-state">
            <p>{failure}</p>
            <button onClick={() => setReload((n) => n + 1)}>
              Retry candles
            </button>
          </div>
        )}
        {!beforeEntry && !loading && !failure && !data.length && (
          <div className="ws-chart-state">
            {props.replay !== null
              ? "No completed candles at this replay time."
              : "No candles returned for this period. Try loading an adjacent history window."}
          </div>
        )}
      </div>
      {fillsOpen && <div className="ws-history-popover ws-fill-popover" role="dialog" aria-label={`Execution visibility details ${props.panel.id}`} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setFillsOpen(false); } }}>
        <div className="ws-history-popover-heading"><strong>Execution visibility</strong><button autoFocus aria-label="Close execution visibility" onClick={() => setFillsOpen(false)}><X size={14} /></button></div>
        <p>{loading ? "Loading candles?" : visibilitySummary(currentVisibility)}</p>
        <div className="ws-diagnostic-list">{visibility.filter(r => visibleExecutions.some(e => e.id === r.diagnostic.execution.id)).map(r => <div key={r.diagnostic.execution.id} className="ws-fill-row">
          <button onClick={() => { setInspectedId(r.diagnostic.execution.id); props.onExecution(r.diagnostic.execution.id); setFillsOpen(false); }}>{r.index + 1}. {r.diagnostic.execution.side} {r.diagnostic.execution.quantity} @ {r.diagnostic.execution.price.toFixed(2)}<span>{visibilityLabels[r.reason]}{r.diagnostic.timezoneUnverified ? " ? timing unverified" : ""}</span></button>
          <button aria-label={`Show execution ${r.index + 1}`} onClick={() => { const target: ChartDateTarget = { time: r.diagnostic.execution.time }; ownHandle.current?.reveal(target); props.onDateClick(target); if (r.reason === "outside-price-scale") series.current?.priceScale().applyOptions({ autoScale: true }); props.onExecution(r.diagnostic.execution.id); setInspectedId(r.diagnostic.execution.id); setFillsOpen(false); paintRef.current(); }}>Show execution</button>
        </div>)}</div>
        <p>Independent chart ranges are preserved. Fit trade shows the full holding period. Session exclusions and unresolved timestamps require their respective settings; navigation never moves a fill onto a different candle.</p>
      </div>}
      {inspected && <ExecutionDetails timezone={timezone} diagnostic={inspected} history={result} onClose={() => setInspectedId(null)} />}
      {historyOpen && (
        <div
          ref={historyPopover}
          className="ws-history-popover"
          role="dialog"
          aria-label={`History details ${props.panel.id}`}
        >
          <div className="ws-history-popover-heading">
            <strong>Chart history</strong>
            <button
              aria-label={`Close history ${props.panel.id}`}
              onClick={() => setHistoryOpen(false)}
            >
              <X size={13} />
            </button>
          </div>
          {props.adapter.refreshCandles && <button className="ws-tool-button" disabled={!!historyState?.loading} onClick={() => void history.current?.refresh(visibleWindow)}>Refresh this history window</button>}
          {result.cache?.enabled && <p>Cache: {result.cache.status} · {result.cache.missing.length} uncovered range{result.cache.missing.length === 1 ? "" : "s"}. Cached candles stay visible while history loads.</p>}
          {visibleWindow && (
            <p className="ws-visible-window">
              {Math.round(visibleBars)} visible bars ·{" "}
              {chartTimestamp(visibleWindow.from, timezone, false)} — {chartTimestamp(visibleWindow.to, timezone, false)}
            </p>
          )}
          <div
            className="ws-history-controls"
            aria-label={`History ${props.panel.id}`}
          >
            <button
              disabled={loading || !!historyState?.loading}
              onClick={() => void history.current?.extend("older", true)}
            >
              Load older
            </button>
            <span
              role="status"
              title={[
                result.source,
                result.warning,
                historyState?.messages.older,
                historyState?.messages.newer,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              {historyState?.loading && historyState.loading !== "initial"
                ? `Loading ${historyState.loading} candles…`
                : `${data.length.toLocaleString()} bars · ${result.source || "History"}${data.length ? ` · ${new Date(data[0].time * 1000).toISOString().slice(0, 10)} – ${new Date(data[data.length - 1].time * 1000).toISOString().slice(0, 10)}` : ""}`}
            </span>
            <button
              disabled={
                loading || !!historyState?.loading || props.replay !== null
              }
              title={
                props.replay !== null
                  ? "Newer history is hidden during replay"
                  : "Load the next history window"
              }
              onClick={() => void history.current?.extend("newer", true)}
            >
              Load newer
            </button>
          </div>
          {historyState?.error && !failure && (
            <div className="ws-history-notice" role="alert">
              {historyState.error}{" "}
              <button
                disabled={!!historyState.loading}
                onClick={() => void history.current?.retry()}
              >
                Retry history
              </button>
              <button disabled={!!historyState.loading} onClick={() => setReload(n => n + 1)}>Reload chart</button>
            </div>
          )}
          {(historyState?.messages.older || historyState?.messages.newer) && (
            <div className="ws-history-notice" role="status">
              {historyState.messages.older || historyState.messages.newer}
            </div>
          )}
          <div className="ws-chart-footer">
            <span className="ws-feed-dot" />{" "}
            <span title={result.warning}>
              {result.warning || result.source || "Loading history"}
            </span>
            <span className="ws-chart-coverage">{coverageLabel}</span>
          </div>
          <div className="ws-diagnostic-list">{diagnostics.map(d => <button key={d.execution.id} onClick={() => { setHistoryOpen(false); setInspectedId(d.execution.id); props.onExecution(d.execution.id); }}>{d.execution.side} {d.execution.quantity} @ {d.execution.price.toFixed(2)} <span>{d.status === "price-outside" ? "Price outside candle" : d.status === "missing" ? "Missing candle" : "Time bucket / price match"}</span></button>)}</div>
          <p className="ws-history-help">
            Pan near an edge to load more. Chart times use the selected display timezone; markers
            use their containing candle.
            {props.replay !== null
              ? " Future bars and executions are concealed during replay."
              : ""}
          </p>
        </div>
      )}
    </section>
  );
}
