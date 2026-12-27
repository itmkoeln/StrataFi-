import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type {
  DiscoveredMikroTikDevice,
  MikroTikSwitch,
  PoeMode,
  PortMediaType,
  PortSpeed,
  RestApiConfig,
  SnmpV3Config,
  SwitchPort,
  SwitchRole,
  SwitchSnmpMetrics,
  VlanNetwork,
} from '../src/types/cluster.ts';

export interface SwitchConnectionTarget {
  ip: string;
  protocol: 'https' | 'http';
  port: number;
  username: string;
  password: string;
  verifyTls: boolean;
}

interface StoredSwitchCreds {
  username?: string;
  password?: string;
  protocol?: 'https' | 'http';
  port?: number;
  verifyTls?: boolean;
}

interface StoredSnmpV3Creds {
  authKey: string;
  privKey: string;
  port: number;
}

interface StoredHardwareCredentials {
  defaultUsername: string;
  defaultPassword: string;
  perSwitch: Record<string, StoredSwitchCreds>;
  snmpV3?: StoredSnmpV3Creds;
}

interface CounterSnapshot {
  timestampMs: number;
  ports: Record<
    string,
    {
      rxBytes: number;
      txBytes: number;
      rxPackets: number;
      txPackets: number;
      rxBroadcast: number;
      rxMulticast: number;
      rxErrors: number;
      txDrops: number;
    }
  >;
}

const counterHistory = new Map<string, CounterSnapshot>();

/**
 * Validates an IPv4 address for a physical MikroTik switch on the LAN/management network.
 * Explicitly blocks loopback (127.0.0.0/8), unspecified (0.0.0.0/8), link-local/metadata
 * (169.254.0.0/16), multicast (224.0.0.0/4), and reserved ranges.
 */
export function validateSwitchIp(ip: string): { ok: boolean; error?: string } {
  const trimmed = ip.trim();
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Ungültige IPv4-Adresse für MikroTik Switch.' };
  }
  const octets = match.slice(1).map((n) => Number(n));
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return { ok: false, error: 'IPv4-Oktette müssen zwischen 0 und 255 liegen.' };
  }
  const [a, b] = octets;
  if (a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224) {
    return {
      ok: false,
      error: 'Loopback-, Link-Local- oder reservierte Zieladressen sind nicht zulässig.',
    };
  }
  return { ok: true };
}

export class HardwareCredentialsStore {
  private readonly dataDir: string;
  private readonly credsFile: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.credsFile = path.resolve(this.dataDir, 'stratafi-hardware-creds.json');
    if (!this.credsFile.startsWith(this.dataDir + path.sep)) {
      throw new Error('Ungültiger Pfad für Hardware-Zugangsdaten.');
    }
  }

  private readAll(): StoredHardwareCredentials {
    try {
      if (!fs.existsSync(this.credsFile)) {
        return { defaultUsername: 'admin', defaultPassword: '', perSwitch: {} };
      }
      const raw = fs.readFileSync(this.credsFile, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StoredHardwareCredentials>;
      return {
        defaultUsername:
          typeof parsed.defaultUsername === 'string' ? parsed.defaultUsername : 'admin',
        defaultPassword:
          typeof parsed.defaultPassword === 'string' ? parsed.defaultPassword : '',
        perSwitch:
          parsed.perSwitch && typeof parsed.perSwitch === 'object' ? parsed.perSwitch : {},
        snmpV3:
          parsed.snmpV3 && typeof parsed.snmpV3 === 'object'
            ? {
                authKey:
                  typeof parsed.snmpV3.authKey === 'string' ? parsed.snmpV3.authKey : '',
                privKey:
                  typeof parsed.snmpV3.privKey === 'string' ? parsed.snmpV3.privKey : '',
                port:
                  typeof parsed.snmpV3.port === 'number' &&
                  Number.isInteger(parsed.snmpV3.port) &&
                  parsed.snmpV3.port >= 1 &&
                  parsed.snmpV3.port <= 65535
                    ? parsed.snmpV3.port
                    : 161,
              }
            : { authKey: '', privKey: '', port: 161 },
      };
    } catch {
      return {
        defaultUsername: 'admin',
        defaultPassword: '',
        perSwitch: {},
        snmpV3: { authKey: '', privKey: '', port: 161 },
      };
    }
  }

  private writeAll(data: StoredHardwareCredentials): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    const tmp = path.resolve(this.dataDir, `stratafi-hw-creds.${Date.now()}.tmp`);
    if (!tmp.startsWith(this.dataDir + path.sep)) {
      throw new Error('Ungültiger Speicherpfad.');
    }
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.renameSync(tmp, this.credsFile);
  }

  public getSummary(): {
    defaultConfigured: boolean;
    defaultUsername: string;
    switchIdsWithOverrides: string[];
    snmpCredsConfigured: boolean;
    snmpPort: number;
  } {
    const all = this.readAll();
    return {
      defaultConfigured: all.defaultPassword.length > 0,
      defaultUsername: all.defaultUsername,
      switchIdsWithOverrides: Object.keys(all.perSwitch),
      snmpCredsConfigured: Boolean(all.snmpV3 && all.snmpV3.authKey.length > 0),
      snmpPort: all.snmpV3?.port ?? 161,
    };
  }

  public getSnmpV3Credentials(): StoredSnmpV3Creds {
    const all = this.readAll();
    return {
      authKey: all.snmpV3?.authKey ?? '',
      privKey: all.snmpV3?.privKey ?? '',
      port: all.snmpV3?.port ?? 161,
    };
  }

  public setSnmpV3Credentials(creds: {
    authKey?: string;
    privKey?: string;
    port?: number;
  }): void {
    const all = this.readAll();
    const existing = all.snmpV3 ?? { authKey: '', privKey: '', port: 161 };
    all.snmpV3 = {
      authKey:
        typeof creds.authKey === 'string' && creds.authKey.length > 0
          ? creds.authKey.slice(0, 256)
          : existing.authKey,
      privKey:
        typeof creds.privKey === 'string' && creds.privKey.length > 0
          ? creds.privKey.slice(0, 256)
          : existing.privKey,
      port:
        typeof creds.port === 'number' &&
        Number.isInteger(creds.port) &&
        creds.port >= 1 &&
        creds.port <= 65535
          ? creds.port
          : existing.port,
    };
    this.writeAll(all);
  }

  public setDefaultCredentials(username: string, password?: string): void {
    const all = this.readAll();
    if (username.trim()) {
      all.defaultUsername = username.trim().slice(0, 64);
    }
    if (typeof password === 'string' && password.length > 0) {
      all.defaultPassword = password.slice(0, 256);
    }
    this.writeAll(all);
  }

  public setSwitchCredentials(switchId: string, creds: StoredSwitchCreds): void {
    const all = this.readAll();
    const existing = all.perSwitch[switchId] ?? {};
    all.perSwitch[switchId] = {
      ...existing,
      ...creds,
    };
    this.writeAll(all);
  }

  public removeSwitchCredentials(switchId: string): void {
    const all = this.readAll();
    if (switchId in all.perSwitch) {
      delete all.perSwitch[switchId];
      this.writeAll(all);
    }
  }

  public resolveTargetForSwitch(
    sw: MikroTikSwitch,
    apiConfig: RestApiConfig
  ): SwitchConnectionTarget {
    const all = this.readAll();
    const ov = all.perSwitch[sw.id];
    const protocol = ov?.protocol ?? sw.apiProtocol ?? apiConfig.protocol ?? 'https';
    const port = ov?.port ?? sw.apiPort ?? apiConfig.port ?? (protocol === 'https' ? 443 : 80);
    const username =
      ov?.username ?? sw.apiUsername ?? apiConfig.username ?? all.defaultUsername ?? 'admin';
    const password = ov?.password ?? all.defaultPassword ?? '';
    const verifyTls = ov?.verifyTls ?? apiConfig.verifyTls ?? false;

    return {
      ip: sw.ip,
      protocol,
      port,
      username,
      password,
      verifyTls,
    };
  }
}

