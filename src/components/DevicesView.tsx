import React, { useMemo, useState } from 'react';
import { Search, ArrowUpCircle, PlusCircle, ChevronRight } from 'lucide-react';
import { MikroTikSwitch, SwitchStatus } from '../types/cluster';
import {
  calcSwitchPoeDraw,
  calcSwitchThroughputMbps,
  formatUptime,
} from '../utils/routerosGenerator';

interface DevicesViewProps {
  switches: MikroTikSwitch[];
  selectedSwitchId: string | null;
  onSelectSwitch: (switchId: string) => void;
  onAdoptSwitch: (switchId: string) => void;
  onUpgradeFirmware: (switchId: string) => void;
  onBulkUpgradeFirmware: () => void;
  onOpenAdoptModal: () => void;
}

type StatusFilter = 'all' | 'online' | 'pending' | 'warning';

function getStatusDisplay(status: SwitchStatus): { label: string; colorClass: string } {
  switch (status) {
    case 'online':
      return { label: 'Online', colorClass: 'text-emerald-600 dark:text-emerald-400' };
    case 'pending':
      return { label: 'Übernahme bereit', colorClass: 'text-[#006FFF] dark:text-[#4DA1FF]' };
    case 'adopting':
      return { label: 'Provisionierung...', colorClass: 'text-[#006FFF] dark:text-[#4DA1FF]' };
    case 'upgrading':
      return { label: 'Update läuft...', colorClass: 'text-sky-600 dark:text-sky-400' };
    case 'warning':
      return { label: 'Temperaturwarnung', colorClass: 'text-amber-600 dark:text-amber-400' };
    case 'offline':
      return { label: 'Offline', colorClass: 'text-rose-600 dark:text-rose-400' };
  }
}

export const DevicesView: React.FC<DevicesViewProps> = ({
  switches,
  selectedSwitchId,
  onSelectSwitch,
  onAdoptSwitch,
  onUpgradeFirmware,
  onBulkUpgradeFirmware,
  onOpenAdoptModal,
}) => {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const updatableCount = switches.filter(
    (s) => s.firmware !== s.latestFirmware && s.status !== 'pending' && s.status !== 'upgrading'
  ).length;

  const filtered = useMemo(() => {
    return switches.filter((sw) => {
      if (statusFilter === 'online' && sw.status !== 'online' && sw.status !== 'upgrading') {
        return false;
      }
      if (statusFilter === 'pending' && sw.status !== 'pending' && sw.status !== 'adopting') {
        return false;
      }
      if (statusFilter === 'warning' && sw.status !== 'warning') {
        return false;
      }
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        sw.name.toLowerCase().includes(q) ||
        sw.model.toLowerCase().includes(q) ||
        sw.ip.toLowerCase().includes(q) ||
        sw.mac.toLowerCase().includes(q) ||
        sw.locationRack.toLowerCase().includes(q)
      );
    });
  }, [switches, statusFilter, query]);

  return (
    <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      {/* Filter & Search Toolbar */}
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Hostname, Modell, IP oder MAC suchen..."
              className="w-64 sm:w-72 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
            />
          </div>

          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
            {(
              [
                { id: 'all', label: `Alle (${switches.length})` },
                {
                  id: 'online',
                  label: `Online (${switches.filter((s) => s.status === 'online').length})`,
                },
                {
                  id: 'pending',
                  label: `Übernahme (${switches.filter((s) => s.status === 'pending').length})`,
                },
                {
                  id: 'warning',
                  label: `Warnung (${switches.filter((s) => s.status === 'warning').length})`,
                },
              ] as { id: StatusFilter; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  statusFilter === f.id
                    ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {updatableCount > 0 && (
            <button
              type="button"
              onClick={onBulkUpgradeFirmware}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap transition-colors"
            >
              <ArrowUpCircle className="w-3.5 h-3.5 text-[#006FFF]" />
              <span>Alle Updates starten ({updatableCount})</span>
            </button>
          )}
        </div>
      </div>

      {/* High-Density UniFi Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#171C27]">
              <th className="py-2.5 pl-5 pr-3">Gerät & Modell</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3">IP-Adresse</th>
              <th className="py-2.5 px-3">RouterOS</th>
              <th className="py-2.5 px-3 text-right">Ports</th>
              <th className="py-2.5 px-3 text-right">PoE-Last</th>
              <th className="py-2.5 px-3 text-right">CPU / Temp</th>
              <th className="py-2.5 px-3 text-right">Durchsatz</th>
              <th className="py-2.5 px-3 text-right">Betriebszeit</th>
              <th className="py-2.5 pl-3 pr-5 text-right">Aktion</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={10} className="py-12 text-center text-slate-500 dark:text-slate-400">
                  <p className="mb-3">Keine MikroTik Switche entsprechen dem aktuellen Filter.</p>
                  <button
                    type="button"
                    onClick={onOpenAdoptModal}
                    className="px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                  >
                    Neuen MikroTik Switch hinzufügen
                  </button>
                </td>
              </tr>
            ) : (
              filtered.map((sw) => {
                const statusMeta = getStatusDisplay(sw.status);
                const activePorts = sw.ports.filter((p) => p.enabled && p.linkUp).length;
                const poeDraw = calcSwitchPoeDraw(sw);
                const traffic = calcSwitchThroughputMbps(sw);
                const hasUpdate =
                  sw.firmware !== sw.latestFirmware &&
                  sw.status !== 'pending' &&
                  sw.status !== 'upgrading';
                const isSelected = sw.id === selectedSwitchId;

                return (
                  <tr
                    key={sw.id}
                    onClick={() => onSelectSwitch(sw.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#006FFF]/6 dark:bg-[#006FFF]/14'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-3 pl-5 pr-3">
                      <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                        <span>{sw.name}</span>
                        {sw.configDirty && (
                          <span className="text-[11px] font-normal text-amber-600 dark:text-amber-400">
                            · geändert
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                        {sw.model} · {sw.role}
                      </div>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={`font-medium ${statusMeta.colorClass}`}>
                        {statusMeta.label}
                      </span>
                      {sw.status === 'upgrading' && (
                        <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                          {sw.upgradeProgress ?? 0}%
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      <div>{sw.ip}</div>
                      <div className="text-[10px] text-slate-400">{sw.mac}</div>
                    </td>

                    <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                      <div className="text-slate-800 dark:text-slate-200">{sw.firmware}</div>
                      {hasUpdate && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpgradeFirmware(sw.id);
                          }}
                          className="text-[11px] font-sans font-medium text-[#006FFF] hover:underline"
                        >
                          → {sw.latestFirmware} installieren
                        </button>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {activePorts} / {sw.ports.length}
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {sw.poeBudgetWatts > 0 ? `${poeDraw.toFixed(1)} W` : '—'}
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="text-slate-700 dark:text-slate-300">{sw.cpuLoad}%</span>
                      <span className="text-slate-400"> · </span>
                      <span
                        className={
                          sw.tempC >= 55
                            ? 'text-amber-600 dark:text-amber-400 font-semibold'
                            : 'text-slate-600 dark:text-slate-400'
                        }
                      >
                        {sw.tempC}°C
                      </span>
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {((traffic.rx + traffic.tx) / 1000).toFixed(2)} Gbit/s
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatUptime(sw.uptimeSeconds)}
                    </td>

                    <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                      {sw.status === 'pending' ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAdoptSwitch(sw.id);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                        >
                          <PlusCircle className="w-3.5 h-3.5" />
                          <span>Adoptieren</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectSwitch(sw.id);
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#006FFF] hover:underline"
                        >
                          <span>Konfigurieren</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
