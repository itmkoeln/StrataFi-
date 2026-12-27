import React, { useState } from 'react';
import {
  Activity,
  KeyRound,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  MikroTikSwitch,
  SnmpAuthProtocol,
  SnmpPrivProtocol,
  SnmpV3Config,
  SwitchSnmpMetrics,
} from '../types/cluster';

interface SnmpPollingPanelProps {
  switches: MikroTikSwitch[];
  config: SnmpV3Config;
  metricsMap: Record<string, SwitchSnmpMetrics>;
  snmpCredsConfigured?: boolean;
  snmpPort?: number;
  onUpdateConfig: (patch: Partial<SnmpV3Config>) => void;
  onSaveSnmpCredentials?: (payload: {
    authKey?: string;
    privKey?: string;
    port?: number;
  }) => Promise<void>;
  onPollNow: () => void;
  onMitigateStorm: (switchId: string, portName?: string) => void;
  onSelectSwitch: (switchId: string) => void;
}

function formatBytesPerSec(bytes: number): string {
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(2)} GB/s`;
  }
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB/s`;
  }
  if (bytes >= 1_000) {
    return `${(bytes / 1_000).toFixed(0)} KB/s`;
  }
  return `${bytes} B/s`;
}

const Sparkline: React.FC<{ values: number[]; alert?: boolean }> = ({
  values,
  alert = false,
}) => {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values, min + 1);
  const w = 76;
  const h = 22;
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - ((v - min) / (max - min)) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className="shrink-0"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke={alert ? '#D97706' : '#006FFF'}
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={points}
      />
    </svg>
  );
};

