import React, { useState } from 'react';
import { Zap, Lock, Link2, Ban } from 'lucide-react';
import { MikroTikSwitch, SwitchPort } from '../types/cluster';

interface SwitchFaceplateProps {
  sw: MikroTikSwitch;
  selectedPortIds?: string[];
  onPortClick?: (port: SwitchPort, multiSelect: boolean) => void;
  compact?: boolean;
}

function getPortColorClass(port: SwitchPort): string {
  if (!port.enabled) {
    return 'bg-slate-800/70 border-slate-700/80 text-slate-500';
  }
  if (!port.linkUp) {
    return 'bg-[#252B36] border-slate-700 text-slate-400 hover:border-slate-500';
  }
  switch (port.speed) {
    case '40G':
      return 'bg-indigo-500/20 border-indigo-400 text-indigo-200 shadow-[inset_0_0_8px_rgba(99,102,241,0.35)]';
    case '10G':
      return 'bg-sky-500/20 border-sky-400 text-sky-200 shadow-[inset_0_0_8px_rgba(14,165,233,0.35)]';
    case '2.5G':
      return 'bg-teal-500/20 border-teal-400 text-teal-200';
    case '1G':
      return 'bg-emerald-500/20 border-emerald-400 text-emerald-200 shadow-[inset_0_0_6px_rgba(16,185,129,0.3)]';
    case '100M':
      return 'bg-amber-500/20 border-amber-400 text-amber-200';
    default:
      return 'bg-[#252B36] border-slate-700 text-slate-400';
  }
}

