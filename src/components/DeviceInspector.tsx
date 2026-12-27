import React, { useMemo, useState } from 'react';
import {
  X,
  RefreshCw,
  ArrowUpCircle,
  Copy,
  Check,
  Download,
  Zap,
  Power,
  Trash2,
} from 'lucide-react';
import {
  MikroTikSwitch,
  PortProfile,
  PoeMode,
  SwitchPort,
  SwitchRole,
  VlanNetwork,
} from '../types/cluster';
import { SwitchFaceplate } from './SwitchFaceplate';
import {
  calcSwitchPoeDraw,
  calcSwitchThroughputMbps,
  downloadTextFile,
  formatUptime,
  generateSwitchRouterOsScript,
} from '../utils/routerosGenerator';

interface DeviceInspectorProps {
  sw: MikroTikSwitch;
  vlans: VlanNetwork[];
  profiles: PortProfile[];
  onClose: () => void;
  onUpdateSwitch: (switchId: string, patch: Partial<MikroTikSwitch>) => void;
  onUpdatePort: (switchId: string, portId: string, patch: Partial<SwitchPort>) => void;
  onApplyProfileToPort: (switchId: string, portId: string, profileId: string) => void;
  onPowerCyclePort: (switchId: string, portId: string) => void;
  onAdoptSwitch: (switchId: string) => void;
  onUpgradeFirmware: (switchId: string) => void;
  onRebootSwitch: (switchId: string) => void;
  onDeleteSwitch: (switchId: string) => void;
}

type InspectorTab = 'overview' | 'ports' | 'settings' | 'cli';

const ROLES: SwitchRole[] = [
  'Core Master',
  'Core Backup',
  'Distribution',
  'Access',
  'Edge',
];