export const SnmpPollingPanel: React.FC<SnmpPollingPanelProps> = ({
  switches,
  config,
  metricsMap,
  snmpCredsConfigured = false,
  snmpPort = 161,
  onUpdateConfig,
  onSaveSnmpCredentials,
  onPollNow,
  onMitigateStorm,
  onSelectSwitch,
}) => {
  const [showSettings, setShowSettings] = useState(false);
  const [pollingSpin, setPollingSpin] = useState(false);
  const [authKeyInput, setAuthKeyInput] = useState('');
  const [privKeyInput, setPrivKeyInput] = useState('');
  const [udpPortInput, setUdpPortInput] = useState<number>(snmpPort);
  const [savingCreds, setSavingCreds] = useState(false);

  const handleSaveCreds = async () => {
    if (!onSaveSnmpCredentials) return;
    setSavingCreds(true);
    try {
      await onSaveSnmpCredentials({
        ...(authKeyInput.trim().length > 0 ? { authKey: authKeyInput.trim() } : {}),
        ...(privKeyInput.trim().length > 0 ? { privKey: privKeyInput.trim() } : {}),
        port: udpPortInput,
      });
      setAuthKeyInput('');
      setPrivKeyInput('');
    } finally {
      setSavingCreds(false);
    }
  };

  const monitoredSwitches = switches.filter((s) => s.status !== 'pending');
  const activeStorms = monitoredSwitches.filter(
    (s) => metricsMap[s.id]?.stormStatus === 'storm'
  );
  const elevatedErrors = monitoredSwitches.filter(
    (s) =>
      (metricsMap[s.id]?.errorRatePct ?? 0) >= config.errorRateThresholdPct
  );

  const handleManualPoll = () => {
    setPollingSpin(true);
    onPollNow();
    setTimeout(() => setPollingSpin(false), 450);
  };

  return (
    <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      {/* Header Bar */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#006FFF]" />
            <span>SNMPv3 Live-Polling pro Switch (IF-MIB / 64-Bit HC-Counter)</span>
          </h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>
              {config.enabled ? `Aktiv (${config.pollingIntervalSec}s)` : 'Pausiert'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {config.securityLevel} ({config.authProtocol}/{config.privProtocol})
            </span>
            <span aria-hidden="true">·</span>
            <span>User: {config.securityName}</span>
            <span aria-hidden="true">·</span>
            <span>
              Storm-Limit: {config.broadcastStormThresholdPps.toLocaleString('de-DE')} pps
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
            {([5, 10, 30] as const).map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => onUpdateConfig({ pollingIntervalSec: sec })}
                className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums font-medium transition-colors ${
                  config.pollingIntervalSec === sec
                    ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleManualPoll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#006FFF] ${
                pollingSpin ? 'animate-spin' : ''
              }`}
            />
            <span>Jetzt pollen</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
              showSettings
                ? 'border-[#006FFF] bg-[#006FFF]/10 text-[#006FFF] dark:text-[#4DA1FF]'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>SNMPv3 Profil</span>
          </button>
        </div>
      </div>

      {/* Inline SNMPv3 Configuration Drawer */}
      {showSettings && (
        <div className="px-5 py-4 bg-slate-50/70 dark:bg-[#171C27] border-b border-slate-200 dark:border-slate-800 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                SNMPv3 Security Name
              </label>
              <input
                type="text"
                value={config.securityName}
                onChange={(e) => onUpdateConfig({ securityName: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Auth-Protokoll
              </label>
              <select
                value={config.authProtocol}
                onChange={(e) =>
                  onUpdateConfig({
                    authProtocol: e.target.value as SnmpAuthProtocol,
                  })
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="SHA256">HMAC-SHA-256</option>
                <option value="SHA512">HMAC-SHA-512</option>
                <option value="SHA1">HMAC-SHA-1</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Verschlüsselung (Priv)
              </label>
              <select
                value={config.privProtocol}
                onChange={(e) =>
                  onUpdateConfig({
                    privProtocol: e.target.value as SnmpPrivProtocol,
                  })
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="AES256">AES-256-CFB</option>
                <option value="AES128">AES-128-CFB</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Broadcast-Storm Schwelle (pps)
              </label>
              <input
                type="number"
                min={500}
                max={50000}
                step={100}
                value={config.broadcastStormThresholdPps}
                onChange={(e) =>
                  onUpdateConfig({
                    broadcastStormThresholdPps: Math.max(
                      500,
                      Number(e.target.value) || 2500
                    ),
                  })
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Fehlerraten-Limit (%)
              </label>
              <input
                type="number"
                min={0.01}
                max={10}
                step={0.05}
                value={config.errorRateThresholdPct}
                onChange={(e) =>
                  onUpdateConfig({
                    errorRateThresholdPct: Math.max(
                      0.01,
                      Number(e.target.value) || 0.15
                    ),
                  })
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                SNMPv3 Auth-Passphrase (Server-Tresor)
              </label>
              <input
                type="password"
                autoComplete="new-password"
                placeholder={snmpCredsConfigured ? '•••••••• (hinterlegt)' : 'Mind. 8 Zeichen'}
                value={authKeyInput}
                onChange={(e) => setAuthKeyInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                SNMPv3 Priv-Passphrase (AES)
              </label>
              <input
                type="password"
                autoComplete="new-password"
                placeholder={snmpCredsConfigured ? '•••••••• (hinterlegt)' : 'Mind. 8 Zeichen'}
                value={privKeyInput}
                onChange={(e) => setPrivKeyInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                SNMP UDP-Port
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={udpPortInput}
                onChange={(e) =>
                  setUdpPortInput(Math.max(1, Math.min(65535, Number(e.target.value) || 161)))
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <button
                type="button"
                disabled={savingCreds || !onSaveSnmpCredentials}
                onClick={() => void handleSaveCreds()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-50 text-white text-xs font-medium transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{savingCreds ? 'Speichert...' : 'SNMPv3-Schlüssel sichern'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => onUpdateConfig({ enabled: e.target.checked })}
                className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
              />
              Kontinuierliches Hardware-Hintergrund-Polling aktiviert
            </label>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {snmpCredsConfigured
                ? `SNMPv3 UDP ${snmpPort} Schlüssel auf Server aktiv`
                : 'Ohne SNMPv3-Schlüssel nutzt der Daemon RouterOS v7 REST-Hardwarezähler'}
            </span>
          </div>
        </div>
      )}

      {/* Alert Summary Strip when storms or high error rates exist */}
      {(activeStorms.length > 0 || elevatedErrors.length > 0) && (
        <div className="px-5 py-2.5 bg-amber-50/90 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/50 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              {activeStorms.length > 0 && (
                <strong>
                  {activeStorms.length}{' '}
                  {activeStorms.length === 1
                    ? 'aktiver Broadcast-Storm'
                    : 'aktive Broadcast-Storms'}
                </strong>
              )}
              {activeStorms.length > 0 && elevatedErrors.length > 0 ? ' · ' : ''}
              {elevatedErrors.length > 0 && (
                <span>
                  {elevatedErrors.length} Switch(e) über Fehlerraten-Limit (
                  {config.errorRateThresholdPct}%)
                </span>
              )}
            </span>
          </div>
          <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300">
            OID: ifHCInOctets · ifInErrors · ifHCInBroadcastPkts
          </span>
        </div>
      )}

      {/* High-Density Per-Switch SNMPv3 Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171C27] text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <th className="py-2.5 pl-5 pr-3">Switch / Agent IP</th>
              <th className="py-2.5 px-3 text-right">RX Bytes/s</th>
              <th className="py-2.5 px-3 text-right">TX Bytes/s</th>
              <th className="py-2.5 px-3">Verlauf</th>
              <th className="py-2.5 px-3 text-right">Fehlerrate (CRC / Disc.)</th>
              <th className="py-2.5 px-3 text-right">Broadcast / Multicast</th>
              <th className="py-2.5 px-3">Broadcast-Storm</th>
              <th className="py-2.5 px-3 text-right">Poll / Zeit</th>
              <th className="py-2.5 pl-3 pr-5 text-right">Schutz</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
            {monitoredSwitches.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-8 text-center text-slate-500">
                  Keine aktiven Switche für SNMPv3-Polling vorhanden.
                </td>
              </tr>
            ) : (
              monitoredSwitches.map((sw) => {
                const m = metricsMap[sw.id];
                if (!m) return null;

                const isHighError = m.errorRatePct >= config.errorRateThresholdPct;
                const isStorm = m.stormStatus === 'storm';
                const isElevated = m.stormStatus === 'elevated';

                return (
                  <tr
                    key={sw.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectSwitch(sw.id)}
                        className="font-semibold text-slate-900 dark:text-white hover:text-[#006FFF] transition-colors text-left"
                      >
                        {sw.name}
                      </button>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {sw.ip} · {sw.model}
                      </div>
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {formatBytesPerSec(m.rxBytesPerSec)}
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {formatBytesPerSec(m.txBytesPerSec)}
                    </td>

                    <td className="py-3 px-3">
                      <Sparkline
                        values={m.historyBytesPerSec}
                        alert={isStorm || isHighError}
                      />
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          isHighError
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : 'text-slate-800 dark:text-slate-200'
                        }
                      >
                        {m.errorRatePct.toFixed(2)}%
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {m.inErrorsPerMin} Err · {m.outDiscardsPerMin} Disc/m
                      </div>
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          isStorm
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : isElevated
                              ? 'text-amber-600 dark:text-amber-400 font-medium'
                              : 'text-slate-800 dark:text-slate-200'
                        }
                      >
                        {m.broadcastPps.toLocaleString('de-DE')} pps
                      </div>
                      <div className="text-[10px] text-slate-400">
                        MC: {m.multicastPps.toLocaleString('de-DE')} pps
                      </div>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      {isStorm ? (
                        <div>
                          <span className="font-semibold text-rose-600 dark:text-rose-400">
                            Storm erkannt
                          </span>
                          {m.stormPortName && (
                            <div className="text-[10px] font-mono text-rose-500 dark:text-rose-300">
                              Quelle: {m.stormPortName}
                            </div>
                          )}
                        </div>
                      ) : isElevated ? (
                        <span className="font-medium text-amber-600 dark:text-amber-400">
                          Erhöht ({Math.round((m.broadcastPps / config.broadcastStormThresholdPps) * 100)}%)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Nominal
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      <div>
                        {m.lastPollDurationMs} ms ·{' '}
                        {m.telemetrySource === 'snmpv3' ? 'SNMPv3' : 'REST'}
                      </div>
                      <div>{m.lastPolledAt}</div>
                    </td>

                    <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                      {isStorm || isElevated ? (
                        <button
                          type="button"
                          onClick={() => onMitigateStorm(sw.id, m.stormPortName)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors"
                        >
                          Storm drosseln
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSelectSwitch(sw.id)}
                          className="text-xs font-medium text-[#006FFF] hover:underline"
                        >
                          Details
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
    </section>
  );
};