export const SwitchFaceplate: React.FC<SwitchFaceplateProps> = ({
  sw,
  selectedPortIds = [],
  onPortClick,
  compact = false,
}) => {
  const [hoveredPort, setHoveredPort] = useState<SwitchPort | null>(null);

  const rj45Ports = sw.ports.filter((p) => p.media === 'rj45');
  const sfpPorts = sw.ports.filter((p) => p.media === 'sfp+');
  const qsfpPorts = sw.ports.filter((p) => p.media === 'qsfp+');

  // Arrange ports in classic 2-row MikroTik CRS switch matrix (odd top, even bottom)
  const renderTwoRowGrid = (ports: SwitchPort[], media: 'rj45' | 'sfp+') => {
    if (ports.length === 0) return null;
    const isSingleRow = ports.length <= 2;
    const topRow = isSingleRow ? ports : ports.filter((_, i) => i % 2 === 0);
    const bottomRow = isSingleRow ? [] : ports.filter((_, i) => i % 2 === 1);

    const renderPortCell = (port: SwitchPort, displayNum: number) => {
      const isSelected = selectedPortIds.includes(port.id);
      const isPoeActive = port.enabled && port.linkUp && port.poeWatts > 0;

      return (
        <button
          key={port.id}
          type="button"
          onMouseEnter={() => setHoveredPort(port)}
          onMouseLeave={() => setHoveredPort((curr) => (curr?.id === port.id ? null : curr))}
          onClick={(e) => onPortClick?.(port, e.metaKey || e.ctrlKey || e.shiftKey)}
          title={`${port.name}${port.label ? ` — ${port.label}` : ''}`}
          className={`relative flex flex-col items-center justify-center rounded border transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006FFF] ${
            compact ? 'h-8 w-8' : 'h-10 w-10'
          } ${getPortColorClass(port)} ${
            isSelected
              ? 'ring-2 ring-[#006FFF] ring-offset-1 ring-offset-[#181C24] scale-[1.04] z-10'
              : ''
          }`}
        >
          {/* Top corner icons: PoE / LAG / Disabled */}
          <span className="absolute top-0.5 right-0.5 flex items-center gap-0.5">
            {!port.enabled && <Ban className="w-2.5 h-2.5 text-rose-400" />}
            {isPoeActive && <Zap className="w-2.5 h-2.5 text-amber-300 fill-amber-300" />}
            {port.lagGroup && <Link2 className="w-2.5 h-2.5 text-sky-300" />}
            {port.isolation && <Lock className="w-2 h-2 text-slate-300" />}
          </span>

          {/* Port index */}
          <span className="font-mono text-[10px] font-semibold leading-none tabular-nums">
            {media === 'sfp+' ? `S${displayNum}` : displayNum}
          </span>

          {/* Speed micro-indicator */}
          <span className="font-mono text-[8px] leading-none mt-0.5 opacity-80 tabular-nums">
            {!port.enabled ? 'OFF' : port.linkUp ? port.speed : '—'}
          </span>
        </button>
      );
    };

    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          {topRow.map((p) => {
            const num = parseInt(p.name.replace(/\D/g, ''), 10) || p.index;
            return renderPortCell(p, num);
          })}
        </div>
        {bottomRow.length > 0 && (
          <div className="flex items-center gap-1.5">
            {bottomRow.map((p) => {
              const num = parseInt(p.name.replace(/\D/g, ''), 10) || p.index;
              return renderPortCell(p, num);
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full">
      {/* Realistic 1U Rack Bezel */}
      <div className="rounded-lg bg-[#181C24] border border-slate-700/80 px-4 py-3.5 text-slate-200 overflow-x-auto">
        <div className="flex items-center justify-between gap-4 mb-2.5 min-w-max">
          <div className="flex items-center gap-3 text-[11px] font-mono text-slate-400">
            <span className="text-slate-100 font-semibold tracking-tight">MikroTik</span>
            <span aria-hidden="true">·</span>
            <span>{sw.model}</span>
            <span aria-hidden="true">·</span>
            <span>{sw.locationRack}</span>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-slate-400 font-mono tabular-nums">
            <span>40G</span>
            <span className="inline-block w-2.5 h-2.5 rounded-xs bg-indigo-400/80" />
            <span>10G</span>
            <span className="inline-block w-2.5 h-2.5 rounded-xs bg-sky-400/80" />
            <span>1G</span>
            <span className="inline-block w-2.5 h-2.5 rounded-xs bg-emerald-400/80" />
            <span>100M</span>
            <span className="inline-block w-2.5 h-2.5 rounded-xs bg-amber-400/80" />
          </div>
        </div>

        <div className="flex items-center gap-4 min-w-max py-1">
          {/* Rack ear / LED cluster */}
          <div className="flex flex-col items-center justify-center pr-3 border-r border-slate-700/70 gap-1.5 shrink-0">
            <div className="w-2.5 h-2.5 rounded-full border border-slate-600 bg-slate-900" />
            <div className="flex flex-col gap-1 text-[9px] font-mono text-slate-400">
              <span className="flex items-center gap-1">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    sw.status === 'offline' ? 'bg-rose-500' : 'bg-[#006FFF]'
                  }`}
                />
                PWR
              </span>
              <span className="flex items-center gap-1">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    sw.status === 'warning'
                      ? 'bg-amber-400'
                      : sw.status === 'pending'
                        ? 'bg-slate-400'
                        : 'bg-emerald-400'
                  }`}
                />
                SYS
              </span>
            </div>
            <div className="w-2.5 h-2.5 rounded-full border border-slate-600 bg-slate-900" />
          </div>

          {/* RJ45 Bank */}
          {rj45Ports.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-mono text-slate-400">
                RJ45 {sw.poeBudgetWatts > 0 ? 'PoE+' : 'Ethernet'}
              </span>
              {renderTwoRowGrid(rj45Ports, 'rj45')}
            </div>
          )}

          {/* SFP+ Bank */}
          {sfpPorts.length > 0 && (
            <div
              className={`flex flex-col gap-1 ${
                rj45Ports.length > 0 ? 'pl-3 border-l border-slate-700/70' : ''
              }`}
            >
              <span className="text-[10px] font-mono text-slate-400">SFP+ 10G</span>
              {renderTwoRowGrid(sfpPorts, 'sfp+')}
            </div>
          )}

          {/* QSFP+ Bank */}
          {qsfpPorts.length > 0 && (
            <div className="flex flex-col gap-1 pl-3 border-l border-slate-700/70">
              <span className="text-[10px] font-mono text-slate-400">QSFP+ 40G</span>
              <div className="flex flex-col gap-1.5">
                {qsfpPorts.map((port, i) => {
                  const isSelected = selectedPortIds.includes(port.id);
                  return (
                    <button
                      key={port.id}
                      type="button"
                      onMouseEnter={() => setHoveredPort(port)}
                      onMouseLeave={() =>
                        setHoveredPort((curr) => (curr?.id === port.id ? null : curr))
                      }
                      onClick={(e) =>
                        onPortClick?.(port, e.metaKey || e.ctrlKey || e.shiftKey)
                      }
                      className={`relative flex items-center justify-between px-2.5 rounded border transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006FFF] ${
                        compact ? 'h-8 w-20' : 'h-10 w-24'
                      } ${getPortColorClass(port)} ${
                        isSelected
                          ? 'ring-2 ring-[#006FFF] ring-offset-1 ring-offset-[#181C24]'
                          : ''
                      }`}
                    >
                      <span className="font-mono text-[10px] font-semibold tabular-nums">
                        Q{i + 1}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums">
                        {!port.enabled ? 'OFF' : port.linkUp ? port.speed : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Live Hover Telemetry Readout Bar */}
      <div className="mt-2 min-h-[30px] flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-600 dark:text-slate-400">
        {hoveredPort ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {hoveredPort.name}
              </span>
              {hoveredPort.label && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-800 dark:text-slate-200">
                    {hoveredPort.label}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {!hoveredPort.enabled
                  ? 'Deaktiviert'
                  : hoveredPort.linkUp
                    ? `Link ${hoveredPort.speed}`
                    : 'Kein Link'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Native VLAN {hoveredPort.nativeVlan}
                {hoveredPort.taggedVlans.length > 0
                  ? ` · Tagged [${hoveredPort.taggedVlans.join(', ')}]`
                  : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
              {hoveredPort.poeWatts > 0 && (
                <span className="text-amber-600 dark:text-amber-400">
                  PoE {hoveredPort.poeWatts.toFixed(1)} W
                </span>
              )}
              {hoveredPort.linkUp && (
                <span>
                  RX {hoveredPort.rxMbps} / TX {hoveredPort.txMbps} Mbit/s
                </span>
              )}
              {hoveredPort.sfpModule && (
                <span className="text-sky-600 dark:text-sky-400">
                  {hoveredPort.sfpModule}
                  {hoveredPort.sfpRxDbm !== undefined
                    ? ` (${hoveredPort.sfpRxDbm} dBm · ${hoveredPort.sfpTempC}°C)`
                    : ''}
                </span>
              )}
            </div>
          </>
        ) : (
          <span className="text-slate-500 dark:text-slate-400">
            Fahren Sie über einen Port für Live-Telemetrie oder klicken Sie zum Konfigurieren.
          </span>
        )}
      </div>
    </div>
  );
};