export const DeviceInspector: React.FC<DeviceInspectorProps> = ({
  sw,
  vlans,
  profiles,
  onClose,
  onUpdateSwitch,
  onUpdatePort,
  onApplyProfileToPort,
  onPowerCyclePort,
  onAdoptSwitch,
  onUpgradeFirmware,
  onRebootSwitch,
  onDeleteSwitch,
}) => {
  const [tab, setTab] = useState<InspectorTab>('overview');
  const [selectedPortId, setSelectedPortId] = useState<string>(sw.ports[0]?.id ?? '');
  const [copied, setCopied] = useState(false);

  const selectedPort =
    sw.ports.find((p) => p.id === selectedPortId) ?? sw.ports[0] ?? null;

  const poeDraw = calcSwitchPoeDraw(sw);
  const poePct =
    sw.poeBudgetWatts > 0 ? Math.min(100, Math.round((poeDraw / sw.poeBudgetWatts) * 100)) : 0;
  const throughput = calcSwitchThroughputMbps(sw);
  const activePortsCount = sw.ports.filter((p) => p.enabled && p.linkUp).length;
  const hasUpdate = sw.firmware !== sw.latestFirmware && sw.status !== 'upgrading';

  const cliScript = useMemo(() => generateSwitchRouterOsScript(sw, vlans), [sw, vlans]);

  const handleCopyCli = () => {
    navigator.clipboard?.writeText(cliScript);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handlePortSelectFromFaceplate = (port: SwitchPort) => {
    setSelectedPortId(port.id);
    if (tab === 'overview') {
      setTab('ports');
    }
  };

  const toggleTaggedVlan = (port: SwitchPort, vlanId: number) => {
    if (port.nativeVlan === vlanId) return;
    const exists = port.taggedVlans.includes(vlanId);
    const next = exists
      ? port.taggedVlans.filter((v) => v !== vlanId)
      : [...port.taggedVlans, vlanId].sort((a, b) => a - b);
    onUpdatePort(sw.id, port.id, { taggedVlans: next, profileId: undefined });
  };

  return (
    <div className="fixed inset-y-0 right-0 z-40 w-full max-w-[540px] bg-white dark:bg-[#131720] border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
      {/* Drawer Header */}
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white truncate">
              {sw.name}
            </h2>
            {sw.configDirty && (
              <span className="text-xs font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
                · Unsynchronisiert
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>{sw.model}</span>
            <span aria-hidden="true">·</span>
            <span>{sw.ip}</span>
            <span aria-hidden="true">·</span>
            <span>RouterOS {sw.firmware}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Inspektor schließen"
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Pending Adoption / Upgrade Banner */}
      {sw.status === 'pending' && (
        <div className="px-6 py-3 bg-[#006FFF]/8 dark:bg-[#006FFF]/15 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-800 dark:text-slate-200">
            Dieser MikroTik Switch wurde im Netzwerk erkannt und wartet auf Übernahme.
          </span>
          <button
            type="button"
            onClick={() => onAdoptSwitch(sw.id)}
            className="px-3.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            Jetzt adoptieren
          </button>
        </div>
      )}

      {sw.status === 'upgrading' && (
        <div className="px-6 py-3 bg-sky-50 dark:bg-sky-950/40 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-medium text-sky-800 dark:text-sky-200">
              {sw.upgradeStage ?? 'RouterOS Update läuft...'}
            </span>
            <span className="font-mono tabular-nums text-sky-700 dark:text-sky-300">
              {sw.upgradeProgress ?? 0}%
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-sky-200 dark:bg-sky-900 overflow-hidden">
            <div
              className="h-full bg-[#006FFF] transition-all duration-300"
              style={{ width: `${sw.upgradeProgress ?? 0}%` }}
            />
          </div>
        </div>
      )}

      {/* Segmented Tabs */}
      <div className="px-6 pt-3 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
          {(
            [
              { id: 'overview', label: 'Übersicht' },
              { id: 'ports', label: `Ports (${activePortsCount}/${sw.ports.length})` },
              { id: 'settings', label: 'Einstellungen' },
              { id: 'cli', label: 'RouterOS (.rsc)' },
            ] as { id: InspectorTab; label: string }[]
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                tab === t.id
                  ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Body Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
        {tab === 'overview' && (
          <>
            {/* Interactive Frontplate */}
            <div>
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2.5">
                Physische Port-Matrix
              </h3>
              <SwitchFaceplate
                sw={sw}
                selectedPortIds={selectedPort ? [selectedPort.id] : []}
                onPortClick={handlePortSelectFromFaceplate}
                compact
              />
            </div>

            {/* Hardware Telemetry Grid */}
            <div className="grid grid-cols-2 gap-x-6 gap-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">CPU-Auslastung</div>
                <div className="mt-1 flex items-baseline justify-between font-mono text-sm font-semibold tabular-nums">
                  <span>{sw.cpuLoad}%</span>
                  <span className="text-[11px] font-normal text-slate-500">HW-Offload aktiv</span>
                </div>
                <div className="mt-1.5 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      sw.cpuLoad > 70 ? 'bg-rose-500' : 'bg-[#006FFF]'
                    }`}
                    style={{ width: `${sw.cpuLoad}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Arbeitsspeicher</div>
                <div className="mt-1 flex items-baseline justify-between font-mono text-sm font-semibold tabular-nums">
                  <span>{sw.ramUsedPct}%</span>
                  <span className="text-[11px] font-normal text-slate-500">512 MB DDR3</span>
                </div>
                <div className="mt-1.5 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-slate-700 dark:bg-slate-300"
                    style={{ width: `${sw.ramUsedPct}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Temperatur / Lüfter</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                  <span className={sw.tempC >= 55 ? 'text-amber-600 dark:text-amber-400' : ''}>
                    {sw.tempC} °C
                  </span>
                  <span className="text-slate-400 font-normal"> · </span>
                  <span className="text-xs font-normal text-slate-600 dark:text-slate-300">
                    {sw.fanRpm > 0 ? `${sw.fanRpm.toLocaleString('de-DE')} U/min` : 'Passiv gekühlt'}
                  </span>
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Gesamtdurchsatz</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                  {(throughput.rx / 1000).toFixed(2)} / {(throughput.tx / 1000).toFixed(2)} Gbit/s
                </div>
              </div>
            </div>

            {/* PoE Budget if applicable */}
            {sw.poeBudgetWatts > 0 && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    PoE-Leistungsbudget
                  </span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {poeDraw.toFixed(1)} W / {sw.poeBudgetWatts} W ({poePct}%)
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      poePct > 80 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${poePct}%` }}
                  />
                </div>
              </div>
            )}

            {/* Metadata Key-Value List */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Cluster-Rolle</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {sw.role}
                  {sw.isRootBridge ? ' · RSTP Root Bridge' : ''}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">MAC-Adresse</span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {sw.mac}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Seriennummer</span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {sw.serial}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Betriebszeit</span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatUptime(sw.uptimeSeconds)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">RSTP Bridge Priority</span>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {sw.rstpPriority} (0x{sw.rstpPriority.toString(16)})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Standort / Rack</span>
                <span className="text-slate-900 dark:text-slate-100">{sw.locationRack}</span>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2.5">
              {hasUpdate && (
                <button
                  type="button"
                  onClick={() => onUpgradeFirmware(sw.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5" />
                  <span>Auf RouterOS {sw.latestFirmware} aktualisieren</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onRebootSwitch(sw.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Neustarten</span>
              </button>
            </div>
          </>
        )}

        {tab === 'ports' && (
          <div className="space-y-5">
            <SwitchFaceplate
              sw={sw}
              selectedPortIds={selectedPort ? [selectedPort.id] : []}
              onPortClick={(p) => setSelectedPortId(p.id)}
              compact
            />

            {selectedPort && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {selectedPort.name}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {selectedPort.media.toUpperCase()} · Max {selectedPort.maxSpeed}
                      {selectedPort.connectedDevice
                        ? ` · Verbunden: ${selectedPort.connectedDevice}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdatePort(sw.id, selectedPort.id, {
                        enabled: !selectedPort.enabled,
                        linkUp: !selectedPort.enabled ? selectedPort.linkUp : false,
                      })
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      selectedPort.enabled
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{selectedPort.enabled ? 'Aktiviert' : 'Deaktiviert'}</span>
                  </button>
                </div>

                {/* Port Label */}
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Port-Bezeichnung (Comment)
                  </label>
                  <input
                    type="text"
                    value={selectedPort.label}
                    onChange={(e) =>
                      onUpdatePort(sw.id, selectedPort.id, { label: e.target.value })
                    }
                    placeholder="z.B. Uplink Core-01 oder AP-OG1"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                </div>

                {/* Quick Apply Port Profile */}
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Port-Profil anwenden
                  </label>
                  <select
                    value={selectedPort.profileId ?? ''}
                    onChange={(e) => {
                      if (e.target.value) {
                        onApplyProfileToPort(sw.id, selectedPort.id, e.target.value);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  >
                    <option value="">Benutzerdefiniert</option>
                    {profiles.map((prof) => (
                      <option key={prof.id} value={prof.id}>
                        {prof.name} (PVID {prof.nativeVlan})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Native VLAN */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Native VLAN (PVID)
                    </label>
                    <select
                      value={selectedPort.nativeVlan}
                      onChange={(e) => {
                        const nextPvid = Number(e.target.value);
                        onUpdatePort(sw.id, selectedPort.id, {
                          nativeVlan: nextPvid,
                          taggedVlans: selectedPort.taggedVlans.filter((v) => v !== nextPvid),
                          profileId: undefined,
                        });
                      }}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                    >
                      {vlans.map((v) => (
                        <option key={v.id} value={v.vlanId}>
                          VLAN {v.vlanId} — {v.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* PoE Mode */}
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      PoE-Ausgang
                    </label>
                    <select
                      disabled={!selectedPort.poeCapable}
                      value={selectedPort.poeMode}
                      onChange={(e) =>
                        onUpdatePort(sw.id, selectedPort.id, {
                          poeMode: e.target.value as PoeMode,
                          poeWatts:
                            e.target.value === 'off'
                              ? 0
                              : selectedPort.poeWatts || (selectedPort.linkUp ? 6.5 : 0),
                          profileId: undefined,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                    >
                      <option value="off">Aus (off)</option>
                      <option value="auto-on">Automatisch (auto-on)</option>
                      <option value="forced-on">Erzwungen (forced-on)</option>
                    </select>
                  </div>
                </div>

                {/* Tagged VLANs Multi-Toggle */}
                <div>
                  <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                    Tagged VLANs (802.1Q Trunk)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {vlans.map((v) => {
                      const isNative = selectedPort.nativeVlan === v.vlanId;
                      const isTagged = selectedPort.taggedVlans.includes(v.vlanId);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          disabled={isNative}
                          onClick={() => toggleTaggedVlan(selectedPort, v.vlanId)}
                          className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors ${
                            isNative
                              ? 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                              : isTagged
                                ? 'border-[#006FFF] bg-[#006FFF]/10 text-[#006FFF] dark:text-[#4DA1FF]'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400'
                          }`}
                        >
                          {v.vlanId} {v.name}
                          {isNative ? ' (PVID)' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Advanced toggles + Power Cycle */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedPort.stpEdge}
                        onChange={(e) =>
                          onUpdatePort(sw.id, selectedPort.id, {
                            stpEdge: e.target.checked,
                            profileId: undefined,
                          })
                        }
                        className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
                      />
                      STP Edge-Port
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedPort.isolation}
                        onChange={(e) =>
                          onUpdatePort(sw.id, selectedPort.id, {
                            isolation: e.target.checked,
                            profileId: undefined,
                          })
                        }
                        className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
                      />
                      Port-Isolation
                    </label>
                  </div>

                  {selectedPort.poeCapable && selectedPort.poeMode !== 'off' && (
                    <button
                      type="button"
                      onClick={() => onPowerCyclePort(sw.id, selectedPort.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-xs font-medium transition-colors"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>PoE Power-Cycle</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'settings' && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                System-Identität (Hostname)
              </label>
              <input
                type="text"
                value={sw.name}
                onChange={(e) => onUpdateSwitch(sw.id, { name: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Management IP (VLAN 10)
                </label>
                <input
                  type="text"
                  value={sw.ip}
                  onChange={(e) => onUpdateSwitch(sw.id, { ip: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Cluster-Rolle
                </label>
                <select
                  value={sw.role}
                  onChange={(e) =>
                    onUpdateSwitch(sw.id, { role: e.target.value as SwitchRole })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  RSTP Bridge Priority
                </label>
                <select
                  value={sw.rstpPriority}
                  onChange={(e) =>
                    onUpdateSwitch(sw.id, {
                      rstpPriority: Number(e.target.value),
                      isRootBridge: Number(e.target.value) === 4096,
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                >
                  <option value={4096}>4096 (0x1000 — Root Primary)</option>
                  <option value={8192}>8192 (0x2000 — Root Secondary)</option>
                  <option value={16384}>16384 (0x4000 — Distribution)</option>
                  <option value={32768}>32768 (0x8000 — Standard)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Rack / Einbauort
                </label>
                <input
                  type="text"
                  value={sw.locationRack}
                  onChange={(e) =>
                    onUpdateSwitch(sw.id, { locationRack: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>
            </div>

            <div className="pt-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sw.restApiEnabled}
                  onChange={(e) =>
                    onUpdateSwitch(sw.id, { restApiEnabled: e.target.checked })
                  }
                  className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
                />
                RouterOS v7 REST API (HTTPS / www-ssl) aktivieren
              </label>
            </div>

            <div className="pt-5 mt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Gerät aus der Cluster-Verwaltung entfernen
              </div>
              <button
                type="button"
                onClick={() => {
                  onDeleteSwitch(sw.id);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Entfernen</span>
              </button>
            </div>
          </div>
        )}

        {tab === 'cli' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Live generiertes RouterOS v7 Konfigurationsskript für {sw.name}.
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyCli}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Kopiert' : 'Kopieren'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(`${sw.name.toLowerCase()}.rsc`, cliScript)
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>.rsc laden</span>
                </button>
              </div>
            </div>

            <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11px] leading-relaxed font-mono overflow-x-auto border border-slate-800">
              {cliScript}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