/**
 * Parses MikroTik uptime strings like "12w3d4h5m6s" into total seconds.
 */
export function parseRouterOsUptime(raw: unknown): number {
  if (typeof raw !== 'string') return 0;
  let total = 0;
  const regex = /(\d+)([wdhms])/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    const val = Number(m[1]);
    switch (m[2]) {
      case 'w':
        total += val * 7 * 86400;
        break;
      case 'd':
        total += val * 86400;
        break;
      case 'h':
        total += val * 3600;
        break;
      case 'm':
        total += val * 60;
        break;
      case 's':
        total += val;
        break;
    }
  }
  return total;
}

function parseBool(v: unknown): boolean {
  return v === true || v === 'true' || v === 'yes';
}

function parseNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[^0-9.-]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function classifyMedia(name: string): PortMediaType {
  const lower = name.toLowerCase();
  if (lower.startsWith('qsfp')) return 'qsfp+';
  if (lower.startsWith('sfp')) return 'sfp+';
  return 'rj45';
}

function classifyMaxSpeed(media: PortMediaType, name: string): Exclude<PortSpeed, 'down'> {
  if (media === 'qsfp+') return '40G';
  if (media === 'sfp+') return name.toLowerCase().includes('sfpplus') ? '10G' : '1G';
  return '1G';
}

function normalizeLinkSpeed(raw: unknown, running: boolean, fallbackMax: Exclude<PortSpeed, 'down'>): PortSpeed {
  if (!running) return 'down';
  if (typeof raw !== 'string' || !raw) return fallbackMax;
  const s = raw.toLowerCase();
  if (s.includes('40g') || s.includes('100g')) return '40G';
  if (s.includes('10g') || s.includes('25g')) return '10G';
  if (s.includes('2.5g') || s.includes('5g')) return '2.5G';
  if (s.includes('1g')) return '1G';
  if (s.includes('100m')) return '100M';
  return fallbackMax;
}

function classifySeries(model: string): MikroTikSwitch['series'] {
  const upper = model.toUpperCase();
  if (upper.startsWith('CRS5')) return 'CRS5xx';
  if (upper.startsWith('CRS3')) return 'CRS3xx';
  if (upper.startsWith('CSS6')) return 'CSS6xx';
  return 'RouterOS';
}

function parseVlanList(raw: unknown): number[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const result: number[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.includes('-')) {
      const [startStr, endStr] = trimmed.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (Number.isInteger(start) && Number.isInteger(end) && end >= start && end - start <= 256) {
        for (let v = start; v <= end; v += 1) result.push(v);
      }
    } else {
      const n = Number(trimmed);
      if (Number.isInteger(n) && n >= 1 && n <= 4094) result.push(n);
    }
  }
  return result;
}

/**
 * Low-level RouterOS v7 REST API request over HTTP/HTTPS with Basic Auth.
 * Only accepts explicit `/rest/...` paths and blocks redirects.
 */
