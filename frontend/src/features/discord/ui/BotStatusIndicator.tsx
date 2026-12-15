import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { Loader2, Activity, X } from "lucide-react";

import { tr, trj, LOCALE } from "@/shared/i18n";
// ── Types ──────────────────────────────────────────────────
interface BotStatus {
  ok: boolean;
  discord_connected: boolean;
  uptime_display: string;
  region: string;
  memory_mb: number;
  active_commands: number;
  node_version: string;
  spawn_cron: {
    last_tick_seconds_ago: number | null;
    last_tick_duration_ms: number | null;
    tick_interval_ms: number | null;
    servers_checked: number | null;
    bosses_checked: number | null;
    tick_history_ms: number[];
  };
}

interface TickMetric {
  ts: number;
  duration_ms: number;
}

// ── Fly.io region → country ────────────────────────────────
const FLY_REGIONS: Record<string, string> = {
  ams: "🇳🇱 Netherlands", arn: "🇸🇪 Sweden", atl: "🇺🇸 Atlanta", bog: "🇨🇴 Colombia",
  bos: "🇺🇸 Boston", cdg: "🇫🇷 France", den: "🇺🇸 Denver", dfw: "🇺🇸 Dallas",
  ewr: "🇺🇸 New Jersey", fra: "🇩🇪 Germany", gru: "🇧🇷 Brazil", hkg: "🇭🇰 Hong Kong",
  iad: "🇺🇸 Virginia", jnb: "🇿🇦 South Africa", lax: "🇺🇸 Los Angeles",
  lhr: "🇬🇧 London", maa: "🇮🇳 Chennai", mad: "🇪🇸 Madrid", mia: "🇺🇸 Miami",
  nrt: "🇯🇵 Tokyo", ord: "🇺🇸 Chicago", otp: "🇷🇴 Romania", sea: "🇺🇸 Seattle",
  sin: "🇸🇬 Singapore", syd: "🇦🇺 Sydney", waw: "🇵🇱 Poland", yul: "🇨🇦 Montreal",
  yyz: "🇨🇦 Toronto",
};

// ── BOT_URL (via edge function proxy) ──────────────────────
function getBotUrl(): string {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  return `${supabaseUrl}/functions/v1/bot-proxy`;
}

