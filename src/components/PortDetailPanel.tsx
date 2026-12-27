import React, { useMemo } from 'react';
import {
  Activity,
  Power,
  RotateCcw,
  X,
  Zap,
  Radio,
  ExternalLink,
} from 'lucide-react';
import { MikroTikSwitch, PoeMode, SwitchPort } from '../types/cluster';

interface PortDetailPanelProps {
  sw: MikroTikSwitch;
  port: SwitchPort;
  onClose: () => void;
  onUpdatePort: (
    switchId: string,
    portId: string,
    patch: Partial<SwitchPort>
  ) => void;
  onPowerCyclePort: (switchId: string, portId: string) => void;
  onResetPortCounters: (switchId: string, portName: string) => void;
  onOpenSwitchInspector: (switchId: string) => void;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)} Mrd.`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} Mio.`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} Tsd.`;
  return n.toLocaleString('de-DE');
}

function formatBytesTotal(bytes: number): string {
  if (bytes >= 1_000_000_000_000) return `${(bytes / 1_000_000_000_000).toFixed(2)} TB`;
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatBytesPerSec(mbps: number): string {
  const bytes = (mbps * 1_000_000) / 8;
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB/s`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB/s`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB/s`;
  return `${Math.round(bytes)} B/s`;
}

export const PortDetailPanel: React.FC<PortDetailPanelProps> = ({
  sw,
  port,
  onClose,
  onUpdatePort,
  onPowerCyclePort,
  onResetPortCounters,
  onOpenSwitchInspector,
}) => {
  const telemetry = useMemo(() => {
    const isUp = port.enabled && port.linkUp;
    const rxMbps = isUp ? port.rxMbps : 0;
    const txMbps = isUp ? port.txMbps : 0;
    const rxPps = isUp ? (port.rxPps ?? 0) : 0;
    const txPps = isUp ? (port.txPps ?? 0) : 0;

    const rxPacketsTotal = port.rxPackets ?? 0;
    const txPacketsTotal = port.txPackets ?? 0;
    const rxBroadcast = port.rxBroadcast ?? 0;
    const txBroadcast = port.txBroadcast ?? 0;
    const rxMulticast = port.rxMulticast ?? 0;
    const txMulticast = port.txMulticast ?? 0;
    const rxUnicast = Math.max(0, rxPacketsTotal - rxBroadcast - rxMulticast);
    const txUnicast = Math.max(0, txPacketsTotal - txBroadcast - txMulticast);

    const fcsErrors = port.rxFcsErrors ?? 0;
    const rxDrops = port.rxDrops ?? 0;
    const txDrops = port.txDrops ?? 0;
    const pauseFrames = port.rxPause ?? 0;

    const packetSeries = port.packetHistory ?? [];

    const activeWatts =
      port.poeCapable && port.enabled && port.linkUp && port.poeMode !== 'off'
        ? port.poeWatts
        : 0;
    const poeVoltage = port.poeVoltage ?? 0;
    const poeCurrentMa = port.poeCurrentMa ?? 0;
    const poeStatusText =
      port.poeStatus ||
      (activeWatts > 0 ? 'powered-on' : port.poeMode === 'off' ? 'off' : 'waiting-for-load');

    const poeSeries = port.poeHistory ?? [];

    const poeVals = poeSeries.map((p) => p.watts);
    const poeMin = poeVals.length > 0 ? Math.min(...poeVals) : activeWatts;
    const poeMax = poeVals.length > 0 ? Math.max(...poeVals) : activeWatts;
    const poeAvg =
      poeVals.length > 0
        ? Number((poeVals.reduce((a, b) => a + b, 0) / poeVals.length).toFixed(1))
        : activeWatts;

    return {
      isUp,
      rxMbps,
      txMbps,
      rxPps,
      txPps,
      rxBytes: port.rxBytes ?? 0,
      txBytes: port.txBytes ?? 0,
      rxUnicast,
      txUnicast,
      rxBroadcast,
      txBroadcast,
      rxMulticast,
      txMulticast,
      fcsErrors,
      rxDrops,
      txDrops,
      pauseFrames,
      packetSeries,
      activeWatts,
      poeVoltage,
      poeCurrentMa,
      poeStatusText,
      poeSeries,
      poeMin,
      poeMax,
      poeAvg,
    };
  }, [port]);

  const chartW = 460;
  const chartH = 136;
  const padL = 38;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const hasPacketSeries = telemetry.packetSeries.length >= 2;
  const maxKpps = Math.max(
    0.1,
    ...telemetry.packetSeries.map((d) => Math.max(d.rxKpps, d.txKpps) * 1.2)
  );
  const pktX = (i: number) =>
    padL + (i / Math.max(1, telemetry.packetSeries.length - 1)) * plotW;
  const pktY = (val: number) => padT + plotH - (val / maxKpps) * plotH;

  const rxPktPath = hasPacketSeries
    ? telemetry.packetSeries
        .map((d, i) => `${i === 0 ? 'M' : 'L'} ${pktX(i).toFixed(1)} ${pktY(d.rxKpps).toFixed(1)}`)
        .join(' ')
    : '';
  const txPktPath = hasPacketSeries
    ? telemetry.packetSeries
        .map((d, i) => `${i === 0 ? 'M' : 'L'} ${pktX(i).toFixed(1)} ${pktY(d.txKpps).toFixed(1)}`)
        .join(' ')
    : '';

  const hasPoeSeries = telemetry.poeSeries.length >= 2;
  const maxPoeW = Math.max(
    5,
    ...telemetry.poeSeries.map((d) => d.watts * 1.25)
  );
  const poeX = (i: number) =>
    padL + (i / Math.max(1, telemetry.poeSeries.length - 1)) * plotW;
  const poeY = (val: number) => padT + plotH - (val / maxPoeW) * plotH;

  const poeLinePath = hasPoeSeries
    ? telemetry.poeSeries
        .map((d, i) => `${i === 0 ? 'M' : 'L'} ${poeX(i).toFixed(1)} ${poeY(d.watts).toFixed(1)}`)
        .join(' ')
    : '';
  const poeAreaPath = hasPoeSeries
    ? `${poeLinePath} L ${poeX(telemetry.poeSeries.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${poeX(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
    : '';

  return (
    <div
      className="fixed inset-y-0 right-0 z-40 w-full max-w-[560px] bg-white dark:bg-[#131720] border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col"
      role="dialog"
      aria-label={`Port-Details für ${port.name}`}
    >
      {/* Header */}
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white font-mono truncate">
              {port.name}
            </h2>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              ·
            </span>
            <span
              className={`text-xs font-medium whitespace-nowrap ${
                !port.enabled
                  ? 'text-rose-600 dark:text-rose-400'
                  : port.linkUp
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-500'
              }`}
            >
              {!port.enabled
                ? 'Deaktiviert'
                : port.linkUp
                  ? `Link ${port.speed} Full-Duplex`
                  : 'Kein Link'}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSwitchInspector(sw.id);
              }}
              className="inline-flex items-center gap-1 font-mono text-slate-700 dark:text-slate-300 hover:text-[#006FFF] transition-colors"
            >
              <span>{sw.name}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
            {port.label && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{port.label}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              PVID {port.nativeVlan}
              {port.taggedVlans.length > 0
                ? ` · Tagged [${port.taggedVlans.join(', ')}]`
                : ''}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Port-Detailansicht schließen"
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Control Strip */}
      <div className="px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171C27] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onUpdatePort(sw.id, port.id, {
                enabled: !port.enabled,
                linkUp: !port.enabled ? port.linkUp : false,
              })
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              port.enabled
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>{port.enabled ? 'Port Aktiv' : 'Port Aus'}</span>
          </button>

          {port.poeCapable && port.poeMode !== 'off' && (
            <button
              type="button"
              onClick={() => onPowerCyclePort(sw.id, port.id)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-xs font-medium transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>PoE Power-Cycle</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onResetPortCounters(sw.id, port.name)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 text-xs font-medium transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Hardware-Zähler nullen</span>
          </button>
        </div>

        <span className="text-[11px] font-mono text-slate-400">
          RouterOS Live
        </span>
      </div>

      {/* Scrollable Telemetry Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
        {/* Connected Client / Hardware Context */}
        {(port.connectedDevice || port.connectedMac || port.lagGroup) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <span className="text-slate-500 dark:text-slate-400">
                Verbundenes Gerät:{' '}
              </span>
              <span className="font-medium text-slate-900 dark:text-white">
                {port.connectedDevice ?? 'Erkanntes Endgerät'}
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {port.connectedMac && <span>MAC {port.connectedMac}</span>}
              {port.lagGroup && (
                <>
                  {port.connectedMac && <span aria-hidden="true">·</span>}
                  <span className="text-[#006FFF]">LACP {port.lagGroup}</span>
                </>
              )}
            </div>
          </div>
        )}

        {/* Section 1: Real RouterOS Rx/Tx Hardware Counters */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#006FFF]" />
              <span>Erweiterte Rx/Tx-Paketstatistiken</span>
            </h3>
            <span className="text-[11px] font-mono text-slate-400">
              /rest/interface/ethernet
            </span>
          </div>

          {/* Live Throughput & Packet Rate KPI Grid */}
          <div className="grid grid-cols-2 border border-slate-200 dark:border-slate-800 rounded-lg divide-x divide-slate-200 dark:divide-slate-800">
            <div className="p-3.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <span className="w-2 h-0.5 bg-[#006FFF] inline-block" />
                Empfangen (RX)
              </div>
              <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums">
                {telemetry.rxMbps.toLocaleString('de-DE')} Mbit/s
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {formatBytesPerSec(telemetry.rxMbps)} ·{' '}
                {telemetry.rxPps.toLocaleString('de-DE')} pps
              </div>
              <div className="mt-1 text-[10px] font-mono text-slate-400 tabular-nums">
                Gesamt: {formatBytesTotal(telemetry.rxBytes)}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <span className="w-2 h-0.5 bg-emerald-500 inline-block" />
                Gesendet (TX)
              </div>
              <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums">
                {telemetry.txMbps.toLocaleString('de-DE')} Mbit/s
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {formatBytesPerSec(telemetry.txMbps)} ·{' '}
                {telemetry.txPps.toLocaleString('de-DE')} pps
              </div>
              <div className="mt-1 text-[10px] font-mono text-slate-400 tabular-nums">
                Gesamt: {formatBytesTotal(telemetry.txBytes)}
              </div>
            </div>
          </div>

          {/* Rx / Tx Packet Rate Chart (kpps) */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
              <span>Aufgezeichnete Live-Paketrate (kpps)</span>
              <span className="font-mono tabular-nums">
                {hasPacketSeries ? `Peak ${maxKpps.toFixed(2)} kpps` : `${telemetry.packetSeries.length} Messpunkt`}
              </span>
            </div>
            {hasPacketSeries ? (
              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                className="w-full h-[136px]"
                role="img"
                aria-label="Rx und Tx Paketrate in Kilopaketen pro Sekunde"
              >
                {[0, 0.5, 1].map((f) => {
                  const y = padT + plotH * (1 - f);
                  return (
                    <g key={f}>
                      <line
                        x1={padL}
                        x2={chartW - padR}
                        y1={y}
                        y2={y}
                        className="stroke-slate-200 dark:stroke-slate-800"
                        strokeWidth="1"
                        strokeDasharray={f === 0 ? undefined : '3 3'}
                      />
                      <text
                        x={padL - 6}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-slate-400 text-[9px] font-mono"
                      >
                        {(maxKpps * f).toFixed(2)}k
                      </text>
                    </g>
                  );
                })}
                <path
                  d={rxPktPath}
                  fill="none"
                  stroke="#006FFF"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
                <path
                  d={txPktPath}
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="1.7"
                  strokeDasharray="4 2"
                  strokeLinejoin="round"
                />
                {telemetry.packetSeries.map((d, i) =>
                  i === 0 ||
                  i === telemetry.packetSeries.length - 1 ||
                  i % Math.max(1, Math.floor(telemetry.packetSeries.length / 4)) === 0 ? (
                    <text
                      key={`${d.label}-${i}`}
                      x={pktX(i)}
                      y={chartH - 5}
                      textAnchor="middle"
                      className="fill-slate-400 text-[9px] font-mono"
                    >
                      {d.label}
                    </text>
                  ) : null
                )}
              </svg>
            ) : (
              <div className="h-[110px] flex items-center justify-center text-center text-xs text-slate-500 dark:text-slate-400 px-4">
                Verlaufsdaten werden mit jedem Live-Hardware-Poll automatisch aufgezeichnet.
              </div>
            )}
          </div>

          {/* Unicast / Broadcast / Multicast Breakdown Table */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/70 dark:bg-[#171C27] border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2 pl-3.5 pr-2">Hardware-Pakettyp</th>
                  <th className="py-2 px-2 text-right">Empfangen (RX)</th>
                  <th className="py-2 pl-2 pr-3.5 text-right">Gesendet (TX)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                <tr>
                  <td className="py-2 pl-3.5 pr-2 font-sans text-slate-700 dark:text-slate-300">
                    Unicast-Pakete
                  </td>
                  <td className="py-2 px-2 text-right text-slate-900 dark:text-slate-100">
                    {formatCompactCount(telemetry.rxUnicast)}
                  </td>
                  <td className="py-2 pl-2 pr-3.5 text-right text-slate-900 dark:text-slate-100">
                    {formatCompactCount(telemetry.txUnicast)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3.5 pr-2 font-sans text-slate-700 dark:text-slate-300">
                    Broadcast-Pakete
                  </td>
                  <td className="py-2 px-2 text-right text-slate-700 dark:text-slate-300">
                    {formatCompactCount(telemetry.rxBroadcast)}
                  </td>
                  <td className="py-2 pl-2 pr-3.5 text-right text-slate-700 dark:text-slate-300">
                    {formatCompactCount(telemetry.txBroadcast)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pl-3.5 pr-2 font-sans text-slate-700 dark:text-slate-300">
                    Multicast-Pakete
                  </td>
                  <td className="py-2 px-2 text-right text-slate-700 dark:text-slate-300">
                    {formatCompactCount(telemetry.rxMulticast)}
                  </td>
                  <td className="py-2 pl-2 pr-3.5 text-right text-slate-700 dark:text-slate-300">
                    {formatCompactCount(telemetry.txMulticast)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Error & Discard Counters */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800/80 text-xs">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                FCS / CRC-Fehler
              </div>
              <div
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  telemetry.fcsErrors > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-900 dark:text-white'
                }`}
              >
                {telemetry.fcsErrors.toLocaleString('de-DE')}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Rx Drops
              </div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                {telemetry.rxDrops.toLocaleString('de-DE')}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Tx Drops
              </div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                {telemetry.txDrops.toLocaleString('de-DE')}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                802.3x Pause
              </div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                {telemetry.pauseFrames.toLocaleString('de-DE')}
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Real PoE Consumption History (or SFP+ DDM Diagnostics) */}
        <section className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              {port.poeCapable ? (
                <>
                  <Zap className="w-4 h-4 text-amber-500" />
                  <span>PoE-Verbrauchshistorie (Live)</span>
                </>
              ) : (
                <>
                  <Radio className="w-4 h-4 text-sky-500" />
                  <span>PoE-Status & Transceiver-Telemetrie</span>
                </>
              )}
            </h3>

            {port.poeCapable && (
              <select
                aria-label="PoE-Modus ändern"
                value={port.poeMode}
                onChange={(e) => {
                  const nextMode = e.target.value as PoeMode;
                  onUpdatePort(sw.id, port.id, {
                    poeMode: nextMode,
                    ...(nextMode === 'off' ? { poeWatts: 0 } : {}),
                    profileId: undefined,
                  });
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="auto-on">poe-out: auto-on</option>
                <option value="forced-on">poe-out: forced-on</option>
                <option value="off">poe-out: off</option>
              </select>
            )}
          </div>

          {port.poeCapable ? (
            <>
              <div className="grid grid-cols-3 border border-slate-200 dark:border-slate-800 rounded-lg divide-x divide-slate-200 dark:divide-slate-800">
                <div className="p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Aktuell
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                    {telemetry.activeWatts.toFixed(1)} W
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 truncate">
                    {telemetry.poeStatusText}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Spannung / Strom
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                    {telemetry.poeVoltage > 0 ? `${telemetry.poeVoltage.toFixed(1)} V` : '—'}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                    {telemetry.poeCurrentMa > 0 ? `${telemetry.poeCurrentMa} mA DC` : '0 mA'}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Min / Ø / Peak
                  </div>
                  <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900 dark:text-white tabular-nums">
                    {telemetry.poeMin.toFixed(1)} / {telemetry.poeAvg.toFixed(1)} /{' '}
                    {telemetry.poeMax.toFixed(1)} W
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {telemetry.poeSeries.length} Live-Messpunkte
                  </div>
                </div>
              </div>

              {/* PoE Consumption Area Chart */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                  <span>Leistungsaufnahme in Watt (W)</span>
                  <span className="font-mono tabular-nums">
                    /rest/interface/ethernet/poe/monitor
                  </span>
                </div>
                {hasPoeSeries ? (
                  <svg
                    viewBox={`0 0 ${chartW} ${chartH}`}
                    className="w-full h-[136px]"
                    role="img"
                    aria-label="PoE Leistungsaufnahme Verlauf in Watt"
                  >
                    <defs>
                      <linearGradient id="poeAreaGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.28" />
                        <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.02" />
                      </linearGradient>
                    </defs>
                    {[0, 0.5, 1].map((f) => {
                      const y = padT + plotH * (1 - f);
                      return (
                        <g key={f}>
                          <line
                            x1={padL}
                            x2={chartW - padR}
                            y1={y}
                            y2={y}
                            className="stroke-slate-200 dark:stroke-slate-800"
                            strokeWidth="1"
                            strokeDasharray={f === 0 ? undefined : '3 3'}
                          />
                          <text
                            x={padL - 6}
                            y={y + 3}
                            textAnchor="end"
                            className="fill-slate-400 text-[9px] font-mono"
                          >
                            {(maxPoeW * f).toFixed(1)}W
                          </text>
                        </g>
                      );
                    })}
                    <path d={poeAreaPath} fill="url(#poeAreaGrad)" />
                    <path
                      d={poeLinePath}
                      fill="none"
                      stroke="#F59E0B"
                      strokeWidth="2"
                      strokeLinejoin="round"
                    />
                    {telemetry.poeSeries.map((d, i) =>
                      i === 0 ||
                      i === telemetry.poeSeries.length - 1 ||
                      i % Math.max(1, Math.floor(telemetry.poeSeries.length / 4)) === 0 ? (
                        <text
                          key={`${d.label}-${i}`}
                          x={poeX(i)}
                          y={chartH - 5}
                          textAnchor="middle"
                          className="fill-slate-400 text-[9px] font-mono"
                        >
                          {d.label}
                        </text>
                      ) : null
                    )}
                  </svg>
                ) : (
                  <div className="h-[110px] flex items-center justify-center text-center text-xs text-slate-500 dark:text-slate-400 px-4">
                    PoE-Verlaufsdaten werden mit jedem Live-Hardware-Poll automatisch aufgezeichnet.
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2.5 text-xs">
              <p className="text-slate-500 dark:text-slate-400">
                Dieser Port ({port.media.toUpperCase()}) unterstützt hardwareseitig kein PoE-Out.
              </p>
              {port.sfpModule && (
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-3 gap-3 font-mono tabular-nums">
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">
                      Optisches Modul
                    </div>
                    <div className="text-slate-900 dark:text-white font-medium mt-0.5">
                      {port.sfpModule}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">
                      DDM TX / RX Pegel
                    </div>
                    <div className="text-sky-600 dark:text-sky-400 font-medium mt-0.5">
                      {port.sfpTxDbm !== undefined ? `${port.sfpTxDbm} dBm` : '—'} /{' '}
                      {port.sfpRxDbm !== undefined ? `${port.sfpRxDbm} dBm` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">
                      SFP-Temperatur
                    </div>
                    <div className="text-slate-900 dark:text-white font-medium mt-0.5">
                      {port.sfpTempC !== undefined ? `${port.sfpTempC} °C` : '—'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