export async function routerOsRestRequest<T = unknown>(
  target: SwitchConnectionTarget,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  restPath: string,
  body?: unknown,
  timeoutMs = 5000
): Promise<T> {
  const ipCheck = validateSwitchIp(target.ip);
  if (!ipCheck.ok) {
    throw new Error(ipCheck.error);
  }
  if (!restPath.startsWith('/rest/')) {
    throw new Error('Ungültiger RouterOS REST-Pfad.');
  }
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
    throw new Error('Ungültiger RouterOS API-Port.');
  }

  const serializedBody = body !== undefined ? JSON.stringify(body) : undefined;
  const authHeader = `Basic ${Buffer.from(`${target.username}:${target.password}`, 'utf-8').toString('base64')}`;

  return new Promise<T>((resolve, reject) => {
    const transport = target.protocol === 'https' ? https : http;
    const req = transport.request(
      {
        hostname: target.ip,
        port: target.port,
        path: restPath,
        method,
        timeout: timeoutMs,
        rejectUnauthorized: target.protocol === 'https' ? target.verifyTls : undefined,
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
          ...(serializedBody !== undefined
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(serializedBody, 'utf-8'),
              }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const text = Buffer.concat(chunks).toString('utf-8');

          if (status >= 300 && status < 400) {
            reject(new Error(`Weiterleitung (HTTP ${status}) von ${target.ip} wurde abgelehnt.`));
            return;
          }
          if (status === 401 || status === 403) {
            reject(new Error(`Authentifizierung fehlgeschlagen (HTTP ${status}) — bitte RouterOS Benutzername/Passwort prüfen.`));
            return;
          }
          if (status < 200 || status >= 300) {
            let detail = text.slice(0, 180);
            try {
              const parsed = JSON.parse(text) as { detail?: string; message?: string };
              detail = parsed.detail || parsed.message || detail;
            } catch {
              // keep raw detail
            }
            reject(new Error(`RouterOS REST Fehler (HTTP ${status}): ${detail || 'Unbekannter Fehler'}`));
            return;
          }

          if (!text.trim()) {
            resolve(undefined as T);
            return;
          }
          try {
            resolve(JSON.parse(text) as T);
          } catch {
            resolve(text as unknown as T);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Zeitüberschreitung (${timeoutMs} ms) bei Verbindung zu ${target.ip}:${target.port}.`));
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') {
        reject(
          new Error(
            `Verbindung zu ${target.ip}:${target.port} abgelehnt (ist der RouterOS Dienst "${target.protocol === 'https' ? 'www-ssl' : 'www'}" aktiviert?).`
          )
        );
      } else if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') {
        reject(new Error(`Switch ${target.ip} ist im lokalen Netzwerk nicht erreichbar.`));
      } else {
        reject(new Error(`Verbindungsfehler zu ${target.ip}: ${err.message}`));
      }
    });

    if (serializedBody !== undefined) {
      req.write(serializedBody);
    }
    req.end();
  });
}

async function safeGet<T>(target: SwitchConnectionTarget, restPath: string, fallback: T): Promise<T> {
  try {
    return await routerOsRestRequest<T>(target, 'GET', restPath);
  } catch {
    return fallback;
  }
}

/**
 * Probes a physical MikroTik RouterOS v7 switch and returns a complete hardware-backed
 * MikroTikSwitch + SwitchSnmpMetrics snapshot.
 */
export async function probeAndPollSwitch(params: {
  target: SwitchConnectionTarget;
  existingSwitch?: MikroTikSwitch;
  siteId: string;
  role?: SwitchRole;
  locationRack?: string;
  uplinkSwitchId?: string;
  snmpConfig: SnmpV3Config;
}): Promise<{ sw: MikroTikSwitch; snmpMetrics: SwitchSnmpMetrics; pollDurationMs: number }> {
  const { target, existingSwitch, siteId, role, locationRack, uplinkSwitchId, snmpConfig } = params;
  const startedMs = Date.now();

  // Required core endpoints — fail fast if switch is unreachable or auth is wrong
  const [identityObj, resourceObj] = await Promise.all([
    routerOsRestRequest<Record<string, unknown>>(target, 'GET', '/rest/system/identity'),
    routerOsRestRequest<Record<string, unknown>>(target, 'GET', '/rest/system/resource'),
  ]);

  // Supplementary hardware tables (some RouterOS platforms omit health/poe/routerboard)
  const [
    routerboardObj,
    healthArr,
    ethArr,
    ifaceArr,
    poeArr,
    bridgeArr,
    bridgePortArr,
    bridgeVlanArr,
    bridgeHostArr,
    updateObj,
  ] = await Promise.all([
    safeGet<Record<string, unknown>>(target, '/rest/system/routerboard', {}),
    safeGet<Record<string, unknown>[]>(target, '/rest/system/health', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/ethernet', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/ethernet/poe', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge/port', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge/vlan', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge/host', []),
    safeGet<Record<string, unknown>>(target, '/rest/system/package/update', {}),
  ]);

  const pollDurationMs = Math.max(1, Date.now() - startedMs);
  const now = new Date();
  const timeLabel = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  const identityName =
    typeof identityObj?.name === 'string' && identityObj.name.trim()
      ? identityObj.name.trim()
      : existingSwitch?.name ?? `MikroTik-${target.ip}`;

  const boardModel =
    (typeof routerboardObj?.model === 'string' && routerboardObj.model) ||
    (typeof resourceObj?.['board-name'] === 'string' && String(resourceObj['board-name'])) ||
    existingSwitch?.model ||
    'MikroTik RouterOS';

  const serial =
    (typeof routerboardObj?.['serial-number'] === 'string' && routerboardObj['serial-number']) ||
    existingSwitch?.serial ||
    '—';

  const firmwareRaw =
    typeof resourceObj?.version === 'string' ? resourceObj.version.split(' ')[0] : existingSwitch?.firmware ?? '7.x';
  const latestFw =
    (typeof updateObj?.['latest-version'] === 'string' && updateObj['latest-version'].split(' ')[0]) ||
    firmwareRaw;

  const uptimeSeconds = parseRouterOsUptime(resourceObj?.uptime);
  const cpuLoad = Math.round(parseNum(resourceObj?.['cpu-load'], 0));
  const totalMem = parseNum(resourceObj?.['total-memory'], 0);
  const freeMem = parseNum(resourceObj?.['free-memory'], 0);
  const ramUsedPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;

  // Parse temperature & fan from /rest/system/health
  let tempC = 0;
  let fanRpm = 0;
  const healthList = Array.isArray(healthArr) ? healthArr : [];
  for (const h of healthList) {
    const metricName = String(h?.name ?? '').toLowerCase();
    const val = parseNum(h?.value, 0);
    if ((metricName.includes('temp') || metricName === 'board-temperature1') && val > tempC) {
      tempC = Math.round(val);
    }
    if (metricName.includes('fan') && metricName.includes('speed') && val > fanRpm) {
      fanRpm = Math.round(val);
    }
  }

  // Bridge & STP info
  const primaryBridge = Array.isArray(bridgeArr) && bridgeArr.length > 0 ? bridgeArr[0] : null;
  const bridgeName = typeof primaryBridge?.name === 'string' ? primaryBridge.name : 'bridge';
  const rstpPriorityHex = typeof primaryBridge?.priority === 'string' ? primaryBridge.priority : '0x8000';
  const rstpPriority = Number.parseInt(rstpPriorityHex, 16) || 32768;

  // Map bridge ports -> PVID, edge, horizon
  const bridgePortByName = new Map<string, Record<string, unknown>>();
  for (const bp of Array.isArray(bridgePortArr) ? bridgePortArr : []) {
    if (typeof bp?.interface === 'string') {
      bridgePortByName.set(bp.interface, bp);
    }
  }

  // Map tagged VLANs per interface name from /rest/interface/bridge/vlan
  const taggedByIface = new Map<string, Set<number>>();
  for (const bv of Array.isArray(bridgeVlanArr) ? bridgeVlanArr : []) {
    const vlanIds = parseVlanList(bv?.['vlan-ids']);
    const taggedList = typeof bv?.tagged === 'string' ? bv.tagged.split(',').map((s) => s.trim()) : [];
    for (const ifName of taggedList) {
      if (!ifName) continue;
      const set = taggedByIface.get(ifName) ?? new Set<number>();
      vlanIds.forEach((v) => set.add(v));
      taggedByIface.set(ifName, set);
    }
  }

  // Map PoE settings and live draw
  const poeByName = new Map<string, Record<string, unknown>>();
  const poePortNames: string[] = [];
  for (const poe of Array.isArray(poeArr) ? poeArr : []) {
    if (typeof poe?.name === 'string') {
      poeByName.set(poe.name, poe);
      poePortNames.push(poe.name);
    }
  }

  // Query live PoE draw in a single RouterOS REST monitor call if PoE ports exist
  const poeMonitorByName = new Map<string, Record<string, unknown>>();
  if (poePortNames.length > 0) {
    try {
      const poeMon = await routerOsRestRequest<Record<string, unknown>[]>(
        target,
        'POST',
        '/rest/interface/ethernet/poe/monitor',
        { numbers: poePortNames.join(','), once: true },
        4000
      );
      for (const item of Array.isArray(poeMon) ? poeMon : []) {
        if (typeof item?.name === 'string') {
          poeMonitorByName.set(item.name, item);
        }
      }
    } catch {
      // Some models do not support batch poe monitor
    }
  }

  // Map general /rest/interface stats by name
  const ifaceByName = new Map<string, Record<string, unknown>>();
  for (const ifc of Array.isArray(ifaceArr) ? ifaceArr : []) {
    if (typeof ifc?.name === 'string') {
      ifaceByName.set(ifc.name, ifc);
    }
  }

  // Map FDB client counts per port from /rest/interface/bridge/host
  const clientsByPort = new Map<string, number>();
  let totalLearnedMacs = 0;
  for (const host of Array.isArray(bridgeHostArr) ? bridgeHostArr : []) {
    if (parseBool(host?.local)) continue;
    totalLearnedMacs += 1;
    if (typeof host?.['on-interface'] === 'string') {
      const k = host['on-interface'];
      clientsByPort.set(k, (clientsByPort.get(k) ?? 0) + 1);
    }
  }

  const switchId =
    existingSwitch?.id ??
    `sw-${target.ip.replace(/\./g, '-')}-${Date.now().toString(36).slice(-4)}`;

  const prevSnap = counterHistory.get(switchId);
  const elapsedSec = prevSnap ? Math.max(0.5, (Date.now() - prevSnap.timestampMs) / 1000) : 0;
  const nextSnapPorts: CounterSnapshot['ports'] = {};

  let primaryMac = existingSwitch?.mac ?? '00:00:00:00:00:00';
  let sumRxBytesPerSec = 0;
  let sumTxBytesPerSec = 0;
  let sumBroadcastPps = 0;
  let sumMulticastPps = 0;
  let sumErrorsPerMin = 0;
  let sumDiscardsPerMin = 0;
  let sumTotalPps = 0;
  let stormCandidatePort: string | undefined;
  let maxPortBroadcastPps = 0;

  const existingPortsByName = new Map<string, SwitchPort>();
  for (const ep of existingSwitch?.ports ?? []) {
    existingPortsByName.set(ep.name, ep);
  }

  const ethernetList = Array.isArray(ethArr) ? ethArr : [];
  const ports: SwitchPort[] = ethernetList.map((eth, idx) => {
    const name = String(eth?.name ?? `ether${idx + 1}`);
    if (idx === 0 && typeof eth?.['mac-address'] === 'string') {
      primaryMac = eth['mac-address'];
    }
    const prevPort = existingPortsByName.get(name);
    const ifc = ifaceByName.get(name) ?? {};
    const bp = bridgePortByName.get(name);
    const poe = poeByName.get(name);
    const poeMon = poeMonitorByName.get(name);

    const media = classifyMedia(name);
    const maxSpeed = classifyMaxSpeed(media, name);
    const enabled = !parseBool(eth?.disabled);
    const linkUp = enabled && (parseBool(eth?.running) || parseBool(ifc?.running));
    const speed = normalizeLinkSpeed(eth?.speed, linkUp, maxSpeed);

    const rxBytes = parseNum(eth?.['rx-bytes'] ?? ifc?.['rx-byte'], 0);
    const txBytes = parseNum(eth?.['tx-bytes'] ?? ifc?.['tx-byte'], 0);
    const rxPackets = parseNum(eth?.['rx-packet'] ?? ifc?.['rx-packet'], 0);
    const txPackets = parseNum(eth?.['tx-packet'] ?? ifc?.['tx-packet'], 0);
    const rxBroadcast = parseNum(eth?.['rx-broadcast'], 0);
    const txBroadcast = parseNum(eth?.['tx-broadcast'], 0);
    const rxMulticast = parseNum(eth?.['rx-multicast'], 0);
    const txMulticast = parseNum(eth?.['tx-multicast'], 0);
    const rxFcsErrors = parseNum(eth?.['rx-fcs-error'] ?? ifc?.['rx-error'], 0);
    const rxDrops = parseNum(eth?.['rx-drop'] ?? ifc?.['rx-drop'], 0);
    const txDrops = parseNum(eth?.['tx-drop'] ?? ifc?.['tx-drop'], 0);
    const rxPause = parseNum(eth?.['rx-pause'], 0);

    nextSnapPorts[name] = {
      rxBytes,
      txBytes,
      rxPackets,
      txPackets,
      rxBroadcast,
      rxMulticast,
      rxErrors: rxFcsErrors + rxDrops,
      txDrops,
    };

    let rxBytesPerSec = 0;
    let txBytesPerSec = 0;
    let rxPps = 0;
    let txPps = 0;

    if (prevSnap && elapsedSec > 0 && prevSnap.ports[name]) {
      const p0 = prevSnap.ports[name];
      const dRxB = Math.max(0, rxBytes - p0.rxBytes);
      const dTxB = Math.max(0, txBytes - p0.txBytes);
      const dRxP = Math.max(0, rxPackets - p0.rxPackets);
      const dTxP = Math.max(0, txPackets - p0.txPackets);
      const dBc = Math.max(0, rxBroadcast - p0.rxBroadcast);
      const dMc = Math.max(0, rxMulticast - p0.rxMulticast);
      const dErr = Math.max(0, rxFcsErrors + rxDrops - p0.rxErrors);
      const dDisc = Math.max(0, txDrops - p0.txDrops);

      rxBytesPerSec = dRxB / elapsedSec;
      txBytesPerSec = dTxB / elapsedSec;
      rxPps = Math.round(dRxP / elapsedSec);
      txPps = Math.round(dTxP / elapsedSec);

      const portBcPps = Math.round(dBc / elapsedSec);
      if (portBcPps > maxPortBroadcastPps) {
        maxPortBroadcastPps = portBcPps;
        stormCandidatePort = name;
      }

      sumRxBytesPerSec += rxBytesPerSec;
      sumTxBytesPerSec += txBytesPerSec;
      sumBroadcastPps += portBcPps;
      sumMulticastPps += Math.round(dMc / elapsedSec);
      sumErrorsPerMin += Math.round((dErr / elapsedSec) * 60);
      sumDiscardsPerMin += Math.round((dDisc / elapsedSec) * 60);
      sumTotalPps += rxPps + txPps;
    }

    const rxMbps = Number(((rxBytesPerSec * 8) / 1_000_000).toFixed(2));
    const txMbps = Number(((txBytesPerSec * 8) / 1_000_000).toFixed(2));

    const poeCapable = poe !== undefined;
    const rawPoeMode = String(poe?.['poe-out'] ?? 'off');
    const poeMode: PoeMode =
      rawPoeMode === 'auto-on' || rawPoeMode === 'forced-on' ? rawPoeMode : 'off';
    const poeWatts = poeMon ? Number(parseNum(poeMon['poe-out-power'], 0).toFixed(1)) : 0;
    const poeVoltage = poeMon ? Number(parseNum(poeMon['poe-out-voltage'], 0).toFixed(1)) : 0;
    const poeCurrentMa = poeMon ? Math.round(parseNum(poeMon['poe-out-current'], 0)) : 0;
    const poeStatus = typeof poeMon?.['poe-out-status'] === 'string' ? poeMon['poe-out-status'] : undefined;

    const nativeVlan = bp ? parseNum(bp.pvid, 1) : 1;
    const taggedVlans = Array.from(taggedByIface.get(name) ?? []).sort((a, b) => a - b);
    const stpEdge = bp ? String(bp.edge ?? 'auto') === 'yes' : media === 'rj45';
    const isolation = bp ? bp.horizon !== undefined && String(bp.horizon) !== 'none' && String(bp.horizon) !== '' : false;

    const prevPacketHist = prevPort?.packetHistory ?? [];
    const nextPacketHist = [
      ...prevPacketHist.slice(-23),
      {
        label: timeLabel,
        rxKpps: Number((rxPps / 1000).toFixed(3)),
        txKpps: Number((txPps / 1000).toFixed(3)),
      },
    ];

    const prevPoeHist = prevPort?.poeHistory ?? [];
    const nextPoeHist = [
      ...prevPoeHist.slice(-23),
      { label: timeLabel, watts: poeWatts },
    ];

    const learnedHere = clientsByPort.get(name) ?? 0;

    return {
      id: `${switchId}-${name}`,
      index: idx + 1,
      name,
      label: typeof eth?.comment === 'string' ? eth.comment : prevPort?.label ?? '',
      media,
      enabled,
      linkUp,
      speed,
      maxSpeed,
      poeCapable,
      poeMode,
      poeWatts,
      nativeVlan,
      taggedVlans,
      profileId: prevPort?.profileId,
      lagGroup: prevPort?.lagGroup,
      stpEdge,
      isolation,
      rxMbps,
      txMbps,
      connectedDevice: learnedHere > 0 ? `${learnedHere} MAC-Einträge` : prevPort?.connectedDevice,
      rxBytes,
      txBytes,
      rxPackets,
      txPackets,
      rxPps,
      txPps,
      rxBroadcast,
      txBroadcast,
      rxMulticast,
      txMulticast,
      rxFcsErrors,
      rxDrops,
      txDrops,
      rxPause,
      poeVoltage,
      poeCurrentMa,
      poeStatus,
      packetHistory: nextPacketHist,
      poeHistory: nextPoeHist,
    };
  });

  counterHistory.set(switchId, {
    timestampMs: Date.now(),
    ports: nextSnapPorts,
  });

  // Estimate PoE budget if hardware reports PoE ports
  const poeCapableCount = ports.filter((p) => p.poeCapable).length;
  const inferredPoeBudget =
    existingSwitch?.poeBudgetWatts ??
    (poeCapableCount >= 24 ? 450 : poeCapableCount >= 8 ? 140 : poeCapableCount > 0 ? 120 : 0);

  const errorRatePct =
    sumTotalPps > 0
      ? Number((((sumErrorsPerMin / 60) / sumTotalPps) * 100).toFixed(3))
      : 0;

  const stormStatus: SwitchSnmpMetrics['stormStatus'] =
    sumBroadcastPps >= snmpConfig.broadcastStormThresholdPps
      ? 'storm'
      : sumBroadcastPps >= snmpConfig.broadcastStormThresholdPps * 0.72
        ? 'elevated'
        : 'normal';

  const status: MikroTikSwitch['status'] =
    tempC >= 65 || stormStatus === 'storm' ? 'warning' : 'online';

  const sw: MikroTikSwitch = {
    id: switchId,
    siteId: existingSwitch?.siteId ?? siteId,
    name: identityName,
    model: boardModel,
    series: classifySeries(boardModel),
    role: role ?? existingSwitch?.role ?? 'Access',
    status,
    ip: target.ip,
    mac: primaryMac,
    serial,
    firmware: firmwareRaw,
    latestFirmware: latestFw,
    uptimeSeconds,
    cpuLoad,
    ramUsedPct,
    tempC,
    fanRpm,
    poeBudgetWatts: inferredPoeBudget,
    rstpPriority,
    isRootBridge: rstpPriority <= 4096,
    mlagClusterId: existingSwitch?.mlagClusterId,
    uplinkSwitchId: uplinkSwitchId ?? existingSwitch?.uplinkSwitchId,
    uplinkPortName: existingSwitch?.uplinkPortName,
    downlinkPortName: existingSwitch?.downlinkPortName,
    locationRack: locationRack ?? existingSwitch?.locationRack ?? 'Rack 01',
    clientsCount: totalLearnedMacs,
    configDirty: existingSwitch?.configDirty ?? false,
    restApiEnabled: true,
    apiProtocol: target.protocol,
    apiPort: target.port,
    apiUsername: target.username,
    bridgeName,
    lastPolledAt: timeLabel,
    lastError: undefined,
    ports,
  };

  const snmpMetrics: SwitchSnmpMetrics = {
    switchId,
    rxBytesPerSec: Math.round(sumRxBytesPerSec),
    txBytesPerSec: Math.round(sumTxBytesPerSec),
    inErrorsPerMin: sumErrorsPerMin,
    outDiscardsPerMin: sumDiscardsPerMin,
    errorRatePct,
    broadcastPps: sumBroadcastPps,
    multicastPps: sumMulticastPps,
    stormStatus,
    stormPortName: stormStatus !== 'normal' ? stormCandidatePort : undefined,
    lastPollDurationMs: pollDurationMs,
    lastPolledAt: timeLabel,
    historyBytesPerSec: [Math.round(sumRxBytesPerSec + sumTxBytesPerSec)],
    telemetrySource: 'routeros-rest',
  };

  return { sw, snmpMetrics, pollDurationMs };
}

/**
 * Applies port changes directly to physical MikroTik hardware via RouterOS v7 REST API.
 */
export async function applyPortPatchToHardware(
  target: SwitchConnectionTarget,
  portName: string,
  patch: Partial<SwitchPort>
): Promise<void> {
  // 1. Ethernet comment / disabled state
  const ethPayload: Record<string, string> = {};
  if (typeof patch.enabled === 'boolean') {
    ethPayload.disabled = patch.enabled ? 'false' : 'true';
  }
  if (typeof patch.label === 'string') {
    ethPayload.comment = patch.label;
  }
  if (Object.keys(ethPayload).length > 0) {
    await routerOsRestRequest(
      target,
      'PATCH',
      `/rest/interface/ethernet/${encodeURIComponent(portName)}`,
      ethPayload
    );
  }

  // 2. PoE mode
  if (patch.poeMode) {
    try {
      await routerOsRestRequest(
        target,
        'PATCH',
        `/rest/interface/ethernet/poe/${encodeURIComponent(portName)}`,
        { 'poe-out': patch.poeMode }
      );
    } catch {
      // Non-PoE port — ignore gracefully
    }
  }

  // 3. Bridge port PVID / STP Edge / Horizon Isolation
  if (
    patch.nativeVlan !== undefined ||
    patch.stpEdge !== undefined ||
    patch.isolation !== undefined
  ) {
    const bpList = await safeGet<Record<string, unknown>[]>(
      target,
      '/rest/interface/bridge/port',
      []
    );
    const bp = bpList.find((item) => item?.interface === portName);
    if (bp && typeof bp['.id'] === 'string') {
      const bpPayload: Record<string, string> = {};
      if (typeof patch.nativeVlan === 'number') {
        bpPayload.pvid = String(patch.nativeVlan);
      }
      if (typeof patch.stpEdge === 'boolean') {
        bpPayload.edge = patch.stpEdge ? 'yes' : 'no';
      }
      if (typeof patch.isolation === 'boolean') {
        bpPayload.horizon = patch.isolation ? '10' : 'none';
      }
      await routerOsRestRequest(
        target,
        'PATCH',
        `/rest/interface/bridge/port/${encodeURIComponent(bp['.id'])}`,
        bpPayload
      );
    }
  }
}

export async function powerCyclePoeHardware(
  target: SwitchConnectionTarget,
  portName: string
): Promise<void> {
  await routerOsRestRequest(target, 'POST', '/rest/interface/ethernet/poe/power-cycle', {
    numbers: portName,
    duration: '5s',
  });
}

export async function resetPortCountersHardware(
  target: SwitchConnectionTarget,
  portName: string
): Promise<void> {
  await routerOsRestRequest(target, 'POST', '/rest/interface/reset-counters', {
    numbers: portName,
  });
}

export async function rebootSwitchHardware(target: SwitchConnectionTarget): Promise<void> {
  await routerOsRestRequest(target, 'POST', '/rest/system/reboot', {});
}

export async function upgradeSwitchHardware(
  target: SwitchConnectionTarget,
  options: { withPreRebootBackup?: boolean; backupName?: string }
): Promise<{
  backupCreated: boolean;
  status: string;
  latestVersion: string;
  message: string;
}> {
  let backupCreated = false;
  if (options.withPreRebootBackup) {
    const safeName = (options.backupName || `stratafi-pre-upgrade-${Date.now()}`)
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .slice(0, 60);
    await routerOsRestRequest(target, 'POST', '/rest/system/backup/save', {
      name: safeName,
      'dont-encrypt': 'no',
    });
    backupCreated = true;
  }

  await routerOsRestRequest(
    target,
    'POST',
    '/rest/system/package/update/check-for-updates',
    {},
    10000
  );

  const pkgUpdate = await safeGet<Record<string, unknown>>(
    target,
    '/rest/system/package/update',
    {}
  );
  const installedVersion =
    typeof pkgUpdate?.['installed-version'] === 'string'
      ? pkgUpdate['installed-version']
      : '';
  const latestVersion =
    typeof pkgUpdate?.['latest-version'] === 'string'
      ? pkgUpdate['latest-version']
      : installedVersion;
  const rawStatus =
    typeof pkgUpdate?.status === 'string' ? pkgUpdate.status : 'checked';

  if (latestVersion && installedVersion && latestVersion === installedVersion) {
    return {
      backupCreated,
      status: rawStatus || 'System ist bereits aktuell',
      latestVersion,
      message: `RouterOS ${installedVersion} ist bereits auf dem neuesten Stand.`,
    };
  }

  await routerOsRestRequest(
    target,
    'POST',
    '/rest/system/package/update/install',
    {},
    10000
  );

  return {
    backupCreated,
    status: rawStatus || 'Update installiert & Neustart ausgelöst',
    latestVersion,
    message: `RouterOS Update${latestVersion ? ` auf ${latestVersion}` : ''} auf Hardware angestoßen.`,
  };
}

export async function syncSwitchClusterConfig(
  target: SwitchConnectionTarget,
  sw: MikroTikSwitch,
  vlans: VlanNetwork[],
  autoBackupBeforePush: boolean
): Promise<{ backupCreated: boolean; appliedPorts: number; appliedVlans: number }> {
  let backupCreated = false;
  if (autoBackupBeforePush) {
    const safeName = `stratafi-sync-${sw.name.toLowerCase().replace(/[^a-z0-9-]/g, '')}-${Date.now().toString(36)}`;
    await routerOsRestRequest(target, 'POST', '/rest/system/backup/save', {
      name: safeName.slice(0, 60),
    });
    backupCreated = true;
  }

  // Update Bridge RSTP priority & VLAN filtering
  const bridges = await safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge', []);
  const primaryBridge = bridges[0];
  if (primaryBridge && typeof primaryBridge['.id'] === 'string') {
    const hexPrio = `0x${sw.rstpPriority.toString(16).padStart(4, '0')}`;
    await routerOsRestRequest(
      target,
      'PATCH',
      `/rest/interface/bridge/${encodeURIComponent(primaryBridge['.id'])}`,
      {
        priority: hexPrio,
        'vlan-filtering': 'yes',
      }
    );
  }

  // Sync bridge VLAN entries
  const bridgeName = sw.bridgeName || (typeof primaryBridge?.name === 'string' ? primaryBridge.name : 'bridge');
  const existingVlans = await safeGet<Record<string, unknown>[]>(
    target,
    '/rest/interface/bridge/vlan',
    []
  );
  let appliedVlans = 0;

  for (const vlan of vlans) {
    const taggedPorts = sw.ports
      .filter((p) => p.taggedVlans.includes(vlan.vlanId))
      .map((p) => p.name);
    const untaggedPorts = sw.ports
      .filter((p) => p.nativeVlan === vlan.vlanId)
      .map((p) => p.name);
    const taggedField = [bridgeName, ...taggedPorts].join(',');
    const untaggedField = untaggedPorts.join(',');

    const existing = existingVlans.find(
      (ev) => String(ev?.['vlan-ids']) === String(vlan.vlanId)
    );
    if (existing && typeof existing['.id'] === 'string') {
      await routerOsRestRequest(
        target,
        'PATCH',
        `/rest/interface/bridge/vlan/${encodeURIComponent(existing['.id'])}`,
        {
          tagged: taggedField,
          untagged: untaggedField,
          comment: `StrataFi: ${vlan.name}`,
        }
      );
    } else {
      await routerOsRestRequest(target, 'PUT', '/rest/interface/bridge/vlan', {
        bridge: bridgeName,
        'vlan-ids': String(vlan.vlanId),
        tagged: taggedField,
        untagged: untaggedField,
        comment: `StrataFi: ${vlan.name}`,
      });
    }
    appliedVlans += 1;
  }

  return { backupCreated, appliedPorts: sw.ports.length, appliedVlans };
}

export async function mitigateBroadcastStormHardware(
  target: SwitchConnectionTarget,
  portName: string
): Promise<void> {
  // Isolate port via bridge horizon & set broadcast storm protection
  await applyPortPatchToHardware(target, portName, { isolation: true });
  try {
    await routerOsRestRequest(
      target,
      'PATCH',
      `/rest/interface/ethernet/${encodeURIComponent(portName)}`,
      { 'rx-flow-control': 'auto', 'tx-flow-control': 'auto' }
    );
  } catch {
    // Ignore optional flow-control error on unsupported models
  }
}

/**
 * Real MikroTik Neighbor Discovery Protocol (MNDP, UDP 5678) LAN scanner.
 * Broadcasts a 4-byte MNDP probe packet and parses real TLV replies from physical MikroTik switches.
 */
function parseMndpPacket(buf: Buffer, remoteIp: string): DiscoveredMikroTikDevice | null {
  if (buf.length < 8) return null;
  let offset = 4; // Skip 4-byte MNDP header
  let mac = '';
  let identity = '';
  let version = '';
  let platform = '';
  let board = '';
  let interfaceName = '';
  let ip = remoteIp;
  let uptimeSeconds: number | undefined;

  while (offset + 4 <= buf.length) {
    const tlvType = buf.readUInt16BE(offset);
    const tlvLen = buf.readUInt16BE(offset + 2);
    offset += 4;
    if (offset + tlvLen > buf.length) break;
    const val = buf.subarray(offset, offset + tlvLen);
    offset += tlvLen;

    switch (tlvType) {
      case 0x0001:
        if (val.length === 6) {
          mac = Array.from(val)
            .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
            .join(':');
        }
        break;
      case 0x0005:
        identity = val.toString('utf-8').replace(/\0/g, '').trim();
        break;
      case 0x0007:
        version = val.toString('utf-8').replace(/\0/g, '').trim();
        break;
      case 0x0008:
        platform = val.toString('utf-8').replace(/\0/g, '').trim();
        break;
      case 0x000a:
        if (val.length === 4) {
          uptimeSeconds = val.readUInt32LE(0);
        }
        break;
      case 0x000c:
        board = val.toString('utf-8').replace(/\0/g, '').trim();
        break;
      case 0x0010:
        interfaceName = val.toString('utf-8').replace(/\0/g, '').trim();
        break;
      case 0x0011:
        if (val.length === 4) {
          ip = `${val[0]}.${val[1]}.${val[2]}.${val[3]}`;
        }
        break;
    }
  }

  if (!mac && !identity && !board) return null;
  return {
    mac: mac || '00:00:00:00:00:00',
    ip,
    identity: identity || board || ip,
    board: board || 'MikroTik',
    version: version || 'RouterOS',
    platform: platform || 'MikroTik',
    interfaceName: interfaceName || undefined,
    uptimeSeconds,
    discoveredAt: new Date().toISOString(),
  };
}

export async function discoverMndpDevices(timeoutMs = 1800): Promise<{
  devices: DiscoveredMikroTikDevice[];
  scannedMs: number;
  interfaceCount: number;
  packetCount: number;
}> {
  const started = Date.now();
  const found = new Map<string, DiscoveredMikroTikDevice>();
  let packetCount = 0;

  const ifaces = os.networkInterfaces();
  let interfaceCount = 0;
  for (const entries of Object.values(ifaces)) {
    for (const addr of entries ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) interfaceCount += 1;
    }
  }

  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve({
        devices: Array.from(found.values()),
        scannedMs: Date.now() - started,
        interfaceCount,
        packetCount,
      });
    };

    socket.on('error', () => finish());
    socket.on('message', (msg, rinfo) => {
      packetCount += 1;
      const parsed = parseMndpPacket(msg, rinfo.address);
      if (parsed) {
        const key = parsed.mac !== '00:00:00:00:00:00' ? parsed.mac : parsed.ip;
        found.set(key, parsed);
      }
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        const probe = Buffer.from([0x00, 0x00, 0x00, 0x00]);
        socket.send(probe, 0, probe.length, 5678, '255.255.255.255');
      } catch {
        // Broadcast may be unavailable in isolated container environments
      }
      setTimeout(finish, Math.max(400, Math.min(timeoutMs, 4000)));
    });
  });
}

// =========================================================================
// LIVE ROUTEROS CONFIG-DIFF & 1-CLICK HARDWARE ROLLBACK SNAPSHOTS
// =========================================================================

export interface ConfigDiffEntry {
  section: 'identity' | 'bridge' | 'port' | 'vlan';
  item: string;
  field: string;
  liveValue: string;
  desiredValue: string;
  action: 'add' | 'change' | 'remove';
  routerOsCommand: string;
}

export interface SwitchLiveDiffResult {
  switchId: string;
  switchName: string;
  switchIp: string;
  bridgeName: string;
  checkedAt: string;
  durationMs: number;
  inSync: boolean;
  totalChanges: number;
  entries: ConfigDiffEntry[];
}

export interface SwitchRollbackSnapshot {
  snapshotId: string;
  switchId: string;
  switchName: string;
  switchIp: string;
  bridgeName: string;
  reason: string;
  createdAt: string;
  sw: MikroTikSwitch;
  vlans: VlanNetwork[];
}

export interface SwitchRollbackSnapshotSummary {
  snapshotId: string;
  switchId: string;
  switchName: string;
  switchIp: string;
  bridgeName: string;
  reason: string;
  createdAt: string;
  portsCount: number;
  vlansCount: number;
}

function normalizeCsvList(val: unknown): string[] {
  if (typeof val !== 'string') return [];
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
}

function parseHexOrDecPriority(raw: unknown, fallback = 32768): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith('0x')) {
    const parsed = Number.parseInt(trimmed.slice(2), 16);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatPriorityHex(priority: number): string {
  return `0x${Math.max(0, Math.min(65535, Math.round(priority)))
    .toString(16)
    .padStart(4, '0')}`;
}

/**
 * Queries live physical MikroTik hardware state via RouterOS v7 REST API and computes a
 * structured line-by-line configuration diff against the desired StrataFi cluster state.
 */
export async function fetchSwitchLiveDiff(
  target: SwitchConnectionTarget,
  desiredSwitch: MikroTikSwitch,
  vlans: VlanNetwork[]
): Promise<SwitchLiveDiffResult> {
  const started = Date.now();
  const bridgeName = desiredSwitch.bridgeName || 'bridge';

  const [identityObj, bridges, ethernets, bridgePorts, bridgeVlans] = await Promise.all([
    routerOsRestRequest<Record<string, unknown>>(target, 'GET', '/rest/system/identity'),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/ethernet', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge/port', []),
    safeGet<Record<string, unknown>[]>(target, '/rest/interface/bridge/vlan', []),
  ]);

  const entries: ConfigDiffEntry[] = [];

  // 1. System Identity
  const liveIdentity =
    typeof identityObj?.name === 'string' ? identityObj.name.trim() : '';
  if (liveIdentity && desiredSwitch.name && liveIdentity !== desiredSwitch.name) {
    entries.push({
      section: 'identity',
      item: 'system-identity',
      field: 'name',
      liveValue: liveIdentity,
      desiredValue: desiredSwitch.name,
      action: 'change',
      routerOsCommand: `/system identity set name="${desiredSwitch.name}"`,
    });
  }

  // 2. Bridge RSTP Priority & VLAN Filtering
  const liveBridge =
    bridges.find((b) => String(b?.name || '') === bridgeName) ?? bridges[0];
  if (liveBridge) {
    const livePriority = parseHexOrDecPriority(liveBridge.priority, 32768);
    const desiredPriority = desiredSwitch.rstpPriority || 32768;
    if (livePriority !== desiredPriority) {
      entries.push({
        section: 'bridge',
        item: bridgeName,
        field: 'priority',
        liveValue: formatPriorityHex(livePriority),
        desiredValue: formatPriorityHex(desiredPriority),
        action: 'change',
        routerOsCommand: `/interface bridge set [find name="${bridgeName}"] priority=${formatPriorityHex(desiredPriority)}`,
      });
    }

    const liveVlanFilter = String(liveBridge['vlan-filtering'] ?? 'false') === 'true';
    if (!liveVlanFilter) {
      entries.push({
        section: 'bridge',
        item: bridgeName,
        field: 'vlan-filtering',
        liveValue: 'no',
        desiredValue: 'yes',
        action: 'change',
        routerOsCommand: `/interface bridge set [find name="${bridgeName}"] vlan-filtering=yes`,
      });
    }
  }

  // 3. Per-Port Ethernet & Bridge Port Config
  const ethByName = new Map<string, Record<string, unknown>>();
  for (const e of ethernets) {
    const name = String(e?.name || e?.['default-name'] || '');
    if (name) ethByName.set(name, e);
  }
  const bpByIface = new Map<string, Record<string, unknown>>();
  for (const bp of bridgePorts) {
    const iface = String(bp?.interface || '');
    if (iface) bpByIface.set(iface, bp);
  }

  for (const port of desiredSwitch.ports) {
    const liveEth = ethByName.get(port.name);
    if (liveEth) {
      const liveEnabled = String(liveEth.disabled ?? 'false') !== 'true';
      if (liveEnabled !== port.enabled) {
        entries.push({
          section: 'port',
          item: port.name,
          field: 'enabled',
          liveValue: liveEnabled ? 'aktiv' : 'deaktiviert',
          desiredValue: port.enabled ? 'aktiv' : 'deaktiviert',
          action: 'change',
          routerOsCommand: `/interface ethernet set [find default-name="${port.name}"] disabled=${port.enabled ? 'no' : 'yes'}`,
        });
      }

      const liveComment = String(liveEth.comment ?? '').trim();
      const desiredComment = (port.label || '').trim();
      if (liveComment !== desiredComment) {
        entries.push({
          section: 'port',
          item: port.name,
          field: 'comment',
          liveValue: liveComment || '(leer)',
          desiredValue: desiredComment || '(leer)',
          action: 'change',
          routerOsCommand: `/interface ethernet set [find default-name="${port.name}"] comment="${desiredComment.replace(/"/g, "'")}"`,
        });
      }
    }

    const liveBp = bpByIface.get(port.name);
    if (liveBp) {
      const livePvid = Number.parseInt(String(liveBp.pvid ?? '1'), 10) || 1;
      if (livePvid !== port.nativeVlan) {
        entries.push({
          section: 'port',
          item: port.name,
          field: 'pvid',
          liveValue: `VLAN ${livePvid}`,
          desiredValue: `VLAN ${port.nativeVlan}`,
          action: 'change',
          routerOsCommand: `/interface bridge port set [find interface="${port.name}"] pvid=${port.nativeVlan}`,
        });
      }

      const liveEdge = String(liveBp.edge ?? 'auto') === 'yes';
      if (liveEdge !== port.stpEdge) {
        entries.push({
          section: 'port',
          item: port.name,
          field: 'stp-edge',
          liveValue: liveEdge ? 'yes' : 'no',
          desiredValue: port.stpEdge ? 'yes' : 'no',
          action: 'change',
          routerOsCommand: `/interface bridge port set [find interface="${port.name}"] edge=${port.stpEdge ? 'yes' : 'no'}`,
        });
      }

      const liveIsolated = Boolean(liveBp.horizon && String(liveBp.horizon) !== 'none');
      if (liveIsolated !== port.isolation) {
        entries.push({
          section: 'port',
          item: port.name,
          field: 'isolation (horizon)',
          liveValue: liveIsolated ? 'isoliert (10)' : 'none',
          desiredValue: port.isolation ? 'isoliert (10)' : 'none',
          action: 'change',
          routerOsCommand: `/interface bridge port set [find interface="${port.name}"] horizon=${port.isolation ? '10' : 'none'}`,
        });
      }
    }
  }

  // 4. Bridge VLAN Table
  const vlanByVid = new Map<number, Record<string, unknown>>();
  for (const bv of bridgeVlans) {
    const rawVids = String(bv?.['vlan-ids'] ?? '');
    for (const part of rawVids.split(',')) {
      const vid = Number.parseInt(part.trim(), 10);
      if (Number.isInteger(vid) && vid > 0) {
        vlanByVid.set(vid, bv);
      }
    }
  }

  for (const vlan of vlans) {
    const desiredTagged = Array.from(
      new Set([
        bridgeName,
        ...desiredSwitch.ports
          .filter((p) => p.taggedVlans.includes(vlan.vlanId))
          .map((p) => p.name),
      ])
    ).sort();
    const desiredUntagged = desiredSwitch.ports
      .filter((p) => p.nativeVlan === vlan.vlanId)
      .map((p) => p.name)
      .sort();

    const liveVlan = vlanByVid.get(vlan.vlanId);
    if (!liveVlan) {
      entries.push({
        section: 'vlan',
        item: `VLAN ${vlan.vlanId} (${vlan.name})`,
        field: 'bridge-vlan',
        liveValue: '(nicht vorhanden)',
        desiredValue: `tagged=${desiredTagged.join(',')} untagged=${desiredUntagged.join(',') || '-'}`,
        action: 'add',
        routerOsCommand: `/interface bridge vlan add bridge="${bridgeName}" vlan-ids=${vlan.vlanId} tagged="${desiredTagged.join(',')}" untagged="${desiredUntagged.join(',')}" comment="StrataFi: ${vlan.name}"`,
      });
      continue;
    }

    const liveTagged = normalizeCsvList(liveVlan.tagged);
    const liveUntagged = normalizeCsvList(liveVlan.untagged);

    if (liveTagged.join(',') !== desiredTagged.join(',')) {
      entries.push({
        section: 'vlan',
        item: `VLAN ${vlan.vlanId} (${vlan.name})`,
        field: 'tagged',
        liveValue: liveTagged.join(', ') || '(keine)',
        desiredValue: desiredTagged.join(', ') || '(keine)',
        action: 'change',
        routerOsCommand: `/interface bridge vlan set [find vlan-ids=${vlan.vlanId}] tagged="${desiredTagged.join(',')}"`,
      });
    }

    if (liveUntagged.join(',') !== desiredUntagged.join(',')) {
      entries.push({
        section: 'vlan',
        item: `VLAN ${vlan.vlanId} (${vlan.name})`,
        field: 'untagged',
        liveValue: liveUntagged.join(', ') || '(keine)',
        desiredValue: desiredUntagged.join(', ') || '(keine)',
        action: 'change',
        routerOsCommand: `/interface bridge vlan set [find vlan-ids=${vlan.vlanId}] untagged="${desiredUntagged.join(',')}"`,
      });
    }
  }

  return {
    switchId: desiredSwitch.id,
    switchName: desiredSwitch.name,
    switchIp: desiredSwitch.ip,
    bridgeName,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    inSync: entries.length === 0,
    totalChanges: entries.length,
    entries,
  };
}

