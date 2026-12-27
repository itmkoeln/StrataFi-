import snmp from 'net-snmp';
import { validateSwitchIp } from './mikrotikHardware.ts';
import type { SnmpV3Config, SwitchSnmpMetrics } from '../src/types/cluster.ts';

export interface SnmpV3SecretCredentials {
  authKey: string;
  privKey: string;
  port: number;
}

interface SnmpInterfaceSnapshot {
  timestampMs: number;
  interfaces: Record<
    string,
    {
      name: string;
      inOctets: bigint;
      outOctets: bigint;
      inBroadcast: bigint;
      inMulticast: bigint;
      inUcast: bigint;
      inErrors: bigint;
      outDiscards: bigint;
    }
  >;
}

const snmpSnapshots = new Map<string, SnmpInterfaceSnapshot>();

const OID_IF_X_TABLE = '1.3.6.1.2.1.31.1.1.1';
const OID_IF_TABLE = '1.3.6.1.2.1.2.2.1';

function parseCounterBigInt(val: unknown): bigint {
  if (typeof val === 'bigint') return val >= 0n ? val : 0n;
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return BigInt(Math.trunc(val));
  }
  if (Buffer.isBuffer(val)) {
    let result = 0n;
    for (let i = 0; i < val.length; i += 1) {
      result = (result << 8n) + BigInt(val[i]);
    }
    return result;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    return BigInt(val.trim());
  }
  return 0n;
}

function parseSnmpString(val: unknown, fallback: string): string {
  if (Buffer.isBuffer(val)) {
    const str = val.toString('utf-8').replace(/\0/g, '').trim();
    return str || fallback;
  }
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return fallback;
}

function mapAuthProtocol(proto: SnmpV3Config['authProtocol']): number {
  switch (proto) {
    case 'SHA512':
      return snmp.AuthProtocols.sha512;
    case 'SHA1':
      return snmp.AuthProtocols.sha;
    case 'SHA256':
    default:
      return snmp.AuthProtocols.sha256;
  }
}

function mapPrivProtocol(proto: SnmpV3Config['privProtocol']): number {
  switch (proto) {
    case 'AES128':
      return snmp.PrivProtocols.aes;
    case 'AES256':
    default:
      return snmp.PrivProtocols.aes256b;
  }
}

function queryTableColumns(
  session: snmp.SnmpSession,
  oid: string,
  columns: number[]
): Promise<snmp.TableResult> {
  return new Promise((resolve, reject) => {
    session.tableColumns(oid, columns, 20, (error, table) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(table ?? {});
    });
  });
}

