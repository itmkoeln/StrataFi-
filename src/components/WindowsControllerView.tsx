import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  HardDrive,
  KeyRound,
  Lock,
  Monitor,
  RefreshCw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Upload,
} from 'lucide-react';
import {
  BackupAeadCipher,
  ControllerRuntimeInfo,
  ControllerSetupProfile,
  GitHubRepoConfig,
} from '../types/cluster';
import { downloadTextFile, formatUptime } from '../utils/routerosGenerator';
import {
  buildWindowsAutostartScript,
  buildWindowsBatchLauncher,
  buildWindowsTrayScript,
  sanitizeWindowsPort,
  WindowsControllerOptions,
} from '../utils/windowsScripts';
import { Vs2026ProjectPanel } from './Vs2026ProjectPanel';
import { DockerContainerPanel } from './DockerContainerPanel';
import { AuditAndVersionPanel } from './AuditAndVersionPanel';
import { GitHubAndDocsPanel } from './GitHubAndDocsPanel';

interface WindowsControllerViewProps {
  runtimeInfo: ControllerRuntimeInfo | null;
  setupProfile: ControllerSetupProfile;
  githubRepo: GitHubRepoConfig;
  serverSyncStatus: 'connected' | 'saving' | 'offline';
  authStatus: { authConfigured: boolean; authenticated: boolean; username: string | null };
  onRefreshRuntime: () => void;
  onUpdateGitHubRepo: (next: GitHubRepoConfig) => void;
  onExportControllerBackup: () => void;
  onExportPqcBackup: (cipher: BackupAeadCipher, passphrase: string) => Promise<void>;
  onImportControllerBackup: (
    rawJson: string,
    passphrase?: string
  ) => Promise<{ ok: boolean; needsPassphrase?: boolean; error?: string }>;
  onLockSession: () => void;
  onReopenSetupWizard: () => void;
}

type ScriptPreviewTab = 'tray' | 'bat' | 'autostart';

