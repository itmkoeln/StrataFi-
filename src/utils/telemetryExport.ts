import { ClusterSite, MikroTikSwitch, ThroughputPoint } from '../types/cluster';
import { calcSwitchPoeDraw, calcSwitchThroughputMbps } from './routerosGenerator';
import { downloadAuditedFile } from './auditedExport';

export interface TelemetrySummary {
  online: number;
  total: number;
  totalPorts: number;
  activePorts: number;
  totalPoeDraw: number;
  totalPoeBudget: number;
  totalClients: number;
  rxGbps: number;
  txGbps: number;
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  void downloadAuditedFile(filename, content, mimeType);
}

function escapeCsvCell(value: string | number | boolean | undefined): string {
  const str = value === undefined ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportDashboardTelemetryJson(params: {
  site: ClusterSite;
  timeRange: '1h' | '24h' | '7d';
  summary: TelemetrySummary;
  trafficHistory: ThroughputPoint[];
  switches: MikroTikSwitch[];
}): void {
  const { site, timeRange, summary, trafficHistory, switches } = params;
  const exportedAt = new Date().toISOString();

  const payload = {
    exportedAt,
    site,
    timeRange,
    summary,
    trafficHistory,
    switches: switches.map((sw) => {
      const traffic = calcSwitchThroughputMbps(sw);
      const poeDrawWatts = calcSwitchPoeDraw(sw);
      const activePorts = sw.ports.filter((p) => p.enabled && p.linkUp).length;
      return {
        id: sw.id,
        name: sw.name,
        model: sw.model,
        role: sw.role,
        status: sw.status,
        ip: sw.ip,
        mac: sw.mac,
        firmware: sw.firmware,
        uptimeSeconds: sw.uptimeSeconds,
        cpuLoadPct: sw.cpuLoad,
        ramUsedPct: sw.ramUsedPct,
        tempC: sw.tempC,
        fanRpm: sw.fanRpm,
        activePorts,
        totalPorts: sw.ports.length,
        clientsCount: sw.clientsCount,
        poeDrawWatts,
        poeBudgetWatts: sw.poeBudgetWatts,
        rxMbps: traffic.rx,
        txMbps: traffic.tx,
        activePortTelemetry: sw.ports
          .filter((p) => p.enabled && p.linkUp)
          .map((p) => ({
            name: p.name,
            label: p.label,
            media: p.media,
            speed: p.speed,
            nativeVlan: p.nativeVlan,
            taggedVlans: p.taggedVlans,
            rxMbps: p.rxMbps,
            txMbps: p.txMbps,
            poeWatts: p.poeWatts,
            connectedDevice: p.connectedDevice ?? null,
            sfpModule: p.sfpModule ?? null,
            sfpTempC: p.sfpTempC ?? null,
            sfpRxDbm: p.sfpRxDbm ?? null,
            sfpTxDbm: p.sfpTxDbm ?? null,
          })),
      };
    }),
  };

  const stamp = exportedAt.slice(0, 19).replace(/[:T]/g, '-');
  triggerDownload(
    `stratafi-telemetrie-${site.id}-${timeRange}-${stamp}.json`,
    JSON.stringify(payload, null, 2),
    'application/json;charset=utf-8'
  );
}

export function exportDashboardTelemetryCsv(params: {
  site: ClusterSite;
  timeRange: '1h' | '24h' | '7d';
  summary: TelemetrySummary;
  trafficHistory: ThroughputPoint[];
  switches: MikroTikSwitch[];
}): void {
  const { site, timeRange, summary, trafficHistory, switches } = params;
  const exportedAt = new Date().toISOString();
  const lines: string[] = [];

  // Cluster Summary Section
  lines.push('Abschnitt,Standort,Zeitraum,Exportiert_UTC,Switche_Online,Switche_Gesamt,Aktive_Ports,Ports_Gesamt,Endgeraete,RX_Gbit_s,TX_Gbit_s,PoE_Last_W,PoE_Budget_W');
  lines.push(
    [
      'Cluster_Uebersicht',
      site.name,
      timeRange,
      exportedAt,
      summary.online,
      summary.total,
      summary.activePorts,
      summary.totalPorts,
      summary.totalClients,
      summary.rxGbps,
      summary.txGbps,
      summary.totalPoeDraw,
      summary.totalPoeBudget,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  lines.push('');

  // Traffic Time Series Section
  lines.push('Abschnitt,Zeitpunkt,RX_Gbit_s,TX_Gbit_s,Gesamt_Gbit_s');
  trafficHistory.forEach((pt) => {
    lines.push(
      [
        'Traffic_Verlauf',
        pt.time,
        pt.rxGbps,
        pt.txGbps,
        Number((pt.rxGbps + pt.txGbps).toFixed(2)),
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  });

  lines.push('');

  // Per-Switch Live Hardware & Traffic Telemetry Section
  lines.push(
    'Abschnitt,Hostname,Modell,Rolle,Status,IP_Adresse,RouterOS,CPU_Prozent,RAM_Prozent,Temperatur_C,Luefter_RPM,Aktive_Ports,Ports_Gesamt,PoE_Last_W,PoE_Budget_W,RX_Mbit_s,TX_Mbit_s,Endgeraete'
  );
  switches.forEach((sw) => {
    const traffic = calcSwitchThroughputMbps(sw);
    const poeDraw = calcSwitchPoeDraw(sw);
    const activePorts = sw.ports.filter((p) => p.enabled && p.linkUp).length;
    lines.push(
      [
        'Switch_Telemetrie',
        sw.name,
        sw.model,
        sw.role,
        sw.status,
        sw.ip,
        sw.firmware,
        sw.cpuLoad,
        sw.ramUsedPct,
        sw.tempC,
        sw.fanRpm,
        activePorts,
        sw.ports.length,
        poeDraw,
        sw.poeBudgetWatts,
        traffic.rx,
        traffic.tx,
        sw.clientsCount,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  });

  const stamp = exportedAt.slice(0, 19).replace(/[:T]/g, '-');
  // Prepend UTF-8 BOM for clean Excel compatibility with German umlauts
  triggerDownload(
    `stratafi-telemetrie-${site.id}-${timeRange}-${stamp}.csv`,
    '\uFEFF' + lines.join('\n'),
    'text/csv;charset=utf-8'
  );
}