function shortClock(): string {
  const d = new Date();
  return [
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join(':');
}

/**
 * Executes a real SNMPv3 (UDP 161) IF-MIB / 64-bit HC counter poll directly against
 * a physical MikroTik switch IP. Validates the target IP before opening any socket
 * and always closes the UDP session in finally.
 */
export async function pollSwitchSnmpV3(params: {
  switchId: string;
  ip: string;
  snmpConfig: SnmpV3Config;
  creds: SnmpV3SecretCredentials;
  previousHistory?: number[];
}): Promise<SwitchSnmpMetrics> {
  const ipCheck = validateSwitchIp(params.ip);
  if (!ipCheck.ok) {
    throw new Error(ipCheck.error || 'Ungültige Switch-IP für SNMPv3');
  }

  const securityName = params.snmpConfig.securityName.trim();
  if (!securityName) {
    throw new Error('SNMPv3 Security Name ist nicht konfiguriert.');
  }
  if (!params.creds.authKey) {
    throw new Error('SNMPv3 Auth-Passphrase ist auf dem Controller nicht hinterlegt.');
  }

  const usePriv =
    params.snmpConfig.securityLevel === 'authPriv' && params.creds.privKey.length > 0;

  const user: snmp.SnmpV3User = {
    name: securityName,
    level: usePriv ? snmp.SecurityLevel.authPriv : snmp.SecurityLevel.authNoPriv,
    authProtocol: mapAuthProtocol(params.snmpConfig.authProtocol),
    authKey: params.creds.authKey,
    ...(usePriv
      ? {
          privProtocol: mapPrivProtocol(params.snmpConfig.privProtocol),
          privKey: params.creds.privKey,
        }
      : {}),
  };

  const port =
    Number.isInteger(params.creds.port) && params.creds.port >= 1 && params.creds.port <= 65535
      ? params.creds.port
      : 161;

  const startedAt = Date.now();
  const session = snmp.createV3Session(params.ip, user, {
    port,
    version: snmp.Version3,
    timeout: 4000,
    retries: 1,
    transport: 'udp4',
  });

  try {
    // ifXTable: 1=ifName, 6=ifHCInOctets, 8=ifHCInMulticastPkts, 9=ifHCInBroadcastPkts, 10=ifHCOutOctets
    // ifTable: 11=ifInUcastPkts, 14=ifInErrors, 19=ifOutDiscards
    const [ifXTable, ifTable] = await Promise.all([
      queryTableColumns(session, OID_IF_X_TABLE, [1, 6, 8, 9, 10]),
      queryTableColumns(session, OID_IF_TABLE, [11, 14, 19]),
    ]);

    const nowMs = Date.now();
    const prev = snmpSnapshots.get(params.switchId);
    const deltaSec = prev ? Math.max(1, (nowMs - prev.timestampMs) / 1000) : 0;

    const currentInterfaces: SnmpInterfaceSnapshot['interfaces'] = {};
    let totalRxBytesPerSec = 0;
    let totalTxBytesPerSec = 0;
    let totalBroadcastPps = 0;
    let totalMulticastPps = 0;
    let totalInErrorsPerMin = 0;
    let totalOutDiscardsPerMin = 0;
    let totalPacketsDelta = 0;
    let totalErrorsDelta = 0;
    let topBroadcastPort: { name: string; pps: number } = { name: '', pps: 0 };

    const indices = new Set([...Object.keys(ifXTable), ...Object.keys(ifTable)]);

    for (const idx of indices) {
      const xRow = ifXTable[idx] ?? {};
      const iRow = ifTable[idx] ?? {};

      const name = parseSnmpString(xRow['1'], `if-${idx}`);
      const inOctets = parseCounterBigInt(xRow['6']);
      const inMulticast = parseCounterBigInt(xRow['8']);
      const inBroadcast = parseCounterBigInt(xRow['9']);
      const outOctets = parseCounterBigInt(xRow['10']);
      const inUcast = parseCounterBigInt(iRow['11']);
      const inErrors = parseCounterBigInt(iRow['14']);
      const outDiscards = parseCounterBigInt(iRow['19']);

      currentInterfaces[idx] = {
        name,
        inOctets,
        outOctets,
        inBroadcast,
        inMulticast,
        inUcast,
        inErrors,
        outDiscards,
      };

      const prevRow = prev?.interfaces[idx];
      if (prevRow && deltaSec > 0) {
        const dIn = inOctets >= prevRow.inOctets ? Number(inOctets - prevRow.inOctets) : 0;
        const dOut = outOctets >= prevRow.outOctets ? Number(outOctets - prevRow.outOctets) : 0;
        const dBcast =
          inBroadcast >= prevRow.inBroadcast ? Number(inBroadcast - prevRow.inBroadcast) : 0;
        const dMcast =
          inMulticast >= prevRow.inMulticast ? Number(inMulticast - prevRow.inMulticast) : 0;
        const dUcast = inUcast >= prevRow.inUcast ? Number(inUcast - prevRow.inUcast) : 0;
        const dErr = inErrors >= prevRow.inErrors ? Number(inErrors - prevRow.inErrors) : 0;
        const dDisc =
          outDiscards >= prevRow.outDiscards ? Number(outDiscards - prevRow.outDiscards) : 0;

        totalRxBytesPerSec += dIn / deltaSec;
        totalTxBytesPerSec += dOut / deltaSec;

        const bcastPps = dBcast / deltaSec;
        totalBroadcastPps += bcastPps;
        totalMulticastPps += dMcast / deltaSec;
        totalInErrorsPerMin += (dErr / deltaSec) * 60;
        totalOutDiscardsPerMin += (dDisc / deltaSec) * 60;
        totalPacketsDelta += dUcast + dBcast + dMcast;
        totalErrorsDelta += dErr + dDisc;

        if (bcastPps > topBroadcastPort.pps) {
          topBroadcastPort = { name, pps: bcastPps };
        }
      }
    }

    snmpSnapshots.set(params.switchId, {
      timestampMs: nowMs,
      interfaces: currentInterfaces,
    });

    const rxBytesPerSec = Math.round(totalRxBytesPerSec);
    const txBytesPerSec = Math.round(totalTxBytesPerSec);
    const broadcastPps = Math.round(totalBroadcastPps);
    const multicastPps = Math.round(totalMulticastPps);
    const errorRatePct =
      totalPacketsDelta > 0
        ? Number(((totalErrorsDelta / totalPacketsDelta) * 100).toFixed(3))
        : 0;

    const stormStatus: SwitchSnmpMetrics['stormStatus'] =
      broadcastPps >= params.snmpConfig.broadcastStormThresholdPps
        ? 'storm'
        : broadcastPps >= params.snmpConfig.broadcastStormThresholdPps * 0.72
          ? 'elevated'
          : 'normal';

    const history = [
      ...(params.previousHistory ?? []).slice(-15),
      rxBytesPerSec + txBytesPerSec,
    ];

    return {
      switchId: params.switchId,
      rxBytesPerSec,
      txBytesPerSec,
      inErrorsPerMin: Math.round(totalInErrorsPerMin),
      outDiscardsPerMin: Math.round(totalOutDiscardsPerMin),
      errorRatePct,
      broadcastPps,
      multicastPps,
      stormStatus,
      stormPortName:
        stormStatus === 'normal' ? undefined : topBroadcastPort.name || undefined,
      lastPollDurationMs: Math.max(1, Date.now() - startedAt),
      lastPolledAt: shortClock(),
      historyBytesPerSec: history,
      telemetrySource: 'snmpv3',
    };
  } finally {
    try {
      session.close();
    } catch {
      // Session already closed
    }
  }
}
