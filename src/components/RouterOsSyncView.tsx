import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  GitCompareArrows,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Shield,
} from 'lucide-react';
import {
  ClusterSite,
  MikroTikSwitch,
  RestApiConfig,
  SwitchLiveDiffResult,
  SwitchRollbackSnapshotSummary,
  VlanNetwork,
} from '../types/cluster';
import {
  downloadTextFile,
  generateSwitchRouterOsScript,
} from '../utils/routerosGenerator';
import { apiFetch } from '../utils/apiFetch';

interface RouterOsSyncViewProps {
  site: ClusterSite;
  switches: MikroTikSwitch[];
  vlans: VlanNetwork[];
  apiConfig: RestApiConfig;
  hardwareCredsConfigured: boolean;
  onUpdateApiConfig: (patch: Partial<RestApiConfig>) => void;
  onSaveHardwareCredentials: (username: string, password: string) => Promise<void>;
  onSyncCluster: () => void;
  onSwitchRestored?: (restored: MikroTikSwitch, snapshotId: string) => void;
  isSyncing: boolean;
}

export const RouterOsSyncView: React.FC<RouterOsSyncViewProps> = ({
  site,
  switches,
  vlans,
  apiConfig,
  hardwareCredsConfigured,
  onUpdateApiConfig,
  onSaveHardwareCredentials,
  onSyncCluster,
  onSwitchRestored,
  isSyncing,
}) => {
  const [selectedSwitchId, setSelectedSwitchId] = useState<string>(
    switches[0]?.id ?? ''
  );
  const [copied, setCopied] = useState(false);
  const [apiPassword, setApiPassword] = useState('');
  const [showApiPassword, setShowApiPassword] = useState(false);
  const [savingCreds, setSavingCreds] = useState(false);

  // Live Hardware Config-Diff & 1-Click Rollback state
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffResult, setDiffResult] = useState<SwitchLiveDiffResult | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<SwitchRollbackSnapshotSummary[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [rollbackNotice, setRollbackNotice] = useState<string | null>(null);

  const selectedSwitch =
    switches.find((s) => s.id === selectedSwitchId) ?? switches[0] ?? null;

  const dirtySwitches = switches.filter((s) => s.configDirty);

  const script = useMemo(() => {
    if (!selectedSwitch) return '# Keine Switche in diesem Cluster vorhanden.';
    return generateSwitchRouterOsScript(selectedSwitch, vlans);
  }, [selectedSwitch, vlans]);

  const loadSnapshots = useCallback(async (swId: string) => {
    setSnapshotsLoading(true);
    try {
      const res = await apiFetch(
        `/api/hardware/switches/${encodeURIComponent(swId)}/snapshots`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          snapshots?: SwitchRollbackSnapshotSummary[];
        };
        setSnapshots(Array.isArray(data.snapshots) ? data.snapshots : []);
      }
    } catch {
      // ignore offline
    } finally {
      setSnapshotsLoading(false);
    }
  }, []);

  useEffect(() => {
    setDiffResult(null);
    setDiffError(null);
    setConfirmRollbackId(null);
    setRollbackNotice(null);
    if (selectedSwitch?.id) {
      void loadSnapshots(selectedSwitch.id);
    } else {
      setSnapshots([]);
    }
  }, [selectedSwitch?.id, loadSnapshots]);

  const handleRunLiveDiff = async () => {
    if (!selectedSwitch) return;
    setDiffLoading(true);
    setDiffError(null);
    setRollbackNotice(null);
    try {
      const res = await apiFetch(
        `/api/hardware/switches/${encodeURIComponent(selectedSwitch.id)}/diff`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sw: selectedSwitch,
            vlans,
            apiConfig,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        diff?: SwitchLiveDiffResult;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.diff) {
        setDiffError(
          data?.error ?? `Live Config-Diff fehlgeschlagen (HTTP ${res.status}).`
        );
        return;
      }
      setDiffResult(data.diff);
    } catch {
      setDiffError('Controller-Backend für Live Config-Diff nicht erreichbar.');
    } finally {
      setDiffLoading(false);
    }
  };

  const handleExecuteRollback = async (snapshotId: string) => {
    if (!selectedSwitch) return;
    setRollingBackId(snapshotId);
    setDiffError(null);
    setRollbackNotice(null);
    try {
      const res = await apiFetch(
        `/api/hardware/switches/${encodeURIComponent(selectedSwitch.id)}/rollback`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            snapshotId,
            sw: selectedSwitch,
            apiConfig,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        restoredPorts?: number;
        restoredVlans?: number;
        restoredSwitch?: MikroTikSwitch;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setDiffError(
          data?.error ?? `1-Klick-Rollback fehlgeschlagen (HTTP ${res.status}).`
        );
        return;
      }
      setConfirmRollbackId(null);
      setRollbackNotice(
        `1-Klick-Rollback auf Hardware abgeschlossen (${data.restoredPorts ?? 0} Ports, ${data.restoredVlans ?? 0} VLANs wiederhergestellt).`
      );
      if (data.restoredSwitch && onSwitchRestored) {
        onSwitchRestored(data.restoredSwitch, snapshotId);
      }
      void loadSnapshots(selectedSwitch.id);
    } catch {
      setDiffError('Hardware-API für Rollback nicht erreichbar.');
    } finally {
      setRollingBackId(null);
    }
  };

  const handleCopy = () => {
    navigator.clipboard?.writeText(script);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadAll = () => {
    const bundle = switches
      .map((sw) => generateSwitchRouterOsScript(sw, vlans))
      .join('\n\n# ============================================================\n\n');
    downloadTextFile(`${site.id}-cluster-routeros-v7.rsc`, bundle);
  };

  return (
    <div className="space-y-6">
      {/* Live Hardware Config-Diff & 1-Click Rollback Panel */}
      <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <GitCompareArrows className="w-4 h-4 text-[#006FFF]" />
              Live Hardware Config-Diff &amp; 1-Klick-Rollback
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Vergleicht die aktuelle Live-Konfiguration auf dem physischen MikroTik Switch gegen den StrataFi Soll-Zustand und ermöglicht sofortiges Rollback auf gespeicherte Pre-Push-Snapshots.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Switch für Live-Diff wählen"
              value={selectedSwitch?.id ?? ''}
              onChange={(e) => setSelectedSwitchId(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
            >
              {switches.length === 0 ? (
                <option value="">Kein Switch verbunden</option>
              ) : (
                switches.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.ip}){s.configDirty ? ' *' : ''}
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              disabled={!selectedSwitch || diffLoading}
              onClick={() => void handleRunLiveDiff()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-45 text-white text-xs font-medium transition-colors"
            >
              {diffLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitCompareArrows className="w-3.5 h-3.5" />
              )}
              <span>{diffLoading ? 'Prüfe Hardware...' : 'Live Config-Diff abrufen'}</span>
            </button>
          </div>
        </div>

        {diffError && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{diffError}</span>
          </div>
        )}

        {rollbackNotice && (
          <div className="px-3.5 py-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{rollbackNotice}</span>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          {/* Diff Results Table */}
          <div className="xl:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-[#171C27] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">
                Abweichungen (Live RouterOS vs. StrataFi Soll)
              </span>
              {diffResult && (
                <span
                  className={`font-mono text-[11px] font-medium ${
                    diffResult.inSync
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {diffResult.inSync
                    ? `Synchron (${diffResult.durationMs}ms)`
                    : `${diffResult.totalChanges} Änderung(en) erkannt (${diffResult.durationMs}ms)`}
                </span>
              )}
            </div>

            {!diffResult ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Klicke auf „Live Config-Diff abrufen“, um Identität, Bridge-RSTP, Port-PVIDs/Labels und Bridge-VLAN-Tabellen direkt vom Switch zu vergleichen.
              </div>
            ) : diffResult.inSync ? (
              <div className="p-6 text-center text-xs text-emerald-600 dark:text-emerald-400 flex items-center justify-center gap-2">
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  Hardware-Konfiguration auf {diffResult.switchName} ({diffResult.switchIp}) entspricht exakt dem StrataFi Soll-Stand.
                </span>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#1A202D] text-[11px] text-slate-500">
                      <th className="py-2 px-3">Bereich</th>
                      <th className="py-2 px-3">Objekt / Feld</th>
                      <th className="py-2 px-3">Live auf Hardware</th>
                      <th className="py-2 px-3">Soll (StrataFi)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono text-[11px]">
                    {diffResult.entries.map((entry, idx) => (
                      <tr key={`${entry.section}-${entry.item}-${entry.field}-${idx}`}>
                        <td className="py-2 px-3 uppercase text-slate-500 whitespace-nowrap">
                          {entry.section}
                        </td>
                        <td className="py-2 px-3 text-slate-900 dark:text-white whitespace-nowrap">
                          {entry.item} · <span className="text-slate-500">{entry.field}</span>
                        </td>
                        <td className="py-2 px-3 text-rose-600 dark:text-rose-400">
                          - {entry.liveValue}
                        </td>
                        <td className="py-2 px-3 text-emerald-600 dark:text-emerald-400">
                          + {entry.desiredValue}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 1-Click Rollback Snapshots */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col">
            <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-[#171C27] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-[#006FFF]" />
                Pre-Push Snapshots ({snapshots.length})
              </span>
              {snapshotsLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
            </div>

            {snapshots.length === 0 ? (
              <div className="p-5 text-xs text-slate-500 dark:text-slate-400 text-center">
                Vor jedem Cluster-Sync wird automatisch ein Rollback-Snapshot auf dem Controller gesichert.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80 max-h-72 overflow-y-auto">
                {snapshots.map((snap) => {
                  const isConfirming = confirmRollbackId === snap.snapshotId;
                  const isBusy = rollingBackId === snap.snapshotId;
                  return (
                    <div key={snap.snapshotId} className="p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-900 dark:text-white truncate">
                          {snap.reason}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                          {new Date(snap.createdAt).toLocaleString('de-DE', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-500">
                          {snap.portsCount} Ports · {snap.vlansCount} VLANs
                        </span>

                        {isConfirming ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleExecuteRollback(snap.snapshotId)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium"
                            >
                              {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>Jetzt anwenden</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRollbackId(null)}
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300"
                            >
                              Abbrechen
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRollbackId(snap.snapshotId)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                          >
                            <RotateCcw className="w-3 h-3 text-amber-500" />
                            <span>1-Klick Rollback</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left 2 cols: Live RouterOS v7 Script Generator */}
        <section className="xl:col-span-2 bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white">
                RouterOS v7 Konfigurations-Export (.rsc)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Jede Port-, VLAN-, MLAG- oder PoE-Änderung im Controller wird direkt in gültige MikroTik CLI-Befehle übersetzt.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copied ? 'Kopiert' : 'Kopieren'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  selectedSwitch &&
                  downloadTextFile(`${selectedSwitch.name.toLowerCase()}.rsc`, script)
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>.rsc Export</span>
              </button>
            </div>
          </div>

          <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11.5px] leading-relaxed font-mono overflow-x-auto max-h-[540px] overflow-y-auto border border-slate-800">
            {script}
          </pre>

          <div className="flex items-center justify-between pt-1 text-xs text-slate-500 dark:text-slate-400">
            <span>
              Kompatibel mit MikroTik RouterOS 7.14+ (CRS3xx / CRS5xx Hardware Offloading)
            </span>
            <button
              type="button"
              onClick={handleDownloadAll}
              className="font-medium text-[#006FFF] hover:underline"
            >
              Gesamten Standort als .rsc Bundle laden
            </button>
          </div>
        </section>

        {/* Right col: Cluster Provisioning & REST API Settings */}
        <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5 h-fit">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white">
              Cluster-Provisionierung
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Synchronisiert ausstehende Änderungen über die RouterOS v7 REST API (`www-ssl`).
            </p>
          </div>

          {/* Pending Queue */}
          <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#1A202D] border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">
                Ausstehende Änderungen
              </span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                {dirtySwitches.length} Switche
              </span>
            </div>

            {dirtySwitches.length === 0 ? (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">
                Alle Switche im Standort {site.name} sind vollständig synchronisiert.
              </p>
            ) : (
              <ul className="space-y-1 text-xs font-mono text-amber-700 dark:text-amber-400">
                {dirtySwitches.map((s) => (
                  <li key={s.id}>
                    · {s.name} ({s.ip})
                  </li>
                ))}
              </ul>
            )}

            <button
              type="button"
              disabled={dirtySwitches.length === 0 || isSyncing}
              onClick={onSyncCluster}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-45 text-white text-xs font-medium transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>
                {isSyncing
                  ? 'Provisionierung läuft...'
                  : 'Änderungen auf Cluster ausrollen'}
              </span>
            </button>
          </div>

          {/* REST API Transport Parameters */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
              <Shield className="w-3.5 h-3.5 text-[#006FFF]" />
              <span>RouterOS v7 REST API Verbindung</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Protokoll
                </label>
                <select
                  value={apiConfig.protocol}
                  onChange={(e) =>
                    onUpdateApiConfig({
                      protocol: e.target.value as 'https' | 'http',
                      port: e.target.value === 'https' ? 443 : 80,
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                >
                  <option value="https">HTTPS (www-ssl)</option>
                  <option value="http">HTTP (www)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  API Port
                </label>
                <input
                  type="number"
                  value={apiConfig.port}
                  onChange={(e) =>
                    onUpdateApiConfig({ port: Number(e.target.value) || 443 })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Service-Benutzername (RouterOS Group: full)
              </label>
              <input
                type="text"
                value={apiConfig.username}
                onChange={(e) => onUpdateApiConfig({ username: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label className="font-medium text-slate-600 dark:text-slate-300">
                  Standard-Passwort (nur auf Server)
                </label>
                <span
                  className={`text-[11px] font-medium ${
                    hardwareCredsConfigured
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {hardwareCredsConfigured ? 'Hinterlegt' : 'Nicht gesetzt'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type={showApiPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={apiPassword}
                    onChange={(e) => setApiPassword(e.target.value)}
                    placeholder={
                      hardwareCredsConfigured
                        ? 'Neues Passwort zum Überschreiben...'
                        : 'RouterOS API Passwort...'
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] pl-3 pr-8 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiPassword((v) => !v)}
                    aria-label={showApiPassword ? 'Verbergen' : 'Anzeigen'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {showApiPassword ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={savingCreds || (!apiPassword && !apiConfig.username.trim())}
                  onClick={async () => {
                    setSavingCreds(true);
                    try {
                      await onSaveHardwareCredentials(
                        apiConfig.username.trim() || 'admin',
                        apiPassword
                      );
                      setApiPassword('');
                    } finally {
                      setSavingCreds(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap disabled:opacity-45 transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5 text-[#006FFF]" />
                  <span>{savingCreds ? 'Speichert...' : 'Speichern'}</span>
                </button>
              </div>
            </div>

            <div className="space-y-2 pt-1 text-xs text-slate-700 dark:text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={apiConfig.verifyTls}
                  onChange={(e) =>
                    onUpdateApiConfig({ verifyTls: e.target.checked })
                  }
                  className="rounded border-slate-300 text-[#006FFF]"
                />
                TLS-Zertifikat prüfen (Strict Mode)
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={apiConfig.autoBackupBeforePush}
                  onChange={(e) =>
                    onUpdateApiConfig({ autoBackupBeforePush: e.target.checked })
                  }
                  className="rounded border-slate-300 text-[#006FFF]"
                />
                Automatisches `.backup` Snapshot vor Push
              </label>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
