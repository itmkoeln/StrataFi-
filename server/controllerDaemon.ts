import type { Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  HardwareCredentialsStore,
  probeAndPollSwitch,
  upgradeSwitchHardware,
} from './mikrotikHardware.ts';
import { pollSwitchSnmpV3 } from './snmpV3Client.ts';
import type { StrataFiWebhookManager } from './webhookAlerts.ts';
import type {
  ClusterEvent,
  ClusterSite,
  ControllerSetupProfile,
  MaintenanceWindow,
  MikroTikSwitch,
  RestApiConfig,
  SnmpV3Config,
  SwitchPort,
  SwitchSnmpMetrics,
  ThroughputPoint,
  VlanNetwork,
} from '../src/types/cluster.ts';

export interface StoredClusterDocument {
  sites?: ClusterSite[];
  switches?: MikroTikSwitch[];
  vlans?: VlanNetwork[];
  profiles?: unknown[];
  events?: ClusterEvent[];
  maintenanceWindows?: MaintenanceWindow[];
  apiConfig?: RestApiConfig;
  snmpConfig?: SnmpV3Config;
  setupProfile?: ControllerSetupProfile;
  darkMode?: boolean;
  [key: string]: unknown;
}

export interface DaemonPollResultItem {
  switchId: string;
  ok: true;
  sw: MikroTikSwitch;
  snmpMetrics: SwitchSnmpMetrics;
  pollDurationMs: number;
}

export interface DaemonPollErrorItem {
  switchId: string;
  ok: false;
  error: string;
}

export type DaemonPollResult = DaemonPollResultItem | DaemonPollErrorItem;

export interface DaemonStatus {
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
  runningMaintenanceIds: string[];
}

const DEFAULT_API_CONFIG: RestApiConfig = {
  protocol: 'https',
  port: 443,
  username: 'admin',
  verifyTls: false,
  autoBackupBeforePush: true,
  syncIntervalSec: 15,
};

const DEFAULT_SNMP_CONFIG: SnmpV3Config = {
  enabled: true,
  pollingIntervalSec: 10,
  securityName: 'stratafi-snmpv3-ro',
  securityLevel: 'authPriv',
  authProtocol: 'SHA256',
  privProtocol: 'AES256',
  broadcastStormThresholdPps: 2500,
  errorRateThresholdPct: 0.15,
};

const WEEKDAY_MAP: Record<string, MaintenanceWindow['dayOfWeek']> = {
  sun: 'Sonntag',
  mon: 'Montag',
  tue: 'Dienstag',
  wed: 'Mittwoch',
  thu: 'Donnerstag',
  fri: 'Freitag',
  sat: 'Samstag',
};

