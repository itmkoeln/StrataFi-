import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Check,
  Copy,
  Download,
  FileCode2,
  HardDrive,
  Layers,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { ControllerRuntimeInfo, GitHubRepoConfig } from '../types/cluster';
import { downloadTextFile } from '../utils/routerosGenerator';
import { apiFetch } from '../utils/apiFetch';

interface DockerFileEntry {
  path: string;
  language: string;
  bytes: number;
  content: string;
}

interface DockerManifestResponse {
  imageBase: string;
  composeFile: string;
  portainerStackFile?: string;
  networkMode: string;
  dataVolume: string;
  healthcheck: string;
  files: DockerFileEntry[];
}

interface DaemonStatusResponse {
  running: boolean;
  pollInFlight: boolean;
  pollCycles: number;
  lastPollAt: string | null;
  lastPollDurationMs: number;
  schedulerTicks: number;
  lastSchedulerCheckAt: string | null;
  activeSseClients: number;
  snmpCredsConfigured: boolean;
  snmpPort: number;
  backupFilesCount: number;
  backups: { filename: string; bytes: number; modifiedAt: string }[];
}

interface DockerContainerPanelProps {
  runtimeInfo: ControllerRuntimeInfo | null;
  githubRepo?: GitHubRepoConfig;
}

type PortainerDeployMode = 'web-editor' | 'git-repo';
type PortainerNetworkMode = 'host' | 'bridge';

function sanitizePort(raw: number): number {
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : 3000;
}

function sanitizeIdentifier(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._:/-]/g, '');
  return cleaned || fallback;
}

function buildPortainerStackYaml(opts: {
  deployMode: PortainerDeployMode;
  networkMode: PortainerNetworkMode;
  imageRef: string;
  port: number;
  timezone: string;
  volumeName: string;
}): string {
  const safeImage = sanitizeIdentifier(opts.imageRef, 'stratafi-controller:latest');
  const safeVol = sanitizeIdentifier(opts.volumeName, 'stratafi_data').replace(/[/:]/g, '_');
  const safeTz = sanitizeIdentifier(opts.timezone, 'Europe/Berlin');
  const safePort = sanitizePort(opts.port);

  const buildBlock =
    opts.deployMode === 'git-repo'
      ? `    build:\n      context: .\n      dockerfile: Dockerfile\n`
      : '';

  const networkBlock =
    opts.networkMode === 'host'
      ? `    network_mode: host`
      : `    ports:\n      - "${safePort}:3000"`;

  const containerPort = opts.networkMode === 'host' ? safePort : 3000;

  return `# StrataFi Controller — Portainer Stack (${
    opts.deployMode === 'web-editor' ? 'Web Editor' : 'Git Repository'
  } · ${opts.networkMode === 'host' ? 'Host-Netzwerk (MNDP + SNMPv3)' : 'Bridge-Modus'})
services:
  stratafi-controller:
    image: ${safeImage}
${buildBlock}    container_name: stratafi-controller
    restart: unless-stopped
${networkBlock}
    volumes:
      - ${safeVol}:/app/data
    environment:
      NODE_ENV: production
      STRATAFI_DOCKER: "1"
      STRATAFI_HOST: 0.0.0.0
      STRATAFI_PORT: "${containerPort}"
      STRATAFI_DATA_DIR: /app/data
      TZ: ${safeTz}
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:${containerPort}/api/health || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s
    labels:
      com.stratafi.service: "controller"
      com.stratafi.managed-by: "portainer"

volumes:
  ${safeVol}:
    name: ${safeVol}
`;
}