// ── Interactive Trend Chart (SVG) ─────────────────────────
function TickChart({ metrics, timezone, isOnline }: { metrics: TickMetric[]; timezone: string; isOnline: boolean }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const timezoneRef = useRef(timezone);
  timezoneRef.current = timezone;
  const [tooltip, setTooltip] = useState<{ x: number; y: number; label: string; time: string } | null>(null);

  if (metrics.length === 0) {
    return (
      <div className="flex items-center justify-center h-32 text-[11px] text-(--g-52525b)">{tr("No tick data yet")}</div>
    );
  }

  // ── Compute layout ──────────────────────────────────────
  const w = 320, h = 128;
  const pad = { top: 8, right: 8, bottom: 20, left: 40 };
  const chartW = w - pad.left - pad.right;
  const chartH = h - pad.top - pad.bottom;

  // ── Scale data ──────────────────────────────────────────
  const secs = metrics.map((m) => m.duration_ms / 1000);
  const maxSec = Math.max(...secs, 0.001);
  const minSec = Math.min(...secs);
  const rangeS = maxSec - minSec || 1;
  const dataStart = metrics[0].ts;
  const dataEnd = Math.max(metrics[metrics.length - 1].ts, Date.now());
  const timeRange = Math.max(dataEnd - dataStart, 60_000);
  const rightEdge = pad.left + chartW;

  const toX = (ts: number) => pad.left + ((ts - dataStart) / timeRange) * chartW;
  const toY = (val: number) => pad.top + chartH - ((val - minSec) / rangeS) * chartH;

  // Build data points
  const pts = metrics.map((m, i) => ({
    x: toX(m.ts), y: toY(m.duration_ms / 1000), idx: i, duration_ms: m.duration_ms, ts: m.ts,
  }));
  const lastP = pts[pts.length - 1];

  // ── Detect gaps ─────────────────────────────────────────
  const GAP_THRESHOLD = 180_000;
  const segments: { points: typeof pts }[] = [];
  let segStart = 0;
  for (let i = 1; i < metrics.length; i++) {
    if (metrics[i].ts - metrics[i - 1].ts > GAP_THRESHOLD) {
      segments.push({ points: pts.slice(segStart, i) });
      segStart = i;
    }
  }
  segments.push({ points: pts.slice(segStart) });

  // ── SVG path builders ──────────────────────────────────
  const areaPoints = (points: typeof pts) => {
    if (points.length < 2) return "";
    return `${points.map((p) => `${p.x},${p.y}`).join(" ")} ${points[points.length - 1].x},${pad.top + chartH} ${points[0].x},${pad.top + chartH}`;
  };
  const lineD = (points: typeof pts) => {
    if (points.length < 2) return "";
    return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  };

  // ── Axis labels ─────────────────────────────────────────
  const tickCount = 5;
  const showDates = new Date(dataStart).toLocaleDateString(LOCALE, { timeZone: timezone })
    !== new Date(dataEnd).toLocaleDateString(LOCALE, { timeZone: timezone });
  const xLabels = Array.from({ length: tickCount }, (_, i) => {
    const ts = dataStart + (timeRange / (tickCount - 1)) * i;
    const d = new Date(ts);
    const timeStr = d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: timezone });
    const dateStr = d.toLocaleDateString(LOCALE, { month: "short", day: "numeric", timeZone: timezone });
    const label = showDates && (i === 0 || i === tickCount - 1) ? `${dateStr} ${timeStr}` : timeStr;
    const x = pad.left + (i / (tickCount - 1)) * chartW;
    const align = i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle";
    return { x, label, align };
  });

  const yLabels = Array.from({ length: 4 }, (_, i) => {
    const val = minSec + (rangeS / 3) * i;
    const y = pad.top + chartH - (i / 3) * chartH;
    const label = val >= 1 ? `${val.toFixed(1)}s` : `${(val * 1000).toFixed(0)}ms`;
    return { y, label };
  });

  const thresholds = [0.2, 0.5].map((t) => ({ val: t, y: toY(t) })).filter((t) => t.y >= pad.top && t.y <= pad.top + chartH);

  // ── Mouse handler ──────────────────────────────────────
  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || pts.length === 0) return;
    const rect = svg.getBoundingClientRect();
    const scaleX = w / rect.width;
    const mx = (e.clientX - rect.left) * scaleX;
    let nearest = pts[0];
    let minDist = Math.abs(pts[0].x - mx);
    for (let i = 1; i < pts.length; i++) {
      const d = Math.abs(pts[i].x - mx);
      if (d < minDist) { minDist = d; nearest = pts[i]; }
    }
    const dur = nearest.duration_ms >= 1000
      ? `${(nearest.duration_ms / 1000).toFixed(2)}s` : `${nearest.duration_ms}ms`;
    const t = new Date(nearest.ts);
    setTooltip({
      x: e.clientX + 12, y: e.clientY - 48, label: dur,
      time: t.toLocaleString(LOCALE, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: timezoneRef.current }),
    });
  };

  return (
    <div className="relative">
      <svg ref={svgRef} viewBox={`0 0 ${w} ${h}`} className="w-full h-32 rounded cursor-crosshair" style={{ backgroundColor: "#0a0f0a" }}
        onMouseMove={handleMouseMove} onMouseLeave={() => setTooltip(null)}>
        <defs>
          <clipPath id="chart-clip"><rect x={pad.left} y={pad.top} width={chartW} height={chartH} /></clipPath>
          <linearGradient id="area-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(74,222,128,0.20)" /><stop offset="100%" stopColor="rgba(74,222,128,0.02)" />
          </linearGradient>
          <linearGradient id="red-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(239,68,68,0.08)" /><stop offset="100%" stopColor="rgba(239,68,68,0.02)" />
          </linearGradient>
        </defs>
        <g clipPath="url(#chart-clip)">
          {/* Red gap backgrounds */}
          {segments.length > 1 && segments.slice(1).map((seg, i) => {
            const prev = segments[i];
            const gapX = prev.points[prev.points.length - 1].x;
            const gapW = seg.points[0].x - gapX;
            return gapW > 0 ? <rect key={`gap-${i}`} x={gapX} y={pad.top} width={gapW} height={chartH} fill="rgba(82,82,91,0.06)" /> : null;
          })}
          {/* Segments */}
          {segments.map((seg, i) => {
            if (seg.points.length < 2) return null;
            const isLast = i === segments.length - 1;
            return (
              <g key={`seg-${i}`}>
                <polygon points={areaPoints(seg.points)} fill="url(#area-grad)" />
                <path d={lineD(seg.points)} fill="none" stroke="#4ade80" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
                {isLast && !isOnline && Date.now() - lastP.ts > GAP_THRESHOLD && lastP.x < rightEdge && (
                  <>
                    <polygon points={`${lastP.x},${pad.top + chartH} ${lastP.x},${lastP.y} ${rightEdge},${lastP.y} ${rightEdge},${pad.top + chartH}`} fill="url(#red-grad)" />
                    <line x1={lastP.x} y1={lastP.y} x2={rightEdge} y2={lastP.y} stroke="rgba(239,68,68,0.5)" strokeWidth={1.5} strokeDasharray="3,3" />
                  </>
                )}
              </g>
            );
          })}
          {/* Gap boundary dashes */}
          {segments.length > 1 && segments.slice(1).map((seg, i) => (
            <line key={`dash-${i}`} x1={seg.points[0].x} y1={pad.top} x2={seg.points[0].x} y2={pad.top + chartH} stroke="rgba(82,82,91,0.3)" strokeWidth={0.5} strokeDasharray="2,3" />
          ))}
          {/* Data points */}
          {pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 30)) === 0 || i === pts.length - 1).map((p) => (
            <circle key={`pt-${p.idx}`} cx={p.x} cy={p.y} r={2} fill="#4ade80" />
          ))}
          {/* Threshold lines */}
          {thresholds.map((t) => (
            <line key={`th-${t.val}`} x1={pad.left} y1={t.y} x2={pad.left + chartW} y2={t.y} stroke={t.val === 0.2 ? "rgba(74,222,128,0.25)" : "rgba(74,222,128,0.12)"} strokeWidth={0.5} strokeDasharray="3,4" />
          ))}
        </g>
        {/* Y-axis */}
        {yLabels.map((l, i) => (
          <text key={`y-${i}`} x={pad.left - 6} y={l.y + 3} fill="#52525b" fontSize={11} textAnchor="end" fontFamily="sans-serif">{l.label}</text>
        ))}
        {/* X-axis */}
        {xLabels.map((l, i) => (
          <text key={`x-${i}`} x={l.x} y={h - 4} fill="#52525b" fontSize={11} textAnchor={l.align as any} fontFamily="sans-serif">{l.label}</text>
        ))}
        {/* Hover overlay */}
        <rect x={pad.left} y={pad.top} width={chartW} height={chartH} fill="transparent" className="cursor-crosshair" />
      </svg>
      {tooltip && (
        <div className="fixed z-[10000] pointer-events-none bg-(--g-18181b) border border-(--g-3f3f46) rounded-lg px-2.5 py-1.5 shadow-lg" style={{ left: tooltip.x, top: tooltip.y }}>
          <div className="text-xs font-medium text-[#4ade80] font-mono">{tooltip.label}</div>
          <div className="text-[11px] text-(--g-a1a1aa)">{tooltip.time}</div>
        </div>
      )}
    </div>
  );
}