function shortClock(): string {
  const d = new Date();
  return [
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join(':');
}

function nowGermanLabel(): string {
  return `Heute, ${shortClock()}`;
}

function mergePortHistories(
  prevPorts: SwitchPort[],
  polledPorts: SwitchPort[],
  sampleTime: string
): SwitchPort[] {
  const prevMap = new Map(prevPorts.map((p) => [p.name, p]));
  return polledPorts.map((port) => {
    const prev = prevMap.get(port.name);
    const prevPkt = prev?.packetHistory ?? [];
    const nextPkt = [
      ...prevPkt.slice(-23),
      {
        label: sampleTime,
        rxKpps: Number(((port.rxPps ?? 0) / 1000).toFixed(3)),
        txKpps: Number(((port.txPps ?? 0) / 1000).toFixed(3)),
      },
    ];
    const prevPoe = prev?.poeHistory ?? [];
    const nextPoe = port.poeCapable
      ? [
          ...prevPoe.slice(-23),
          {
            label: sampleTime,
            watts: port.poeWatts,
          },
        ]
      : [];
    return {
      ...port,
      packetHistory: nextPkt,
      poeHistory: nextPoe,
    };
  });
}

function resolveMaintenanceTargets(
  win: MaintenanceWindow,
  switches: MikroTikSwitch[]
): MikroTikSwitch[] {
  const eligible = switches.filter(
    (s) => s.siteId === win.siteId && s.status !== 'pending'
  );
  if (win.targetScope === 'all') return eligible;
  if (win.targetScope === 'core') {
    return eligible.filter(
      (s) => s.role === 'Core Master' || s.role === 'Core Backup'
    );
  }
  if (win.targetScope === 'access') {
    return eligible.filter(
      (s) => s.role === 'Access' || s.role === 'Edge' || s.role === 'Distribution'
    );
  }
  return eligible.filter((s) => win.targetSwitchIds.includes(s.id));
}

function getLocalClockInTimeZone(timeZone: string): {
  weekday: MaintenanceWindow['dayOfWeek'];
  hhmm: string;
  isoDate: string;
} {
  let effectiveTz = timeZone || process.env.TZ || 'Europe/Berlin';
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: effectiveTz,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    effectiveTz = 'UTC';
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: effectiveTz,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  const parts = formatter.formatToParts(new Date());
  const byType = new Map(parts.map((p) => [p.type, p.value]));
  const rawWeekday = (byType.get('weekday') ?? 'sun').slice(0, 3).toLowerCase();
  const weekday = WEEKDAY_MAP[rawWeekday] ?? 'Sonntag';
  const year = byType.get('year') ?? '2026';
  const month = byType.get('month') ?? '01';
  const day = byType.get('day') ?? '01';
  const hourRaw = byType.get('hour') ?? '00';
  const hour = hourRaw === '24' ? '00' : hourRaw;
  const minute = byType.get('minute') ?? '00';

  return {
    weekday,
    hhmm: `${hour}:${minute}`,
    isoDate: `${year}-${month}-${day}`,
  };
}

function parseMinutesOfDay(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function isWithinTimeWindow(currentHhmm: string, startHhmm: string, endHhmm: string): boolean {
  const cur = parseMinutesOfDay(currentHhmm);
  const start = parseMinutesOfDay(startHhmm);
  const end = parseMinutesOfDay(endHhmm);
  if (cur === null || start === null || end === null) return false;
  if (start <= end) {
    return cur >= start && cur <= end;
  }
  // Overnight window (e.g. 23:00 - 02:00)
  return cur >= start || cur <= end;
}

function buildSwitchRscBackup(sw: MikroTikSwitch, vlans: VlanNetwork[]): string {
  const bridge = sw.bridgeName || 'bridge';
  const lines: string[] = [
    `# StrataFi Pre-Reboot Hardware Snapshot — ${sw.name} (${sw.model}, ${sw.ip})`,
    `# RouterOS ${sw.firmware} · Erstellt: ${new Date().toISOString()}`,
    `/system identity set name="${sw.name}"`,
    `/interface bridge set [find name="${bridge}"] protocol-mode=rstp priority=0x${sw.rstpPriority
      .toString(16)
      .padStart(4, '0')} vlan-filtering=yes`,
  ];

  for (const vlan of vlans) {
    const tagged = sw.ports
      .filter((p) => p.taggedVlans.includes(vlan.vlanId))
      .map((p) => p.name);
    const untagged = sw.ports
      .filter((p) => p.nativeVlan === vlan.vlanId)
      .map((p) => p.name);
    lines.push(
      `/interface bridge vlan set [find vlan-ids=${vlan.vlanId}] tagged="${[
        bridge,
        ...tagged,
      ].join(',')}" untagged="${untagged.join(',')}" comment="StrataFi: ${vlan.name}"`
    );
  }

  for (const port of sw.ports) {
    lines.push(
      `/interface ethernet set [find default-name="${port.name}"] disabled=${
        port.enabled ? 'no' : 'yes'
      } comment="${(port.label || '').replace(/"/g, "'")}"`
    );
    lines.push(
      `/interface bridge port set [find interface="${port.name}"] pvid=${port.nativeVlan} edge=${
        port.stpEdge ? 'yes' : 'no'
      }`
    );
  }

  return lines.join('\n');
}

export class StrataFiControllerDaemon {
  private readonly dataDir: string;
  private readonly stateFile: string;
  private readonly backupDir: string;
  private readonly hwCredsStore: HardwareCredentialsStore;
  private readonly webhookManager?: StrataFiWebhookManager;

  private running = false;
  private pollInFlight = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private pollCycles = 0;
  private lastPollAt: string | null = null;
  private lastPollDurationMs = 0;
  private schedulerTicks = 0;
  private lastSchedulerCheckAt: string | null = null;

  private readonly sseClients = new Set<Response>();
  private readonly runningMaintenanceIds = new Set<string>();
  private readonly lastOnlineState = new Map<string, boolean>();
  private latestSnmpMetrics: Record<string, SwitchSnmpMetrics> = {};
  private throughputHistory: ThroughputPoint[] = [];

  constructor(params: {
    dataDir: string;
    stateFile: string;
    hwCredsStore: HardwareCredentialsStore;
    webhookManager?: StrataFiWebhookManager;
  }) {
    this.dataDir = path.resolve(params.dataDir);
    this.stateFile = path.resolve(params.stateFile);
    this.backupDir = path.resolve(this.dataDir, 'backups');
    if (
      !this.stateFile.startsWith(this.dataDir + path.sep) ||
      !this.backupDir.startsWith(this.dataDir + path.sep)
    ) {
      throw new Error('Ungültige Controller-Datenpfade.');
    }
    this.hwCredsStore = params.hwCredsStore;
    this.webhookManager = params.webhookManager;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.ensureDirs();

    // Start hardware telemetry polling loop (runs independently of browser tabs)
    this.scheduleNextPoll(2500);

    // Start automated maintenance window scheduler (evaluates every 30s)
    this.schedulerTimer = setInterval(() => {
      void this.evaluateScheduledMaintenanceWindows();
    }, 30_000);
    // Run an initial check 5s after startup
    setTimeout(() => {
      if (this.running) {
        void this.evaluateScheduledMaintenanceWindows();
      }
    }, 5_000);

    // Keep SSE streams alive across reverse proxies / Docker bridges
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.sseClients) {
        try {
          client.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, 25_000);
  }

  public stop(): void {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore close error
      }
    }
    this.sseClients.clear();
  }

  private ensureDirs(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    if (!fs.existsSync(this.backupDir)) {
      fs.mkdirSync(this.backupDir, { recursive: true });
    }
  }

  public readState(): StoredClusterDocument {
    try {
      if (!fs.existsSync(this.stateFile)) {
        return {};
      }
      const raw = fs.readFileSync(this.stateFile, 'utf-8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as StoredClusterDocument)
        : {};
    } catch {
      return {};
    }
  }

  public writeStateAtomic(doc: StoredClusterDocument): void {
    this.ensureDirs();
    const tmp = path.resolve(
      this.dataDir,
      `stratafi-cluster.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    );
    if (!tmp.startsWith(this.dataDir + path.sep)) {
      throw new Error('Ungültiger temporärer Speicherpfad.');
    }
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf-8');
    fs.renameSync(tmp, this.stateFile);
  }

  public registerSseClient(res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    this.sseClients.add(res);
    this.sendSseEvent(res, 'connected', {
      status: this.getStatus(),
      snmpMetricsMap: this.latestSnmpMetrics,
      throughputHistory: this.throughputHistory,
    });

    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  private sendSseEvent(res: Response, eventName: string, payload: unknown): void {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      this.sseClients.delete(res);
    }
  }

  public broadcast(eventName: string, payload: unknown): void {
    for (const client of this.sseClients) {
      this.sendSseEvent(client, eventName, payload);
    }
  }

  public getBackupDirectory(): string {
    this.ensureDirs();
    return this.backupDir;
  }

  public listBackupFiles(): { filename: string; bytes: number; modifiedAt: string }[] {
    try {
      this.ensureDirs();
      return fs
        .readdirSync(this.backupDir)
        .filter((f) => /^[a-zA-Z0-9._-]+\.rsc$/.test(f))
        .map((filename) => {
          const full = path.resolve(this.backupDir, filename);
          const stat = fs.statSync(full);
          return {
            filename,
            bytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    } catch {
      return [];
    }
  }

  public resolveBackupFilePath(filename: string): string | null {
    if (!/^[a-zA-Z0-9._-]+\.rsc$/.test(filename)) {
      return null;
    }
    const resolved = path.resolve(this.backupDir, filename);
    if (!resolved.startsWith(this.backupDir + path.sep)) {
      return null;
    }
    if (!fs.existsSync(resolved)) {
      return null;
    }
    return resolved;
  }

  public getStatus(): DaemonStatus {
    const credsSummary = this.hwCredsStore.getSummary();
    return {
      running: this.running,
      pollInFlight: this.pollInFlight,
      pollCycles: this.pollCycles,
      lastPollAt: this.lastPollAt,
      lastPollDurationMs: this.lastPollDurationMs,
      schedulerTicks: this.schedulerTicks,
      lastSchedulerCheckAt: this.lastSchedulerCheckAt,
      activeSseClients: this.sseClients.size,
      snmpCredsConfigured: credsSummary.snmpCredsConfigured,
      snmpPort: credsSummary.snmpPort,
      backupFilesCount: this.listBackupFiles().length,
      runningMaintenanceIds: Array.from(this.runningMaintenanceIds),
    };
  }

  public getTelemetrySnapshot(): {
    snmpMetricsMap: Record<string, SwitchSnmpMetrics>;
    throughputHistory: ThroughputPoint[];
    status: DaemonStatus;
  } {
    return {
      snmpMetricsMap: this.latestSnmpMetrics,
      throughputHistory: this.throughputHistory,
      status: this.getStatus(),
    };
  }

  private scheduleNextPoll(delayMs: number): void {
    if (!this.running) return;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
    }
    this.pollTimer = setTimeout(async () => {
      this.pollTimer = null;
      if (!this.running) return;

      const state = this.readState();
      const snmpCfg = state.snmpConfig ?? DEFAULT_SNMP_CONFIG;
      const switches = Array.isArray(state.switches) ? state.switches : [];

      if (snmpCfg.enabled && switches.length > 0) {
        try {
          await this.pollSwitches({ persistToDisk: true });
        } catch {
          // Individual switch errors are captured per switch
        }
      }

      const nextIntervalSec = Math.max(5, Number(snmpCfg.pollingIntervalSec) || 10);
      this.scheduleNextPoll(nextIntervalSec * 1000);
    }, delayMs);
  }

  /**
   * Executes a real hardware poll across all switches via RouterOS v7 REST API
   * and (whenever server-side SNMPv3 secrets are configured) overlays real UDP 161
   * SNMPv3 IF-MIB 64-bit HC metrics via net-snmp.
   */
  public async pollSwitches(options?: {
    switches?: MikroTikSwitch[];
    apiConfig?: RestApiConfig;
    snmpConfig?: SnmpV3Config;
    persistToDisk?: boolean;
  }): Promise<{
    polledAt: string;
    results: DaemonPollResult[];
    snmpMetricsMap: Record<string, SwitchSnmpMetrics>;
    throughputHistory: ThroughputPoint[];
  }> {
    if (this.pollInFlight && !options?.switches) {
      return {
        polledAt: this.lastPollAt ?? new Date().toISOString(),
        results: [],
        snmpMetricsMap: this.latestSnmpMetrics,
        throughputHistory: this.throughputHistory,
      };
    }

    this.pollInFlight = true;
    const started = Date.now();
    try {
      const diskState = this.readState();
      const list = Array.isArray(options?.switches)
        ? options.switches
        : Array.isArray(diskState.switches)
          ? diskState.switches
          : [];
      const apiConfig = options?.apiConfig ?? diskState.apiConfig ?? DEFAULT_API_CONFIG;
      const snmpConfig = options?.snmpConfig ?? diskState.snmpConfig ?? DEFAULT_SNMP_CONFIG;
      const snmpCreds = this.hwCredsStore.getSnmpV3Credentials();
      const canUseSnmpV3 = snmpConfig.enabled && snmpCreds.authKey.length > 0;

      const sampleTime = shortClock();

      const results: DaemonPollResult[] = await Promise.all(
        list.map(async (sw): Promise<DaemonPollResult> => {
          const target = this.hwCredsStore.resolveTargetForSwitch(sw, apiConfig);
          try {
            const polled = await probeAndPollSwitch({
              target,
              existingSwitch: sw,
              siteId: sw.siteId,
              snmpConfig,
            });

            let finalMetrics: SwitchSnmpMetrics = {
              ...polled.snmpMetrics,
              historyBytesPerSec: [
                ...(this.latestSnmpMetrics[sw.id]?.historyBytesPerSec ?? []).slice(-15),
                polled.snmpMetrics.rxBytesPerSec + polled.snmpMetrics.txBytesPerSec,
              ],
              telemetrySource: 'routeros-rest',
            };

            if (canUseSnmpV3) {
              try {
                finalMetrics = await pollSwitchSnmpV3({
                  switchId: sw.id,
                  ip: sw.ip,
                  snmpConfig,
                  creds: snmpCreds,
                  previousHistory: this.latestSnmpMetrics[sw.id]?.historyBytesPerSec,
                });
              } catch {
                // Keep real RouterOS REST hardware metrics if UDP 161 SNMPv3 is unreachable on this switch
              }
            }

            const mergedPorts = mergePortHistories(sw.ports, polled.sw.ports, sampleTime);
            const mergedSw: MikroTikSwitch = {
              ...polled.sw,
              ports: mergedPorts,
              configDirty: sw.configDirty,
              status:
                finalMetrics.stormStatus === 'storm' || polled.sw.tempC >= 65
                  ? 'warning'
                  : 'online',
            };

            return {
              switchId: sw.id,
              ok: true,
              sw: mergedSw,
              snmpMetrics: finalMetrics,
              pollDurationMs: polled.pollDurationMs,
            };
          } catch (err) {
            return {
              switchId: sw.id,
              ok: false,
              error: err instanceof Error ? err.message : 'Switch nicht erreichbar',
            };
          }
        })
      );

      let aggregateRxMbps = 0;
      let aggregateTxMbps = 0;
      let onlinePolled = 0;
      const byId = new Map(results.map((r) => [r.switchId, r]));

      const updatedSwitches = list.map((sw) => {
        const r = byId.get(sw.id);
        if (!r) return sw;
        const wasOnline = this.lastOnlineState.get(sw.id) ?? sw.status !== 'offline';
        if (!r.ok) {
          this.lastOnlineState.set(sw.id, false);
          if (wasOnline && this.webhookManager) {
            void this.webhookManager.dispatchAlert({
              type: 'switchOffline',
              severity: 'error',
              deviceName: sw.name,
              title: `Switch ausgefallen: ${sw.name}`,
              message: `Switch ${sw.name} (${sw.ip}) ist nicht mehr erreichbar: ${r.error}`,
              details: {
                IP: sw.ip,
                Modell: sw.model,
                Fehler: r.error,
              },
            });
          }
          return {
            ...sw,
            status: 'offline' as const,
            lastError: r.error,
          };
        }
        onlinePolled += 1;
        this.lastOnlineState.set(sw.id, true);
        if (!wasOnline && this.webhookManager) {
          void this.webhookManager.dispatchAlert({
            type: 'switchRecovered',
            severity: 'info',
            deviceName: r.sw.name,
            title: `Switch wieder erreichbar: ${r.sw.name}`,
            message: `Switch ${r.sw.name} (${r.sw.ip}) antwortet wieder über RouterOS API.`,
            details: {
              IP: r.sw.ip,
              RouterOS: r.sw.firmware,
              Temperatur: `${r.sw.tempC}°C`,
            },
          });
        }
        if (r.snmpMetrics.stormStatus === 'storm' && this.webhookManager) {
          void this.webhookManager.dispatchAlert({
            type: 'broadcastStorm',
            severity: 'error',
            deviceName: r.sw.name,
            title: `Broadcast-Storm erkannt: ${r.sw.name}`,
            message: `Kritische Broadcast-Rate von ${Math.round(r.snmpMetrics.broadcastPps)} pps auf ${r.sw.name} (${r.snmpMetrics.stormPortName || 'Bridge'}).`,
            details: {
              IP: r.sw.ip,
              BroadcastRate: `${Math.round(r.snmpMetrics.broadcastPps)} pps`,
              Port: r.snmpMetrics.stormPortName || 'unbekannt',
            },
          });
        }
        if (r.sw.tempC >= 35 && this.webhookManager) {
          void this.webhookManager.dispatchAlert({
            type: 'highTemp',
            severity: r.sw.tempC >= 70 ? 'error' : 'warning',
            deviceName: r.sw.name,
            title: `Hohe Temperatur: ${r.sw.name} (${r.sw.tempC}°C)`,
            message: `Hardware-Temperatur auf ${r.sw.name} (${r.sw.ip}) beträgt ${r.sw.tempC}°C.`,
            temperatureC: r.sw.tempC,
            details: {
              IP: r.sw.ip,
              Temperatur: `${r.sw.tempC}°C`,
              CPU: `${r.sw.cpuLoad}%`,
            },
          });
        }
        this.latestSnmpMetrics[sw.id] = r.snmpMetrics;
        for (const p of r.sw.ports) {
          if (p.enabled && p.linkUp) {
            aggregateRxMbps += p.rxMbps;
            aggregateTxMbps += p.txMbps;
          }
        }
        return r.sw;
      });

      if (onlinePolled > 0) {
        this.throughputHistory = [
          ...this.throughputHistory.slice(-47),
          {
            time: sampleTime,
            rxGbps: Number((aggregateRxMbps / 1000).toFixed(3)),
            txGbps: Number((aggregateTxMbps / 1000).toFixed(3)),
          },
        ];
      }

      const polledAt = new Date().toISOString();
      this.pollCycles += 1;
      this.lastPollAt = polledAt;
      this.lastPollDurationMs = Date.now() - started;

      if (options?.persistToDisk !== false && Array.isArray(diskState.switches) && list.length > 0) {
        // Re-read freshest disk state to avoid clobbering concurrent user edits to VLANs/windows
        const freshest = this.readState();
        const freshestSwitches = Array.isArray(freshest.switches) ? freshest.switches : [];
        const updatedMap = new Map(updatedSwitches.map((s) => [s.id, s]));
        freshest.switches = freshestSwitches.map((sw) => updatedMap.get(sw.id) ?? sw);
        this.writeStateAtomic(freshest);
      }

      this.broadcast('telemetry', {
        polledAt,
        switches: updatedSwitches,
        snmpMetricsMap: this.latestSnmpMetrics,
        throughputHistory: this.throughputHistory,
        status: this.getStatus(),
      });

      return {
        polledAt,
        results,
        snmpMetricsMap: this.latestSnmpMetrics,
        throughputHistory: this.throughputHistory,
      };
    } finally {
      this.pollInFlight = false;
    }
  }

  /**
   * Hardwired server-side maintenance window scheduler: checks enabled windows every 30s
   * against the configured timezone and runs real RouterOS backups + upgrades on schedule.
   */
  public async evaluateScheduledMaintenanceWindows(): Promise<void> {
    this.schedulerTicks += 1;
    this.lastSchedulerCheckAt = new Date().toISOString();

    const state = this.readState();
    const windows = Array.isArray(state.maintenanceWindows)
      ? state.maintenanceWindows
      : [];
    const switches = Array.isArray(state.switches) ? state.switches : [];
    if (windows.length === 0 || switches.length === 0) return;

    const tz = state.setupProfile?.timezone || process.env.TZ || 'Europe/Berlin';
    const clock = getLocalClockInTimeZone(tz);

    for (const win of windows) {
      if (!win.enabled) continue;
      if (this.runningMaintenanceIds.has(win.id)) continue;
      if (win.lastRunDate === clock.isoDate) continue;

      const dayMatches =
        win.dayOfWeek === 'Täglich' || win.dayOfWeek === clock.weekday;
      if (!dayMatches) continue;

      if (!isWithinTimeWindow(clock.hhmm, win.startTime, win.endTime)) continue;

      const targets = resolveMaintenanceTargets(win, switches);
      if (targets.length === 0) continue;

      await this.runMaintenanceWindowNow(win.id, 'scheduled', clock.isoDate);
    }
  }

  /**
   * Executes a maintenance window directly on the server daemon:
   * creates real local .rsc snapshot in data/backups/ + RouterOS /system/backup/save,
   * runs rolling or parallel RouterOS upgrades on target switches, logs real ClusterEvents,
   * persists state atomically, and pushes live SSE updates to connected browsers.
   */
  public async runMaintenanceWindowNow(
    windowId: string,
    trigger: 'manual' | 'scheduled' = 'manual',
    overrideRunDate?: string
  ): Promise<{
    ok: boolean;
    backupFile?: string;
    succeeded: number;
    failed: number;
    results: Array<{
      switchId: string;
      switchName: string;
      ok: boolean;
      status?: string;
      latestVersion?: string;
      error?: string;
    }>;
  }> {
    if (this.runningMaintenanceIds.has(windowId)) {
      throw new Error('Wartungsfenster wird bereits aktiv ausgeführt.');
    }

    const state = this.readState();
    const windows = Array.isArray(state.maintenanceWindows)
      ? state.maintenanceWindows
      : [];
    const switches = Array.isArray(state.switches) ? state.switches : [];
    const vlans = Array.isArray(state.vlans) ? state.vlans : [];
    const apiConfig = state.apiConfig ?? DEFAULT_API_CONFIG;
    const win = windows.find((w) => w.id === windowId);

    if (!win) {
      throw new Error('Wartungsfenster nicht im Controller-Speicher gefunden.');
    }

    const targets = resolveMaintenanceTargets(win, switches);
    if (targets.length === 0) {
      throw new Error('Keine aktiven Ziel-Switche für dieses Wartungsfenster vorhanden.');
    }

    this.runningMaintenanceIds.add(windowId);
    const tz = state.setupProfile?.timezone || process.env.TZ || 'Europe/Berlin';
    const runDate = overrideRunDate ?? getLocalClockInTimeZone(tz).isoDate;
    const siteVlans = vlans.filter((v) => v.siteId === win.siteId);

    try {
      let backupFilename: string | undefined = win.lastBackupFile;
      const newEvents: ClusterEvent[] = [];

      if (win.createBackupBeforeReboot) {
        this.ensureDirs();
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        const safeSite = win.siteId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24);
        const safeFw = win.targetFirmware.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 24);
        backupFilename = `${safeSite}-pre-reboot-${safeFw}-${stamp}.rsc`;
        const backupPath = path.resolve(this.backupDir, backupFilename);
        if (!backupPath.startsWith(this.backupDir + path.sep)) {
          throw new Error('Ungültiger Backup-Dateipfad.');
        }

        const header = [
          `# StrataFi Controller Server-Daemon Pre-Reboot Backup`,
          `# Wartungsfenster: ${win.name} (${trigger === 'scheduled' ? 'Zeitgesteuert' : 'Manuell'})`,
          `# Ziel-Firmware: ${win.targetFirmware}`,
          `# Switche: ${targets.map((s) => `${s.name} (${s.ip})`).join(', ')}`,
          '',
        ].join('\n');

        const body = targets
          .map((sw) => buildSwitchRscBackup(sw, siteVlans))
          .join('\n\n# ============================================================\n\n');

        fs.writeFileSync(backupPath, `${header}\n${body}\n`, {
          encoding: 'utf-8',
          mode: 0o600,
        });

        newEvents.push({
          id: `evt-${Date.now()}-bak`,
          siteId: win.siteId,
          timestamp: nowGermanLabel(),
          severity: 'success',
          category: 'System',
          deviceName: 'StrataFi Daemon',
          message: `Pre-Reboot Backup „${backupFilename}“ auf dem Controller archiviert (${targets.length} Switche).`,
        });
      }

      const executeSwitchUpgrade = async (sw: MikroTikSwitch) => {
        const target = this.hwCredsStore.resolveTargetForSwitch(sw, apiConfig);
        try {
          const outcome = await upgradeSwitchHardware(target, {
            withPreRebootBackup: win.createBackupBeforeReboot,
            backupName: `stratafi-mw-${sw.name.toLowerCase()}`,
          });
          newEvents.push({
            id: `evt-${Date.now()}-${sw.id}`,
            siteId: sw.siteId,
            timestamp: nowGermanLabel(),
            severity: 'success',
            category: 'Firmware',
            deviceName: sw.name,
            message: `Wartungsfenster „${win.name}“ (${
              trigger === 'scheduled' ? 'Auto' : 'Manuell'
            }): ${outcome.message}`,
          });
          return {
            switchId: sw.id,
            switchName: sw.name,
            ok: true,
            status: outcome.status,
            latestVersion: outcome.latestVersion,
          };
        } catch (err) {
          const errMsg =
            err instanceof Error ? err.message : 'Firmware-Update fehlgeschlagen';
          newEvents.push({
            id: `evt-${Date.now()}-${sw.id}-err`,
            siteId: sw.siteId,
            timestamp: nowGermanLabel(),
            severity: 'critical',
            category: 'Firmware',
            deviceName: sw.name,
            message: `Wartungsfenster „${win.name}“ fehlgeschlagen: ${errMsg}`,
          });
          return {
            switchId: sw.id,
            switchName: sw.name,
            ok: false,
            error: errMsg,
          };
        }
      };

      const results: Array<{
        switchId: string;
        switchName: string;
        ok: boolean;
        status?: string;
        latestVersion?: string;
        error?: string;
      }> = [];

      if (win.rollingUpdate) {
        for (const sw of targets) {
          results.push(await executeSwitchUpgrade(sw));
        }
      } else {
        const parallel = await Promise.all(targets.map((sw) => executeSwitchUpgrade(sw)));
        results.push(...parallel);
      }

      // Persist updated maintenance window metadata + real events atomically
      const freshest = this.readState();
      const freshWindows = Array.isArray(freshest.maintenanceWindows)
        ? freshest.maintenanceWindows
        : [];
      freshest.maintenanceWindows = freshWindows.map((m) =>
        m.id === windowId
          ? {
              ...m,
              lastRunAt: nowGermanLabel(),
              lastRunDate: runDate,
              lastBackupFile: backupFilename,
            }
          : m
      );
      const freshEvents = Array.isArray(freshest.events) ? freshest.events : [];
      freshest.events = [...newEvents, ...freshEvents].slice(0, 120);
      this.writeStateAtomic(freshest);

      this.broadcast('maintenance', {
        windowId,
        trigger,
        backupFile: backupFilename,
        maintenanceWindows: freshest.maintenanceWindows,
        events: freshest.events,
        results,
      });

      const succeeded = results.filter((r) => r.ok).length;
      const failed = results.length - succeeded;
      if (failed > 0 && this.webhookManager) {
        const failedNames = results
          .filter((r) => !r.ok)
          .map((r) => `${r.switchName} (${r.error || 'Fehler'})`)
          .join(', ');
        void this.webhookManager.dispatchAlert({
          type: 'maintenanceFailed',
          severity: 'error',
          deviceName: win.name,
          title: `Wartungsfenster fehlgeschlagen: ${win.name}`,
          message: `${failed} von ${results.length} Switchen konnten im Wartungsfenster „${win.name}“ nicht aktualisiert werden: ${failedNames}`,
          details: {
            Erfolgreich: succeeded,
            Fehlgeschlagen: failed,
            ZielFirmware: win.targetFirmware,
            Auslöser: trigger === 'scheduled' ? 'Zeitplan' : 'Manuell',
          },
        });
      }
      return {
        ok: true,
        backupFile: backupFilename,
        succeeded,
        failed,
        results,
      };
    } finally {
      this.runningMaintenanceIds.delete(windowId);
    }
  }
}
