import React, { useMemo, useState } from 'react';
import { BarChart3, CheckSquare, Power, Zap, X } from 'lucide-react';
import {
  MikroTikSwitch,
  PoeMode,
  PortProfile,
  SwitchPort,
  VlanNetwork,
} from '../types/cluster';
import { SwitchFaceplate } from './SwitchFaceplate';
import { PortDetailPanel } from './PortDetailPanel';
import { calcSwitchPoeDraw } from '../utils/routerosGenerator';

interface PortManagerViewProps {
  switches: MikroTikSwitch[];
  vlans: VlanNetwork[];
  profiles: PortProfile[];
  onUpdatePort: (
    switchId: string,
    portId: string,
    patch: Partial<SwitchPort>
  ) => void;
  onPowerCyclePort: (switchId: string, portId: string) => void;
  onResetPortCounters: (switchId: string, portName: string) => void;
  onBatchUpdatePorts: (
    selections: { switchId: string; portId: string }[],
    patch: Partial<SwitchPort>
  ) => void;
  onBatchApplyProfile: (
    selections: { switchId: string; portId: string }[],
    profileId: string
  ) => void;
  onSelectSwitch: (switchId: string) => void;
  onOpenAdoptModal: () => void;
}

export const PortManagerView: React.FC<PortManagerViewProps> = ({
  switches,
  vlans,
  profiles,
  onUpdatePort,
  onPowerCyclePort,
  onResetPortCounters,
  onBatchUpdatePorts,
  onBatchApplyProfile,
  onSelectSwitch,
  onOpenAdoptModal,
}) => {
  const [selectedPorts, setSelectedPorts] = useState<
    { switchId: string; portId: string; portName: string; switchName: string }[]
  >([]);
  const [inspectedTarget, setInspectedTarget] = useState<{
    switchId: string;
    portId: string;
  } | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [vlanFilter, setVlanFilter] = useState<number | 'all'>('all');

  const [batchProfileId, setBatchProfileId] = useState('');
  const [batchNativeVlan, setBatchNativeVlan] = useState<string>('');
  const [batchPoeMode, setBatchPoeMode] = useState<string>('');

  const inspectedPair = useMemo(() => {
    if (!inspectedTarget) return null;
    const sw = switches.find((s) => s.id === inspectedTarget.switchId);
    const port = sw?.ports.find((p) => p.id === inspectedTarget.portId);
    if (!sw || !port) return null;
    return { sw, port };
  }, [switches, inspectedTarget]);

  const selectedPortIdSet = useMemo(() => {
    const ids = new Set(selectedPorts.map((s) => s.portId));
    if (inspectedPair) ids.add(inspectedPair.port.id);
    return Array.from(ids);
  }, [selectedPorts, inspectedPair]);

  const handlePortClick = (
    sw: MikroTikSwitch,
    port: SwitchPort,
    modifierHeld: boolean
  ) => {
    const isMulti = multiSelectMode || modifierHeld;
    if (!isMulti) {
      setInspectedTarget({ switchId: sw.id, portId: port.id });
      return;
    }

    setSelectedPorts((prev) => {
      const exists = prev.some((p) => p.portId === port.id);
      if (exists) {
        return prev.filter((p) => p.portId !== port.id);
      }
      return [
        ...prev,
        {
          switchId: sw.id,
          portId: port.id,
          portName: port.name,
          switchName: sw.name,
        },
      ];
    });
  };

  const applyBatchChanges = () => {
    if (selectedPorts.length === 0) return;
    const targets = selectedPorts.map(({ switchId, portId }) => ({ switchId, portId }));

    if (batchProfileId) {
      onBatchApplyProfile(targets, batchProfileId);
      setBatchProfileId('');
    } else {
      const patch: Partial<SwitchPort> = {};
      if (batchNativeVlan) {
        patch.nativeVlan = Number(batchNativeVlan);
        patch.profileId = undefined;
      }
      if (batchPoeMode) {
        patch.poeMode = batchPoeMode as PoeMode;
        if (batchPoeMode === 'off') patch.poeWatts = 0;
        patch.profileId = undefined;
      }
      if (Object.keys(patch).length > 0) {
        onBatchUpdatePorts(targets, patch);
      }
      setBatchNativeVlan('');
      setBatchPoeMode('');
    }
  };

  const toggleBatchEnabled = (enabled: boolean) => {
    if (selectedPorts.length === 0) return;
    onBatchUpdatePorts(
      selectedPorts.map(({ switchId, portId }) => ({ switchId, portId })),
      { enabled, linkUp: enabled ? undefined : false }
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <div className="text-xs">
            <span className="font-display font-semibold text-slate-900 dark:text-white">
              Cluster Port-Matrix
            </span>
            <span className="mx-2 text-slate-400">·</span>
            <span className="text-slate-500 dark:text-slate-400">
              {multiSelectMode
                ? 'Wählen Sie Ports über mehrere Switche hinweg zur Massen-Konfiguration aus.'
                : 'Klicken Sie auf einen Port für Rx/Tx-Paketstatistiken & PoE-Verbrauchshistorie.'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
            <button
              type="button"
              onClick={() => setMultiSelectMode(false)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                !multiSelectMode
                  ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Detailansicht
            </button>
            <button
              type="button"
              onClick={() => {
                setMultiSelectMode(true);
                setInspectedTarget(null);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                multiSelectMode
                  ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Mehrfachauswahl
            </button>
          </div>

          <select
            aria-label="Nach VLAN filtern"
            value={vlanFilter}
            onChange={(e) =>
              setVlanFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
          >
            <option value="all">Alle VLANs anzeigen</option>
            {vlans.map((v) => (
              <option key={v.id} value={v.vlanId}>
                Filter: VLAN {v.vlanId} ({v.name})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Batch Configuration Bar when ports are selected */}
      {selectedPorts.length > 0 && (
        <div className="sticky top-3 z-20 bg-white dark:bg-[#161C28] border border-[#006FFF]/60 rounded-xl px-5 py-3.5 shadow-lg flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <CheckSquare className="w-4 h-4 text-[#006FFF] shrink-0" />
            <div className="text-xs">
              <span className="font-semibold text-slate-900 dark:text-white tabular-nums">
                {selectedPorts.length} {selectedPorts.length === 1 ? 'Port' : 'Ports'} ausgewählt
              </span>
              <span className="ml-2 text-slate-500 dark:text-slate-400 font-mono">
                {selectedPorts
                  .slice(0, 3)
                  .map((p) => p.portName)
                  .join(', ')}
                {selectedPorts.length > 3 ? ` +${selectedPorts.length - 3}` : ''}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Port-Profil zuweisen"
              value={batchProfileId}
              onChange={(e) => setBatchProfileId(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1F2736] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
            >
              <option value="">Port-Profil wählen...</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Native VLAN setzen"
              value={batchNativeVlan}
              disabled={Boolean(batchProfileId)}
              onChange={(e) => setBatchNativeVlan(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1F2736] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
            >
              <option value="">Native VLAN...</option>
              {vlans.map((v) => (
                <option key={v.id} value={v.vlanId}>
                  PVID {v.vlanId} ({v.name})
                </option>
              ))}
            </select>

            <select
              aria-label="PoE Modus setzen"
              value={batchPoeMode}
              disabled={Boolean(batchProfileId)}
              onChange={(e) => setBatchPoeMode(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1F2736] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
            >
              <option value="">PoE-Modus...</option>
              <option value="auto-on">PoE Auto</option>
              <option value="forced-on">PoE Erzwungen</option>
              <option value="off">PoE Aus</option>
            </select>

            <button
              type="button"
              onClick={applyBatchChanges}
              disabled={!batchProfileId && !batchNativeVlan && !batchPoeMode}
              className="px-3.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap transition-colors"
            >
              Anwenden
            </button>

            <button
              type="button"
              onClick={() => toggleBatchEnabled(true)}
              title="Ausgewählte Ports aktivieren"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors"
            >
              <Power className="w-3.5 h-3.5" />
              <span>Ein</span>
            </button>

            <button
              type="button"
              onClick={() => toggleBatchEnabled(false)}
              title="Ausgewählte Ports deaktivieren"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
            >
              <Power className="w-3.5 h-3.5" />
              <span>Aus</span>
            </button>

            {selectedPorts.length === 1 && (
              <button
                type="button"
                onClick={() =>
                  setInspectedTarget({
                    switchId: selectedPorts[0].switchId,
                    portId: selectedPorts[0].portId,
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-[#006FFF] hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Port-Details</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedPorts([])}
              aria-label="Auswahl aufheben"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Switch Rack Stack */}
      <div className="space-y-4">
        {switches.length === 0 ? (
          <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-3">
            <div className="text-sm font-semibold text-slate-900 dark:text-white">
              Keine MikroTik Switche verbunden
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Verbinden Sie einen physischen MikroTik Switch per RouterOS v7 REST API, um Ports, VLANs und PoE zentral zu verwalten.
            </p>
            <button
              type="button"
              onClick={onOpenAdoptModal}
              className="px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
            >
              Switch verbinden & adoptieren
            </button>
          </div>
        ) : (
        switches.map((sw) => {
          const matchingPorts =
            vlanFilter === 'all'
              ? sw.ports
              : sw.ports.filter(
                  (p) =>
                    p.nativeVlan === vlanFilter || p.taggedVlans.includes(vlanFilter)
                );
          const activeCount = sw.ports.filter((p) => p.enabled && p.linkUp).length;
          const poeDraw = calcSwitchPoeDraw(sw);

          return (
            <section
              key={sw.id}
              className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectSwitch(sw.id)}
                    className="font-display text-sm font-bold text-slate-900 dark:text-white hover:text-[#006FFF] transition-colors"
                  >
                    {sw.name}
                  </button>
                  <span className="text-xs text-slate-400">·</span>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {sw.model}
                  </span>
                  <span className="text-xs text-slate-400">·</span>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {sw.ip}
                  </span>
                </div>

                <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  <span>
                    Aktiv: {activeCount}/{sw.ports.length}
                  </span>
                  {sw.poeBudgetWatts > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                      <Zap className="w-3.5 h-3.5" />
                      {poeDraw.toFixed(1)} / {sw.poeBudgetWatts} W
                    </span>
                  )}
                  {vlanFilter !== 'all' && (
                    <span className="text-[#006FFF]">
                      {matchingPorts.length} Ports in VLAN {vlanFilter}
                    </span>
                  )}
                </div>
              </div>

              <SwitchFaceplate
                sw={sw}
                selectedPortIds={selectedPortIdSet}
                onPortClick={(port, mod) => handlePortClick(sw, port, mod)}
              />
            </section>
          );
        }))}
      </div>

      {/* Port Detail Slide-Over Panel */}
      {inspectedPair && (
        <>
          <div
            onClick={() => setInspectedTarget(null)}
            className="fixed inset-0 z-30 bg-slate-950/20 dark:bg-slate-950/45"
            aria-hidden="true"
          />
          <PortDetailPanel
            sw={inspectedPair.sw}
            port={inspectedPair.port}
            onClose={() => setInspectedTarget(null)}
            onUpdatePort={onUpdatePort}
            onPowerCyclePort={onPowerCyclePort}
            onResetPortCounters={onResetPortCounters}
            onOpenSwitchInspector={onSelectSwitch}
          />
        </>
      )}
    </div>
  );
};