const MAX_SNAPSHOTS_PER_SWITCH = 15;

export class SwitchRollbackSnapshotStore {
  private readonly snapshotsDir: string;

  constructor(dataDir: string) {
    this.snapshotsDir = path.resolve(dataDir, 'snapshots');
    if (!this.snapshotsDir.startsWith(path.resolve(dataDir) + path.sep)) {
      throw new Error('Ungültiges Snapshot-Verzeichnis.');
    }
    fs.mkdirSync(this.snapshotsDir, { recursive: true, mode: 0o700 });
  }

  private safeId(raw: string): string {
    return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  }

  public saveSnapshot(
    sw: MikroTikSwitch,
    vlans: VlanNetwork[],
    reason: string
  ): SwitchRollbackSnapshotSummary {
    const safeSwitchId = this.safeId(sw.id);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const rand = crypto.randomBytes(3).toString('hex');
    const snapshotId = `${safeSwitchId}__${ts}_${rand}`;
    const filePath = path.resolve(this.snapshotsDir, `${snapshotId}.json`);
    if (!filePath.startsWith(this.snapshotsDir + path.sep)) {
      throw new Error('Ungültiger Snapshot-Pfad.');
    }

    const doc: SwitchRollbackSnapshot = {
      snapshotId,
      switchId: sw.id,
      switchName: sw.name,
      switchIp: sw.ip,
      bridgeName: sw.bridgeName || 'bridge',
      reason: reason.slice(0, 120),
      createdAt: new Date().toISOString(),
      sw,
      vlans,
    };

    fs.writeFileSync(filePath, JSON.stringify(doc, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    this.pruneOldSnapshots(safeSwitchId);

    return {
      snapshotId: doc.snapshotId,
      switchId: doc.switchId,
      switchName: doc.switchName,
      switchIp: doc.switchIp,
      bridgeName: doc.bridgeName,
      reason: doc.reason,
      createdAt: doc.createdAt,
      portsCount: sw.ports.length,
      vlansCount: vlans.length,
    };
  }

  private pruneOldSnapshots(safeSwitchId: string) {
    try {
      const files = fs
        .readdirSync(this.snapshotsDir)
        .filter((f) => f.startsWith(`${safeSwitchId}__`) && f.endsWith('.json'))
        .sort()
        .reverse();
      for (const stale of files.slice(MAX_SNAPSHOTS_PER_SWITCH)) {
        const full = path.resolve(this.snapshotsDir, stale);
        if (full.startsWith(this.snapshotsDir + path.sep)) {
          fs.unlinkSync(full);
        }
      }
    } catch {
      // ignore pruning error
    }
  }

  public listSnapshots(switchId: string): SwitchRollbackSnapshotSummary[] {
    const safeSwitchId = this.safeId(switchId);
    try {
      const files = fs
        .readdirSync(this.snapshotsDir)
        .filter((f) => f.startsWith(`${safeSwitchId}__`) && f.endsWith('.json'))
        .sort()
        .reverse();
      const out: SwitchRollbackSnapshotSummary[] = [];
      for (const f of files) {
        const full = path.resolve(this.snapshotsDir, f);
        if (!full.startsWith(this.snapshotsDir + path.sep)) continue;
        try {
          const parsed = JSON.parse(
            fs.readFileSync(full, 'utf-8')
          ) as SwitchRollbackSnapshot;
          out.push({
            snapshotId: parsed.snapshotId,
            switchId: parsed.switchId,
            switchName: parsed.switchName,
            switchIp: parsed.switchIp,
            bridgeName: parsed.bridgeName,
            reason: parsed.reason,
            createdAt: parsed.createdAt,
            portsCount: Array.isArray(parsed.sw?.ports) ? parsed.sw.ports.length : 0,
            vlansCount: Array.isArray(parsed.vlans) ? parsed.vlans.length : 0,
          });
        } catch {
          // skip corrupt snapshot
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  public getSnapshot(switchId: string, snapshotId: string): SwitchRollbackSnapshot | null {
    if (!/^[a-zA-Z0-9_-]+$/.test(snapshotId)) return null;
    const safeSwitchId = this.safeId(switchId);
    if (!snapshotId.startsWith(`${safeSwitchId}__`)) return null;
    const full = path.resolve(this.snapshotsDir, `${snapshotId}.json`);
    if (!full.startsWith(this.snapshotsDir + path.sep) || !fs.existsSync(full)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(full, 'utf-8')) as SwitchRollbackSnapshot;
    } catch {
      return null;
    }
  }
}

/**
 * Restores a previously saved pre-push configuration snapshot directly to physical
 * MikroTik hardware via RouterOS v7 REST API (1-Click Rollback).
 */
export async function rollbackSwitchHardware(
  target: SwitchConnectionTarget,
  snapshot: SwitchRollbackSnapshot
): Promise<{
  restoredPorts: number;
  restoredVlans: number;
  snapshotId: string;
  restoredAt: string;
}> {
  const outcome = await syncSwitchClusterConfig(
    target,
    snapshot.sw,
    snapshot.vlans,
    true
  );
  return {
    restoredPorts: outcome.appliedPorts,
    restoredVlans: outcome.appliedVlans,
    snapshotId: snapshot.snapshotId,
    restoredAt: new Date().toISOString(),
  };
}

