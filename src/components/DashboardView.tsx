import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Pause,
  Play,
  PlusCircle,
  AlertTriangle,
  ChevronRight,
  Download,
  ChevronDown,
  FileSpreadsheet,
  FileJson,
} from 'lucide-react';
import {
  ClusterEvent,
  ClusterSite,
  MaintenanceWindow,
  MikroTikSwitch,
  NavSection,
  SnmpV3Config,
  SwitchSnmpMetrics,
  ThroughputPoint,
} from '../types/cluster';
import { SwitchFaceplate } from './SwitchFaceplate';
import { MaintenanceScheduler } from './MaintenanceScheduler';
import { SnmpPollingPanel } from './SnmpPollingPanel';
import { calcSwitchPoeDraw, calcSwitchThroughputMbps } from '../utils/routerosGenerator';
import {
  exportDashboardTelemetryCsv,
  exportDashboardTelemetryJson,
} from '../utils/telemetryExport';

interface DashboardViewProps {
  site: ClusterSite;
  switches: MikroTikSwitch[];
  events: ClusterEvent[];
  throughputHistory: ThroughputPoint[];
  liveTelemetry: boolean;
  onToggleLiveTelemetry: () => void;
  onSelectSwitch: (switchId: string) => void;
  onAdoptSwitch: (switchId: string) => void;
  onUpgradeFirmware: (switchId: string) => void;
  onNavigate: (section: NavSection) => void;
  onExportTelemetry?: (format: 'csv' | 'json', timeRange: '1h' | '24h' | '7d') => void;
  maintenanceWindows: MaintenanceWindow[];
  onAddMaintenanceWindow: (win: Omit<MaintenanceWindow, 'id'>) => void;
  onToggleMaintenanceWindow: (id: string) => void;
  onDeleteMaintenanceWindow: (id: string) => void;
  onRunMaintenanceWindow: (id: string) => void;
  onDownloadMaintenanceBackup: (win: MaintenanceWindow) => void;
  snmpConfig: SnmpV3Config;
  snmpMetricsMap: Record<string, SwitchSnmpMetrics>;
  snmpCredsConfigured?: boolean;
  snmpPort?: number;
  onUpdateSnmpConfig: (patch: Partial<SnmpV3Config>) => void;
  onSaveSnmpCredentials?: (payload: {
    authKey?: string;
    privKey?: string;
    port?: number;
  }) => Promise<void>;
  onPollSnmpNow: () => void;
  onMitigateStorm: (switchId: string, portName?: string) => void;
  onOpenAdoptModal: () => void;
}

type TimeRange = '1h' | '24h' | '7d';