export const DockerContainerPanel: React.FC<DockerContainerPanelProps> = ({
  runtimeInfo,
  githubRepo,
}) => {
  const [manifest, setManifest] = useState<DockerManifestResponse | null>(null);
  const [daemonStatus, setDaemonStatus] = useState<DaemonStatusResponse | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>('portainer-stack.yml');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const defaultGhcrImage =
    githubRepo?.owner && githubRepo?.repo
      ? `ghcr.io/${githubRepo.owner.toLowerCase()}/${githubRepo.repo.toLowerCase()}:latest`
      : 'ghcr.io/<github-user>/stratafi-controller:latest';

  // Portainer Stack Configurator State
  const [deployMode, setDeployMode] = useState<PortainerDeployMode>('web-editor');
  const [networkMode, setNetworkMode] = useState<PortainerNetworkMode>('host');
  const [imageRef, setImageRef] = useState<string>(defaultGhcrImage);
  const [stackPort, setStackPort] = useState<number>(runtimeInfo?.port ?? 3000);
  const [stackTz, setStackTz] = useState<string>('Europe/Berlin');
  const [volumeName, setVolumeName] = useState<string>('stratafi_data');

  useEffect(() => {
    if (githubRepo?.owner && githubRepo?.repo) {
      setImageRef(
        `ghcr.io/${githubRepo.owner.toLowerCase()}/${githubRepo.repo.toLowerCase()}:latest`
      );
    }
  }, [githubRepo?.owner, githubRepo?.repo]);

  const generatedPortainerYaml = useMemo(
    () =>
      buildPortainerStackYaml({
        deployMode,
        networkMode,
        imageRef:
          deployMode === 'git-repo' && imageRef.includes('<github-user>')
            ? 'stratafi-controller:latest'
            : imageRef,
        port: stackPort,
        timezone: stackTz,
        volumeName,
      }),
    [deployMode, networkMode, imageRef, stackPort, stackTz, volumeName]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [dockerRes, daemonRes] = await Promise.all([
        fetch('/api/controller/docker-files'),
        apiFetch('/api/hardware/daemon/status'),
      ]);
      if (dockerRes.ok) {
        const d = (await dockerRes.json()) as DockerManifestResponse;
        setManifest(d);
        if (d.files.length > 0 && !d.files.some((f) => f.path === selectedPath)) {
          setSelectedPath(d.files[0].path);
        }
      }
      if (daemonRes.ok) {
        const s = (await daemonRes.json()) as DaemonStatusResponse;
        setDaemonStatus(s);
      }
    } catch {
      // Ignore fetch failure when offline
    } finally {
      setLoading(false);
    }
  }, [selectedPath]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeFile =
    manifest?.files.find((f) => f.path === selectedPath) ?? manifest?.files[0] ?? null;

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  };

  const composeCmd = 'docker compose up -d --build';

  return (
    <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Box className="w-4 h-4 text-[#006FFF]" />
            <span>Docker & Portainer Stack · Hardwired Hintergrund-Daemon</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Produktionsfertiger Multi-Stage-Container (Node 22 Alpine, Non-Root) & fertiger Portainer Stack mit Named Volume, RouterOS REST / SNMPv3 (UDP 161) Daemon, MNDP Discovery (UDP 5678) und Wartungs-Scheduler.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#006FFF] ${loading ? 'animate-spin' : ''}`} />
            <span>Daemon prüfen</span>
          </button>
        </div>
      </div>

      {/* Hardwired Process Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 border-b border-slate-200 dark:divide-slate-800 bg-slate-50/60 dark:bg-[#171C27]">
        <div className="px-4 py-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Laufzeit-Umgebung</div>
          <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white font-mono">
            {runtimeInfo?.containerized ? 'Docker Container' : 'Host-Prozess'}
          </div>
          <div className="text-[10.5px] text-slate-500 font-mono">
            {manifest?.imageBase ?? 'node:22-alpine'} · {manifest?.networkMode ?? 'host'}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Telemetrie-Daemon</div>
          <div className="mt-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
            {daemonStatus?.running ? 'Aktiv' : 'Gestoppt'} · {daemonStatus?.pollCycles ?? 0} Zyklen
          </div>
          <div className="text-[10.5px] text-slate-500 font-mono tabular-nums">
            SSE Clients: {daemonStatus?.activeSseClients ?? 0}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">SNMPv3 Engine (UDP)</div>
          <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white font-mono tabular-nums">
            {daemonStatus?.snmpCredsConfigured
              ? `Aktiv (UDP ${daemonStatus.snmpPort})`
              : 'REST-Fallback aktiv'}
          </div>
          <div className="text-[10.5px] text-slate-500 font-mono">
            IF-MIB 64-Bit HC
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Wartungs-Scheduler</div>
          <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white font-mono tabular-nums">
            {daemonStatus?.schedulerTicks ?? 0} Prüfungen (30s)
          </div>
          <div className="text-[10.5px] text-slate-500 font-mono">
            Auto-Backup & Rolling
          </div>
        </div>

        <div className="px-4 py-3 col-span-2 lg:col-span-1">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Archivierte .rsc Backups</div>
          <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white font-mono tabular-nums">
            {daemonStatus?.backupFilesCount ?? 0} Dateien
          </div>
          <div className="text-[10.5px] text-slate-500 font-mono">
            {manifest?.dataVolume ?? 'stratafi_data -> /app/data'}
          </div>
        </div>
      </div>

      <div className="p-5 space-y-6">
        {/* Portainer Stack Interactive Generator */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-[#171C27]/70 p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#006FFF]" />
                <span>Portainer Stack Generator (Direkt-Import für Stacks → Add stack)</span>
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Nutzt ein persistentes Named Docker Volume (<span className="font-mono">{volumeName}</span>), automatische Log-Rotation und Container-Healthcheck.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleCopy('portainer-yaml', generatedPortainerYaml)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
              >
                {copiedKey === 'portainer-yaml' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>
                  {copiedKey === 'portainer-yaml' ? 'Stack-YAML kopiert' : 'Stack-YAML kopieren'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile('portainer-stack.yml', generatedPortainerYaml)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>portainer-stack.yml laden</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                Portainer Import-Modus
              </label>
              <select
                value={deployMode}
                onChange={(e) => setDeployMode(e.target.value as PortainerDeployMode)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="web-editor">Web Editor (Image / GHCR)</option>
                <option value="git-repo">Git Repository (Build aus Repo)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                Netzwerk-Modus
              </label>
              <select
                value={networkMode}
                onChange={(e) => setNetworkMode(e.target.value as PortainerNetworkMode)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="host">Host (MNDP + SNMPv3 + REST)</option>
                <option value="bridge">Bridge (Port-Mapping / Proxy)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                Docker Image-Tag
              </label>
              <input
                type="text"
                value={imageRef}
                onChange={(e) => setImageRef(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                Webapp-Port & Volume
              </label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={stackPort}
                  onChange={(e) => setStackPort(sanitizePort(Number(e.target.value)))}
                  className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
                <input
                  type="text"
                  value={volumeName}
                  onChange={(e) => setVolumeName(e.target.value)}
                  className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                Zeitzone (Wartungs-Scheduler)
              </label>
              <input
                type="text"
                value={stackTz}
                onChange={(e) => setStackTz(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>
          </div>

          <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11px] leading-relaxed font-mono overflow-x-auto max-h-[290px] overflow-y-auto border border-slate-800">
            {generatedPortainerYaml}
          </pre>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11.5px] text-slate-600 dark:text-slate-300">
            <div className="rounded-lg bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 px-3 py-2">
              <strong className="text-slate-900 dark:text-white">1. Portainer öffnen:</strong>{' '}
              Im Menü links auf <span className="font-mono">Stacks → Add stack</span> klicken und Namen <span className="font-mono">stratafi-controller</span> vergeben.
            </div>
            <div className="rounded-lg bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 px-3 py-2">
              <strong className="text-slate-900 dark:text-white">2. YAML einfügen / Repo verbinden:</strong>{' '}
              {deployMode === 'web-editor'
                ? 'Kopierte Stack-YAML in den Web editor einfügen (GHCR-Workflow baut das Image automatisch).'
                : 'Git-Repository-URL angeben und als Compose path portainer-stack.yml eintragen.'}
            </div>
            <div className="rounded-lg bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 px-3 py-2">
              <strong className="text-slate-900 dark:text-white">3. Stack starten:</strong>{' '}
              Auf <span className="font-mono">Deploy the stack</span> klicken – Controller startet unter <span className="font-mono">http://&lt;Docker-Host&gt;:{stackPort}</span>.
            </div>
          </div>
        </div>

        {/* Quick Start CLI Command */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-slate-900 dark:bg-[#0D1117] border border-slate-800 text-slate-100">
          <div className="flex items-center gap-2.5 min-w-0">
            <Terminal className="w-4 h-4 text-[#4DA1FF] shrink-0" />
            <code className="font-mono text-xs truncate">{composeCmd}</code>
          </div>
          <button
            type="button"
            onClick={() => handleCopy('compose-cmd', composeCmd)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-100 transition-colors shrink-0"
          >
            {copiedKey === 'compose-cmd' ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedKey === 'compose-cmd' ? 'Kopiert' : 'CLI-Befehl kopieren'}</span>
          </button>
        </div>

        {/* Repository Docker & Portainer Manifest Inspector */}
        {manifest && manifest.files.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D] gap-0.5">
                {manifest.files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedPath(f.path)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                      activeFile?.path === f.path
                        ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-[#006FFF]" />
                    <span>{f.path}</span>
                  </button>
                ))}
              </div>

              {activeFile && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(activeFile.path, activeFile.content)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    {copiedKey === activeFile.path ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === activeFile.path ? 'Kopiert' : 'Kopieren'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        activeFile.path.split('/').pop() ?? activeFile.path,
                        activeFile.content
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Datei laden</span>
                  </button>
                </div>
              )}
            </div>

            {activeFile && (
              <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11px] leading-relaxed font-mono overflow-x-auto max-h-[280px] overflow-y-auto border border-slate-800">
                {activeFile.content}
              </pre>
            )}
          </div>
        )}

        {/* Archived Server-Side Pre-Reboot Backups */}
        {daemonStatus && daemonStatus.backups.length > 0 && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
              <HardDrive className="w-3.5 h-3.5 text-[#006FFF]" />
              <span>Serverseitige Pre-Reboot-Backups ({daemonStatus.backups.length})</span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
              {daemonStatus.backups.slice(0, 6).map((b) => (
                <div
                  key={b.filename}
                  className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs bg-slate-50/40 dark:bg-[#171C27]/60"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-slate-900 dark:text-slate-100 truncate">
                      {b.filename}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {(b.bytes / 1024).toFixed(1)} KB · {new Date(b.modifiedAt).toLocaleString('de-DE')}
                    </div>
                  </div>
                  <a
                    href={`/api/hardware/backups/${encodeURIComponent(b.filename)}`}
                    download={b.filename}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 text-xs font-medium text-[#006FFF] shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Laden</span>
                  </a>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Portainer Stack startet den Container ohne Root-Rechte (<span className="font-mono">USER node</span>,{' '}
            <span className="font-mono">cap_drop: ALL</span>,{' '}
            <span className="font-mono">no-new-privileges</span>) mit persistentem Named Volume, Log-Rotation und <span className="font-mono">/api/health</span>-Check.
          </span>
        </div>
      </div>
    </section>
  );
};