export const WindowsControllerView: React.FC<WindowsControllerViewProps> = ({
  runtimeInfo,
  setupProfile,
  githubRepo,
  serverSyncStatus,
  authStatus,
  onRefreshRuntime,
  onUpdateGitHubRepo,
  onExportControllerBackup,
  onExportPqcBackup,
  onImportControllerBackup,
  onLockSession,
  onReopenSetupWizard,
}) => {
  const [opts, setOpts] = useState<WindowsControllerOptions>({
    port: runtimeInfo?.port ?? 3000,
    bindHost: '0.0.0.0',
    autoOpenBrowser: true,
    openFirewall: true,
  });
  const [activeScriptTab, setActiveScriptTab] = useState<ScriptPreviewTab>('tray');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pqcCipher, setPqcCipher] = useState<BackupAeadCipher>('AES-256-GCM');
  const [pqcPassphrase, setPqcPassphrase] = useState<string>('');
  const [pqcBusy, setPqcBusy] = useState<boolean>(false);
  const [pendingEncryptedRaw, setPendingEncryptedRaw] = useState<string | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState<string>('');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const batContent = buildWindowsBatchLauncher(opts);
  const trayContent = buildWindowsTrayScript(opts);
  const autostartContent = buildWindowsAutostartScript(opts);

  const activeScriptText =
    activeScriptTab === 'tray'
      ? trayContent
      : activeScriptTab === 'bat'
        ? batContent
        : autostartContent;

  const activeScriptFilename =
    activeScriptTab === 'tray'
      ? 'StrataFi-Tray.ps1'
      : activeScriptTab === 'bat'
        ? 'StrataFi-Start.bat'
        : 'Install-StrataFi-Autostart.ps1';

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  };

  const handleTriggerPqcBackup = async () => {
    setPqcBusy(true);
    try {
      await onExportPqcBackup(pqcCipher, pqcPassphrase);
    } finally {
      setPqcBusy(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result === 'string') {
        const raw = reader.result;
        setRestoreError(null);
        const outcome = await onImportControllerBackup(raw);
        if (!outcome.ok && outcome.needsPassphrase) {
          setPendingEncryptedRaw(raw);
          setRestoreError(outcome.error ?? 'Bitte Recovery-Passphrase eingeben.');
        } else if (!outcome.ok && outcome.error) {
          setRestoreError(outcome.error);
        } else {
          setPendingEncryptedRaw(null);
          setRestorePassphrase('');
        }
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleUnlockForeignPqcBackup = async () => {
    if (!pendingEncryptedRaw) return;
    setRestoreError(null);
    const outcome = await onImportControllerBackup(pendingEncryptedRaw, restorePassphrase);
    if (outcome.ok) {
      setPendingEncryptedRaw(null);
      setRestorePassphrase('');
    } else {
      setRestoreError(outcome.error ?? 'Entschlüsselung fehlgeschlagen.');
    }
  };

  const portPresets = [3000, 8043, 8443];

  return (
    <div className="space-y-6">
      {/* Top Runtime Overview Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Controller-Engine
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-display text-lg font-bold text-slate-900 dark:text-white">
              StrataFi Core
            </span>
            <span
              className={`text-xs font-medium ${
                serverSyncStatus === 'offline'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {serverSyncStatus === 'saving'
                ? 'Speichert...'
                : serverSyncStatus === 'connected'
                  ? 'Aktiv'
                  : 'Browser-Modus'}
            </span>
          </div>
          <div className="mt-1.5 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
            {runtimeInfo
              ? `v${runtimeInfo.version} (Iter. #${runtimeInfo.iteration ?? 12}) · ${runtimeInfo.containerized ? 'Docker · ' : ''}${runtimeInfo.platform}/${runtimeInfo.arch}`
              : 'Lokale Laufzeit wird ermittelt...'}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Aktiver Listen-Port
          </div>
          <div className="mt-2 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {runtimeInfo ? `${runtimeInfo.bindHost}:${runtimeInfo.port}` : `0.0.0.0:${opts.port}`}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">
            Host: {runtimeInfo?.hostname ?? 'localhost'}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Lokaler Konfigurationsspeicher
          </div>
          <div className="mt-2 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {runtimeInfo && runtimeInfo.storageBytes > 0
              ? `${(runtimeInfo.storageBytes / 1024).toFixed(1)} KB`
              : 'Bereit'}
          </div>
          <div className="mt-1.5 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
            {runtimeInfo?.dataFile ?? 'data/stratafi-cluster.json'}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Controller-Laufzeit
          </div>
          <div className="mt-2 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {runtimeInfo ? formatUptime(runtimeInfo.uptimeSeconds) : '—'}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Modus: {runtimeInfo?.mode ?? 'self-hosted'}</span>
            <button
              type="button"
              onClick={onRefreshRuntime}
              className="inline-flex items-center gap-1 text-[#006FFF] hover:underline font-medium"
            >
              <RefreshCw className="w-3 h-3" />
              Prüfen
            </button>
          </div>
        </div>
      </section>

      {/* 3-Level Export Audit Gate & Monotonic Version History */}
      <AuditAndVersionPanel
        runtimeInfo={runtimeInfo}
        onRefreshRuntime={onRefreshRuntime}
      />

      {/* Hardwired Docker Container & Background Daemon */}
      <DockerContainerPanel runtimeInfo={runtimeInfo} githubRepo={githubRepo} />

      {/* Main Two-Column Grid: Windows Self-Host Setup + Local URLs & Backup */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left 2 Columns: Windows Controller Launcher & System Tray Generator */}
        <section className="xl:col-span-2 bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Monitor className="w-4 h-4 text-[#006FFF]" />
                <span>Windows Self-Hosted Controller (Tray & Autostart)</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Startet StrataFi lokal auf Windows 10/11 oder Windows Server (ähnlich UniFi / Omada Controller) und macht die Webapp im lokalen Netzwerk erreichbar.
              </p>
            </div>
          </div>

          {/* Configuration Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Lokaler Webapp-Port
              </label>
              <input
                type="number"
                min={1024}
                max={65535}
                value={opts.port}
                onChange={(e) =>
                  setOpts((prev) => ({
                    ...prev,
                    port: sanitizeWindowsPort(Number(e.target.value)),
                  }))
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
              <div className="mt-1.5 flex items-center gap-1.5">
                {portPresets.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setOpts((prev) => ({ ...prev, port: p }))}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                      opts.port === p
                        ? 'border-[#006FFF] bg-[#006FFF]/10 text-[#006FFF]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    :{p}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Netzwerk-Erreichbarkeit
              </label>
              <select
                value={opts.bindHost}
                onChange={(e) =>
                  setOpts((prev) => ({
                    ...prev,
                    bindHost: e.target.value as '0.0.0.0' | '127.0.0.1',
                  }))
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="0.0.0.0">Gesamtes LAN (0.0.0.0)</option>
                <option value="127.0.0.1">Nur dieser PC (127.0.0.1)</option>
              </select>
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {opts.bindHost === '0.0.0.0'
                  ? `Erreichbar per http://<Windows-IP>:${opts.port}`
                  : `Nur per http://localhost:${opts.port}`}
              </p>
            </div>

            <div className="space-y-2.5 pt-1">
              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={opts.autoOpenBrowser}
                  onChange={(e) =>
                    setOpts((prev) => ({
                      ...prev,
                      autoOpenBrowser: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded border-slate-300 text-[#006FFF]"
                />
                <span>Browser beim Start automatisch öffnen</span>
              </label>

              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={opts.bindHost === '127.0.0.1'}
                  checked={opts.openFirewall && opts.bindHost === '0.0.0.0'}
                  onChange={(e) =>
                    setOpts((prev) => ({
                      ...prev,
                      openFirewall: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded border-slate-300 text-[#006FFF] disabled:opacity-40"
                />
                <span>Windows-Firewall für TCP-Port {opts.port} freigeben</span>
              </label>
            </div>
          </div>

          {/* 3 Downloadable Windows Starter Artifacts */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div>
                <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  StrataFi-Tray.ps1
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Startet den Controller lautlos im Windows System-Tray neben der Uhr inkl. Schnellmenü.
                </p>
              </div>
              <button
                type="button"
                onClick={() => downloadTextFile('StrataFi-Tray.ps1', trayContent)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tray-Starter laden</span>
              </button>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div>
                <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  StrataFi-Start.bat
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Doppelklick-Starter: prüft Node.js, baut die Webapp und startet den lokalen Server.
                </p>
              </div>
              <button
                type="button"
                onClick={() => downloadTextFile('StrataFi-Start.bat', batContent)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[#006FFF]" />
                <span>Batch-Starter laden</span>
              </button>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div>
                <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  Install-StrataFi-Autostart.ps1
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Richtet Windows-Autostart und optionale Firewall-Regel für den Dauerbetrieb ein.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  downloadTextFile('Install-StrataFi-Autostart.ps1', autostartContent)
                }
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[#006FFF]" />
                <span>Autostart-Installer</span>
              </button>
            </div>
          </div>

          {/* Live Script Preview */}
          <div className="space-y-2.5 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
                {(
                  [
                    { id: 'tray', label: 'StrataFi-Tray.ps1' },
                    { id: 'bat', label: 'StrataFi-Start.bat' },
                    { id: 'autostart', label: 'Autostart & Firewall' },
                  ] as { id: ScriptPreviewTab; label: string }[]
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveScriptTab(t.id)}
                    className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                      activeScriptTab === t.id
                        ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => handleCopy(activeScriptFilename, activeScriptText)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedKey === activeScriptFilename ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>
                  {copiedKey === activeScriptFilename ? 'Kopiert' : 'Skript kopieren'}
                </span>
              </button>
            </div>

            <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11px] leading-relaxed font-mono overflow-x-auto max-h-[280px] overflow-y-auto border border-slate-800">
              {activeScriptText}
            </pre>
          </div>
        </section>

        {/* Right Column: Reachable Local URLs, Quickstart & Server Backup */}
        <section className="space-y-6">
          {/* Local & LAN Access URLs */}
          <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[#006FFF]" />
              <span>Lokale Erreichbarkeit</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sobald StrataFi auf Ihrem Windows-Host läuft, ist die Web-Oberfläche direkt über diese Adressen erreichbar:
            </p>

            <div className="space-y-2">
              {(runtimeInfo?.localUrls ?? [`http://localhost:${opts.port}`]).map(
                (url) => (
                  <div
                    key={url}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-[#1B212D] border border-slate-200 dark:border-slate-700"
                  >
                    <span className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                      {url}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(url, url)}
                      aria-label={`${url} kopieren`}
                      className="p-1 rounded text-slate-500 hover:text-[#006FFF] transition-colors shrink-0"
                    >
                      {copiedKey === url ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                )
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <div className="font-semibold text-slate-900 dark:text-white">
                Schnellstart unter Windows (3 Schritte)
              </div>
              <ol className="list-decimal list-inside space-y-1.5 text-[11.5px] leading-relaxed">
                <li>
                  Node.js 22 LTS installieren und den Projektordner lokal ablegen.
                </li>
                <li>
                  <span className="font-mono">windows\StrataFi-Start.bat</span> per Doppelklick starten (oder{' '}
                  <span className="font-mono">StrataFi-Tray.ps1</span> für das System-Tray).
                </li>
                <li>
                  Webapp öffnet sich automatisch auf{' '}
                  <span className="font-mono">http://localhost:{opts.port}</span>; alle Änderungen landen lokal in{' '}
                  <span className="font-mono">data/stratafi-cluster.json</span>.
                </li>
              </ol>
            </div>
          </div>

          {/* Hybrid Post-Quantum Controller Backup & Restore */}
          <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-[#006FFF]" />
              <span>PQC-Backup & Migration (FIPS 203/204)</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Verschlüsselt die Cluster-Konfiguration hybrid mit <span className="font-mono">ML-KEM-1024 + X25519</span>, wählbarem AEAD-Cipher und <span className="font-mono">ML-DSA-87</span>-Signatur nach bestandenem 3-Level Audit.
            </p>

            {runtimeInfo?.pqcStatus && (
              <div className="rounded-lg bg-slate-50 dark:bg-[#171C27] border border-slate-200 dark:border-slate-800 p-3 space-y-1 text-[10.5px] font-mono text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-sans text-[11px] font-medium mb-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>PQC-Tresor aktiv (NIST FIPS 203 + 204)</span>
                </div>
                <div className="truncate">ML-KEM-1024: {runtimeInfo.pqcStatus.mlKem1024Fingerprint}</div>
                <div className="truncate">ML-DSA-87:   {runtimeInfo.pqcStatus.mlDsa87Fingerprint}</div>
                <div className="truncate">X25519:      {runtimeInfo.pqcStatus.x25519Fingerprint}</div>
              </div>
            )}

            <div className="space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Symmetrischer Backup-Cipher (AEAD)
                </label>
                <select
                  value={pqcCipher}
                  onChange={(e) => setPqcCipher(e.target.value as BackupAeadCipher)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                >
                  <option value="AES-256-GCM">AES-256-GCM (NIST SP 800-38D)</option>
                  <option value="ChaCha20-Poly1305">ChaCha20-Poly1305 (RFC 8439)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Recovery-Passphrase (optional, mind. 8 Zeichen für Fremd-Host-Restore)
                </label>
                <input
                  type="password"
                  value={pqcPassphrase}
                  onChange={(e) => setPqcPassphrase(e.target.value)}
                  placeholder="scrypt N=32768 Fallback-Slot (optional)"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={pqcBusy}
                onClick={() => void handleTriggerPqcBackup()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-60 text-white text-xs font-medium transition-colors"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>
                  {pqcBusy
                    ? 'Verschlüssele & signiere...'
                    : `PQC-Backup (.pqc.json · ${pqcCipher}) laden`}
                </span>
              </button>

              <button
                type="button"
                onClick={onExportControllerBackup}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                <span>Klartext-Backup (.json) laden</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.pqc.json,application/json"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors"
              >
                <Upload className="w-3.5 h-3.5 text-[#006FFF]" />
                <span>PQC- oder JSON-Backup wiederherstellen</span>
              </button>
            </div>

            {pendingEncryptedRaw && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 space-y-2">
                <div className="text-[11px] font-medium text-amber-800 dark:text-amber-200">
                  Fremd-Controller PQC-Backup erkannt — Recovery-Passphrase eingeben:
                </div>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={restorePassphrase}
                    onChange={(e) => setRestorePassphrase(e.target.value)}
                    placeholder="Recovery-Passphrase"
                    className="flex-1 min-w-0 rounded-md border border-amber-300 dark:border-amber-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => void handleUnlockForeignPqcBackup()}
                    className="px-3 py-1.5 rounded-md bg-[#006FFF] text-white text-xs font-medium shrink-0"
                  >
                    Entschlüsseln
                  </button>
                </div>
              </div>
            )}

            {restoreError && (
              <div className="text-[11px] text-red-600 dark:text-red-400">{restoreError}</div>
            )}

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <Shield className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                Private PQC-Schlüssel verlassen niemals den Controller-Server (<span className="font-mono">data/stratafi-pqc-keys.json</span>, Modus <span className="font-mono">0600</span>).
              </span>
            </div>
          </div>

          {/* Initial Setup & Controller Identity */}
          <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[#006FFF]" />
              <span>Controller-Profil & PQC-Login</span>
            </h2>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Controller-Name</dt>
                <dd className="font-semibold text-slate-900 dark:text-white mt-0.5 truncate">
                  {setupProfile.controllerName}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Lokaler Admin</dt>
                <dd className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5 truncate">
                  {authStatus.username ?? setupProfile.adminUsername}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Region / Zeitzone</dt>
                <dd className="font-mono text-slate-700 dark:text-slate-300 mt-0.5 truncate">
                  {setupProfile.country} · {setupProfile.timezone}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">Login-Härtung</dt>
                <dd className="mt-0.5 font-mono text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  {runtimeInfo?.adminConfigured || setupProfile.adminPasswordConfigured
                    ? 'scrypt N=32768 + ML-DSA-87'
                    : 'Direktzugriff (ohne Passwort)'}
                </dd>
              </div>
            </dl>

            <div className="flex flex-col gap-2">
              {authStatus.authConfigured && (
                <button
                  type="button"
                  onClick={onLockSession}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-xs font-medium transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>ML-DSA-87 Sitzung sperren / Abmelden</span>
                </button>
              )}

              <button
                type="button"
                onClick={onReopenSetupWizard}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#006FFF]" />
                <span>Ersteinrichtung erneut starten</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* GitHub Repository Link, Planned Docker & Windows Build Actions, Changelog & Third-Party Notices */}
      <GitHubAndDocsPanel
        githubRepo={githubRepo}
        version={runtimeInfo?.version ?? '1.11.0'}
        iteration={runtimeInfo?.iteration ?? 12}
        onUpdateGitHubRepo={onUpdateGitHubRepo}
      />

      {/* Visual Studio 2026 (.NET 10 / Windows x64) Native Controller Project */}
      <Vs2026ProjectPanel />
    </div>
  );
};