export const DashboardView: React.FC<DashboardViewProps> = ({
  site,
  switches,
  events,
  throughputHistory,
  liveTelemetry,
  onToggleLiveTelemetry,
  onSelectSwitch,
  onAdoptSwitch,
  onUpgradeFirmware,
  onNavigate,
  onExportTelemetry,
  maintenanceWindows,
  onAddMaintenanceWindow,
  onToggleMaintenanceWindow,
  onDeleteMaintenanceWindow,
  onRunMaintenanceWindow,
  onDownloadMaintenanceBackup,
  snmpConfig,
  snmpMetricsMap,
  snmpCredsConfigured,
  snmpPort,
  onUpdateSnmpConfig,
  onSaveSnmpCredentials,
  onPollSnmpNow,
  onMitigateStorm,
  onOpenAdoptModal,
}) => {
  const [timeRange, setTimeRange] = useState<TimeRange>('24h');
  const [previewSwitchId, setPreviewSwitchId] = useState<string>(switches[0]?.id ?? '');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [exportMenuOpen]);

  const previewSwitch =
    switches.find((s) => s.id === previewSwitchId) ?? switches[0] ?? null;

  const stats = useMemo(() => {
    const online = switches.filter(
      (s) => s.status === 'online' || s.status === 'warning'
    ).length;
    const totalPorts = switches.reduce((acc, s) => acc + s.ports.length, 0);
    const activePorts = switches.reduce(
      (acc, s) => acc + s.ports.filter((p) => p.enabled && p.linkUp).length,
      0
    );
    const totalPoeDraw = switches.reduce((acc, s) => acc + calcSwitchPoeDraw(s), 0);
    const totalPoeBudget = switches.reduce((acc, s) => acc + s.poeBudgetWatts, 0);
    const totalClients = switches.reduce((acc, s) => acc + s.clientsCount, 0);
    const totalTraffic = switches.reduce(
      (acc, s) => {
        const t = calcSwitchThroughputMbps(s);
        return { rx: acc.rx + t.rx, tx: acc.tx + t.tx };
      },
      { rx: 0, tx: 0 }
    );
    return {
      online,
      total: switches.length,
      totalPorts,
      activePorts,
      totalPoeDraw: Number(totalPoeDraw.toFixed(1)),
      totalPoeBudget,
      totalClients,
      rxGbps: Number((totalTraffic.rx / 1000).toFixed(2)),
      txGbps: Number((totalTraffic.tx / 1000).toFixed(2)),
    };
  }, [switches]);

  // Real recorded hardware throughput samples (no synthetic multipliers)
  const chartData = useMemo(() => {
    const maxSamples = timeRange === '1h' ? 12 : timeRange === '24h' ? 24 : 48;
    return throughputHistory.slice(-maxSamples);
  }, [throughputHistory, timeRange]);

  const maxY = Math.max(
    1,
    ...chartData.map((d) => Math.max(d.rxGbps, d.txGbps) * 1.2)
  );
  const svgW = 820;
  const svgH = 210;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const toX = (i: number) =>
    padL + (i / Math.max(1, chartData.length - 1)) * plotW;
  const toY = (val: number) => padT + plotH - (val / maxY) * plotH;

  const hasChartSeries = chartData.length >= 2;
  const rxLine = hasChartSeries
    ? chartData
        .map((d, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(d.rxGbps).toFixed(1)}`)
        .join(' ')
    : '';
  const rxArea = hasChartSeries
    ? `${rxLine} L ${toX(chartData.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${toX(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
    : '';

  const txLine = hasChartSeries
    ? chartData
        .map((d, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(d.txGbps).toFixed(1)}`)
        .join(' ')
    : '';

  const pendingSwitches = switches.filter((s) => s.status === 'pending');
  const updatableSwitches = switches.filter(
    (s) => s.firmware !== s.latestFirmware && s.status !== 'pending' && s.status !== 'upgrading'
  );
  const warningSwitches = switches.filter((s) => s.status === 'warning' || s.tempC >= 55);

  const handleExport = (format: 'csv' | 'json') => {
    const payload = {
      site,
      timeRange,
      summary: stats,
      trafficHistory: chartData,
      switches,
    };
    if (format === 'csv') {
      exportDashboardTelemetryCsv(payload);
    } else {
      exportDashboardTelemetryJson(payload);
    }
    setExportMenuOpen(false);
    onExportTelemetry?.(format, timeRange);
  };

  return (
    <div className="space-y-6">
      {/* KPI Strip — Flat 4-column summary with hairlines */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Cluster-Switche
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
              {stats.online} / {stats.total}
            </span>
            <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              Online
            </span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            {site.mlagDomain} · {site.rstpMode.toUpperCase()} aktiv
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Aktive Switch-Ports
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
              {stats.activePorts}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              von {stats.totalPorts} Ports
            </span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {stats.totalClients} verbundene Endgeräte
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Cluster-Durchsatz (Aggregiert)
          </div>
          <div className="mt-2 flex items-baseline gap-2.5 font-mono tabular-nums">
            <span className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              {(stats.rxGbps + stats.txGbps).toFixed(1)}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">Gbit/s</span>
          </div>
          <div className="mt-1.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            RX {stats.rxGbps} · TX {stats.txGbps} Gbit/s
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            PoE-Gesamtleistung
          </div>
          <div className="mt-2 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              {stats.totalPoeDraw} W
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              / {stats.totalPoeBudget} W
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-[#006FFF] transition-all duration-300"
              style={{
                width: `${
                  stats.totalPoeBudget > 0
                    ? Math.min(100, Math.round((stats.totalPoeDraw / stats.totalPoeBudget) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      </section>

      {/* Focal Anchor: Throughput Telemetry Chart */}
      <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white">
              Backbone-Durchsatz · {site.name}
            </h2>
            <div className="mt-0.5 flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-[#006FFF] inline-block" />
                Eingehend (RX)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-emerald-500 inline-block" />
                Ausgehend (TX)
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">Subnetz {site.subnet}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onToggleLiveTelemetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              {liveTelemetry ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{liveTelemetry ? 'Live-Polling pausieren' : 'Live-Polling fortsetzen'}</span>
            </button>

            <div className="relative" ref={exportMenuRef}>
              <button
                type="button"
                onClick={() => setExportMenuOpen((open) => !open)}
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-[#006FFF]" />
                <span>Telemetrie exportieren</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {exportMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-60 rounded-lg bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-700 shadow-lg py-1.5 z-20"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleExport('csv')}
                    className="w-full px-3.5 py-2 text-left flex items-start gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-medium text-slate-900 dark:text-white">
                        Als CSV exportieren
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Traffic-Verlauf & Switch-Werte
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleExport('json')}
                    className="w-full px-3.5 py-2 text-left flex items-start gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                  >
                    <FileJson className="w-4 h-4 text-[#006FFF] shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-medium text-slate-900 dark:text-white">
                        Als JSON exportieren
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Vollständiger Live-Snapshot inkl. Ports
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
              {(
                [
                  { id: '1h', label: '1 Std' },
                  { id: '24h', label: '24 Std' },
                  { id: '7d', label: '7 Tage' },
                ] as { id: TimeRange; label: string }[]
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setTimeRange(r.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    timeRange === r.id
                      ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {hasChartSeries ? (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="w-full h-[210px] min-w-[540px]"
              role="img"
              aria-label="Cluster Durchsatz-Verlauf RX und TX in Gigabit pro Sekunde"
            >
              <defs>
                <linearGradient id="rxGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#006FFF" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#006FFF" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* Horizontal grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + plotH * (1 - frac);
                const labelVal = maxY >= 10 ? Math.round(maxY * frac) : Number((maxY * frac).toFixed(2));
                return (
                  <g key={frac}>
                    <line
                      x1={padL}
                      x2={svgW - padR}
                      y1={y}
                      y2={y}
                      className="stroke-slate-200 dark:stroke-slate-800"
                      strokeWidth="1"
                      strokeDasharray={frac === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={padL - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-400 text-[10px] font-mono"
                    >
                      {labelVal}G
                    </text>
                  </g>
                );
              })}

              {/* RX Area + Line */}
              <path d={rxArea} fill="url(#rxGrad)" />
              <path
                d={rxLine}
                fill="none"
                stroke="#006FFF"
                strokeWidth="2"
                strokeLinejoin="round"
              />

              {/* TX Line */}
              <path
                d={txLine}
                fill="none"
                stroke="#10B981"
                strokeWidth="1.75"
                strokeLinejoin="round"
                strokeDasharray="4 2"
              />

              {/* X-axis labels */}
              {chartData.map((d, i) => (
                <text
                  key={`${d.time}-${i}`}
                  x={toX(i)}
                  y={svgH - 6}
                  textAnchor="middle"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {d.time}
                </text>
              ))}
            </svg>
          </div>
        ) : (
          <div className="h-[210px] rounded-lg border border-dashed border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center text-center px-6 gap-2.5">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              {switches.length === 0
                ? 'Noch kein MikroTik Hardware-Switch verbunden'
                : 'Live-Telemetrie wird aufgezeichnet...'}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
              {switches.length === 0
                ? 'Adoptieren Sie Ihren ersten MikroTik Switch über die RouterOS v7 REST API oder den MNDP-Scan, um echte RX/TX-Durchsatzdaten anzuzeigen.'
                : 'Sobald zwei aufeinanderfolgende Hardware-Polls abgeschlossen sind, erscheint der echte RX/TX-Verlauf automatisch.'}
            </p>
            {switches.length === 0 && (
              <button
                type="button"
                onClick={onOpenAdoptModal}
                className="mt-1 px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
              >
                Ersten MikroTik Switch verbinden
              </button>
            )}
          </div>
        )}
      </section>

      {/* Bottom Asymmetric 2-Column Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left 2 Columns: Interactive Live Rack Switch Preview */}
        <section className="xl:col-span-2 bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white">
                Rack-Frontplatte Live-Inspektion
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Klicken Sie auf einen Port, um den Switch-Inspektor direkt zu öffnen.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Switch für Vorschau wählen"
                value={previewSwitch?.id ?? ''}
                onChange={(e) => setPreviewSwitchId(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                {switches.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.model})
                  </option>
                ))}
              </select>
              {previewSwitch && (
                <button
                  type="button"
                  onClick={() => onSelectSwitch(previewSwitch.id)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-[#006FFF] hover:bg-[#006FFF]/10 transition-colors whitespace-nowrap"
                >
                  <span>Inspektor</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {previewSwitch ? (
            <SwitchFaceplate
              sw={previewSwitch}
              onPortClick={() => onSelectSwitch(previewSwitch.id)}
            />
          ) : (
            <div className="py-10 text-center text-xs text-slate-500">
              Keine Switche an diesem Standort vorhanden.
            </div>
          )}

          {/* Recent Events Preview Table */}
          <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Letzte Cluster-Ereignisse
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('events')}
                className="text-xs font-medium text-[#006FFF] hover:underline"
              >
                Alle Protokolle
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              {events.slice(0, 4).map((ev) => (
                <div
                  key={ev.id}
                  className="py-2.5 flex items-start justify-between gap-4"
                >
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                      {ev.deviceName}
                    </span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {ev.message}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                    {ev.timestamp}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Right Column: Action Queue (Pending Adoption, Firmware, Health) */}
        <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-5">
          <div className="space-y-5">
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white">
              Handlungsbedarf
            </h2>

            {/* Pending Adoptions */}
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                Zur Übernahme bereit ({pendingSwitches.length})
              </div>
              {pendingSwitches.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Alle erkannten MikroTik Switche sind adoptiert.
                </p>
              ) : (
                <div className="space-y-2">
                  {pendingSwitches.map((sw) => (
                    <div
                      key={sw.id}
                      className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 dark:border-slate-800 last:border-0"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {sw.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {sw.model} · {sw.ip}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onAdoptSwitch(sw.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium shrink-0 transition-colors"
                      >
                        <PlusCircle className="w-3.5 h-3.5" />
                        <span>Adoptieren</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Firmware Updates */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                RouterOS Updates verfügbar ({updatableSwitches.length})
              </div>
              {updatableSwitches.length === 0 ? (
                <p className="text-xs text-emerald-600 dark:text-emerald-400">
                  Alle aktiven Switche laufen auf RouterOS 7.17.1.
                </p>
              ) : (
                <div className="space-y-2">
                  {updatableSwitches.map((sw) => (
                    <div
                      key={sw.id}
                      className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 dark:border-slate-800 last:border-0"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {sw.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {sw.firmware} → {sw.latestFirmware}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onUpgradeFirmware(sw.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 shrink-0 transition-colors"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5 text-[#006FFF]" />
                        <span>Update</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Thermal / Hardware Warnings */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                Hardware-Hinweise ({warningSwitches.length})
              </div>
              {warningSwitches.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Temperaturen und Lüfterdrehzahlen im Normalbereich.
                </p>
              ) : (
                <div className="space-y-2">
                  {warningSwitches.map((sw) => (
                    <button
                      key={sw.id}
                      type="button"
                      onClick={() => onSelectSwitch(sw.id)}
                      className="w-full text-left flex items-start gap-2.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-lg px-2 -mx-2 transition-colors"
                    >
                      <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {sw.name}
                        </div>
                        <div className="text-[11px] text-amber-700 dark:text-amber-400 font-mono tabular-nums">
                          Temperatur {sw.tempC} °C · Lüfter {sw.fanRpm} U/min
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => onNavigate('topology')}
              className="font-medium text-[#006FFF] hover:underline"
            >
              Topologie öffnen
            </button>
            <button
              type="button"
              onClick={() => onNavigate('routeros')}
              className="font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            >
              RouterOS .rsc Export
            </button>
          </div>
        </section>
      </div>

      {/* SNMPv3 Live-Polling per Switch */}
      <SnmpPollingPanel
        switches={switches}
        config={snmpConfig}
        metricsMap={snmpMetricsMap}
        snmpCredsConfigured={snmpCredsConfigured}
        snmpPort={snmpPort}
        onUpdateConfig={onUpdateSnmpConfig}
        onSaveSnmpCredentials={onSaveSnmpCredentials}
        onPollNow={onPollSnmpNow}
        onMitigateStorm={onMitigateStorm}
        onSelectSwitch={onSelectSwitch}
      />

      {/* Automatic Maintenance Windows & Firmware Rollout Scheduler */}
      <MaintenanceScheduler
        siteId={site.id}
        switches={switches}
        windows={maintenanceWindows}
        onAddWindow={onAddMaintenanceWindow}
        onToggleWindow={onToggleMaintenanceWindow}
        onDeleteWindow={onDeleteMaintenanceWindow}
        onRunWindowNow={onRunMaintenanceWindow}
        onDownloadBackupSnapshot={onDownloadMaintenanceBackup}
      />
    </div>
  );
};