export function BotStatusIndicator({ timezone }: { timezone: string }) {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [baseUptimeSec, setBaseUptimeSec] = useState(0);
  const [fetchedAt, setFetchedAt] = useState(0);
  const [liveUptime, setLiveUptime] = useState("");
  const [tickMetrics, setTickMetrics] = useState<TickMetric[]>([]);
  const [tickMetricsLoading, setTickMetricsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [showPopup, setShowPopup] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  const [popupPos, setPopupPos] = useState({ top: 0, right: 0 });

  const botUrl = getBotUrl();

  // ── Parse uptime_display → seconds ─────────────────────
  const parseUptime = (d: string): number => {
    const h = parseInt((d.match(/(\d+)h/) || [])[1] || "0");
    const m = parseInt((d.match(/(\d+)m/) || [])[1] || "0");
    const s = parseInt((d.match(/(\d+)s/) || [])[1] || "0");
    return h * 3600 + m * 60 + s;
  };

  const fetchStatus = useCallback(async () => {
    try {
      const resp = await fetch(`${botUrl}/status`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setStatus(data);
      setBaseUptimeSec(parseUptime(data.uptime_display || ""));
      setFetchedAt(Date.now());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [botUrl]);

  const fetchTickMetrics = useCallback(async () => {
    setTickMetricsLoading(true);
    try {
      // Use bot uptime as the range, capped at 24h — so fresh restarts fill the chart
      let rangeHours = 24;
      const s = statusRef.current;
      if (s?.uptime_display) {
        const uptimeSec = parseUptime(s.uptime_display);
        rangeHours = Math.max(Math.ceil(uptimeSec / 3600), 1);
        rangeHours = Math.min(rangeHours, 6);
      }
      const resp = await fetch(`${botUrl}/tick-metrics?range=${rangeHours}h`);
      if (resp.ok) {
        const data = await resp.json();
        setTickMetrics(data.metrics || []);
      }
    } catch {
      // non-critical
    } finally {
      setTickMetricsLoading(false);
    }
  }, [botUrl]);

  // Poll status every 60 seconds, skipping hidden tabs — this widget is
  // informational and mounted in Layout on every page.
  useEffect(() => {
    fetchStatus();
    const interval = setInterval(() => { if (!document.hidden) fetchStatus(); }, 60_000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  // Live uptime counter while popup is open
  useEffect(() => {
    if (!showPopup || baseUptimeSec === 0) return;
    const tick = () => {
      const elapsed = Math.floor((Date.now() - fetchedAt) / 1000);
      const total = baseUptimeSec + elapsed;
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      setLiveUptime(`${h}h ${m}m ${s}s`);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [showPopup, baseUptimeSec, fetchedAt]);

  // Fetch tick metrics once when popup opens — historical view, no need to poll
  useEffect(() => {
    if (!showPopup) return;
    fetchTickMetrics();
  }, [showPopup, fetchTickMetrics]);

  const isOnline = status?.discord_connected === true;

  const handleClick = () => {
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPopupPos({
        top: r.bottom + 6,
        right: Math.max(4, window.innerWidth - r.right),
      });
    }
    setShowPopup(!showPopup);
  };

  return (
    <>
      <button
        ref={btnRef}
        onClick={handleClick}
        className="relative flex items-center gap-1.5 px-2 py-1 rounded-md text-(--g-fafafa)/70 hover:text-(--g-fafafa) hover:bg-(--g-18181b) transition text-xs font-medium"
        title={tr("Bot: {v1}", { v1: loading ? tr("Checking...") : error ? tr("Unreachable") : isOnline ? tr("Online") : tr("Offline") })}
      >
        <span className="hidden sm:inline text-(--g-71717a) text-[11px]">{tr("RaidScout Bot")}</span>
        {loading ? (
          <Loader2 className="w-3 h-3 text-(--g-a1a1aa) animate-spin" />
        ) : (
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              error
                ? "bg-red-500 shadow-[0_0_6px_rgba(239,68,68,0.5)]"
                : isOnline
                  ? "bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)]"
                  : "bg-yellow-500 shadow-[0_0_6px_rgba(234,179,8,0.5)]"
            }`}
          />
        )}
        <span className={`hidden sm:inline font-semibold ${
          loading ? "text-(--g-a1a1aa)" : error ? "text-red-400" : isOnline ? "text-green-400" : "text-yellow-400"
        }`}>
          {loading ? tr("Checking...") : error ? tr("Offline") : isOnline ? tr("Online") : tr("Offline")}
        </span>
      </button>

      {showPopup &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[9998]"
              onClick={() => setShowPopup(false)}
            />
            <div
              className="fixed z-[9999] w-[calc(100vw-2rem)] max-w-80 bg-(--g-18181b) border border-(--g-27272a) rounded-xl shadow-2xl overflow-hidden
                max-sm:left-1/2 max-sm:top-16 max-sm:-translate-x-1/2"
              style={window.innerWidth >= 640 ? { top: popupPos.top, right: popupPos.right, maxHeight: "80vh" } : { maxHeight: "80vh" }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-(--g-27272a)">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-(--g-a1a1aa)" />
                  <span className="text-sm font-semibold text-(--g-fafafa)">{tr("RaidScout Bot Status")}</span>
                </div>
                <button
                  onClick={() => setShowPopup(false)}
                  className="p-1 rounded text-(--g-52525b) hover:text-(--g-a1a1aa) hover:bg-(--g-27272a) transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Content */}
              <div className="p-4 space-y-3 overflow-y-auto" style={{ maxHeight: "calc(80vh - 52px)" }}>
                {loading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="w-5 h-5 text-(--g-a1a1aa) animate-spin" />
                  </div>
                ) : error ? (
                  <div className="text-center py-6">
                    <div className="w-3 h-3 rounded-full bg-red-500 mx-auto mb-2" />
                    <p className="text-sm text-(--g-d4d4d8)">{tr("Bot is unreachable")}</p>
                    <p className="text-[11px] text-(--g-52525b) mt-1">{tr("The bot server may be restarting or down.")}</p>
                  </div>
                ) : (
                  <>
                    {/* Status row */}
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-(--g-a1a1aa)">{tr("Status")}</span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isOnline ? "bg-green-500" : "bg-yellow-500"
                          }`}
                        />
                        <span className="text-xs font-medium text-(--g-fafafa)">
                          {isOnline ? tr("Online") : tr("Offline")}
                        </span>
                      </div>
                    </div>

                    {/* Uptime */}
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-(--g-a1a1aa)">{tr("Uptime")}</span>
                      <span className="text-xs text-(--g-d4d4d8) font-mono">
                        {liveUptime || status?.uptime_display || "—"}
                      </span>
                    </div>

                    {/* Tick Interval */}
                    {status?.spawn_cron?.tick_interval_ms != null && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-(--g-a1a1aa)">{tr("Tick Interval")}</span>
                        <span className="text-xs text-(--g-d4d4d8) font-mono">{trj("every {v1}s", { v1: status.spawn_cron.tick_interval_ms / 1000 })}</span>
                      </div>
                    )}

                    {/* Region */}
                    {status?.region && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-(--g-a1a1aa)">{tr("Region")}</span>
                        <span className="text-xs text-(--g-d4d4d8)">
                          {FLY_REGIONS[status.region] || status.region.toUpperCase()}
                        </span>
                      </div>
                    )}

                    {/* Divider */}
                    <div className="border-t border-(--g-27272a)" />

                    {/* Tick chart */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[11px] text-(--g-a1a1aa)">{trj("Server Scan Duration{v1}", { v1: tickMetrics.length >= 2 ? (() => {
                            const hrs = (tickMetrics[tickMetrics.length - 1].ts - tickMetrics[0].ts) / 3600_000;
                            return hrs >= 1 ? ` (${hrs.toFixed(1)}h)` : ` (${Math.round(hrs * 60)}m)`;
                          })() : "" })}</span>
                        <span className="text-[11px] text-(--g-52525b)">
                          {(() => {
                            if (tickMetricsLoading) return null;
                            const cfgInterval = status?.spawn_cron?.tick_interval_ms;
                            if (cfgInterval) return `every ${cfgInterval / 1000}s`;
                            if (tickMetrics.length < 2) return tr("{length} scan{v1}", { length: tickMetrics.length, v1: tickMetrics.length !== 1 ? "s" : "" });
                            const intervals: number[] = [];
                            for (let i = 1; i < Math.min(tickMetrics.length, 10); i++) {
                              intervals.push(new Date(tickMetrics[i].ts).getTime() - new Date(tickMetrics[i - 1].ts).getTime());
                            }
                            const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
                            const secs = Math.round(avg / 1000);
                            return `scans every ${secs}s`;
                          })()}
                        </span>
                      </div>
                      {tickMetricsLoading ? (
                        <div className="flex flex-col items-center justify-center h-32 gap-2">
                          <Loader2 className="w-5 h-5 text-(--g-a1a1aa) animate-spin" />
                          <span className="text-[11px] text-(--g-52525b)">{tr("Fetching chart data…")}</span>
                        </div>
                      ) : (
                        <TickChart metrics={tickMetrics} timezone={timezone} isOnline={isOnline} />
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </>,
          document.body,
        )}
    </>
  );
}
