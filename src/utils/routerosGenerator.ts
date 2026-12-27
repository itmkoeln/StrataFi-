import { MikroTikSwitch, VlanNetwork } from '../types/cluster';
import { downloadAuditedFile } from './auditedExport';

/**
 * Generates authentic MikroTik RouterOS v7 bridge, VLAN filtering,
 * LACP bonding, and PoE configuration script (.rsc) from live switch state.
 */
export function generateSwitchRouterOsScript(
  sw: MikroTikSwitch,
  vlans: VlanNetwork[]
): string {
  const lines: string[] = [];
  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);

  lines.push(`# StrataFi Cluster Controller — RouterOS v7 Konfiguration`);
  lines.push(`# Gerät: ${sw.name} (${sw.model}) | IP: ${sw.ip}`);
  lines.push(`# Generiert am: ${timestamp} UTC`);
  lines.push('');

  // System identity
  lines.push(`/system identity`);
  lines.push(`set name="${sw.name}"`);
  lines.push('');

  // Bridge + RSTP + VLAN Filtering
  const priorityHex = '0x' + sw.rstpPriority.toString(16).padStart(4, '0');
  lines.push(`/interface bridge`);
  lines.push(
    `add name=bridge1 protocol-mode=rstp priority=${priorityHex} vlan-filtering=yes igmp-snooping=yes comment="StrataFi Managed Cluster Bridge"`
  );

  // MLAG configuration if part of MLAG pair
  if (sw.mlagClusterId) {
    const peerPort = sw.ports.find((p) => p.lagGroup === 'mlag-peer');
    if (peerPort) {
      lines.push(`/interface bridge mlag`);
      lines.push(
        `set bridge=bridge1 peer-port=${peerPort.name} comment="${sw.mlagClusterId}"`
      );
    }
  }
  lines.push('');

  // Bonding / LACP groups
  const lagGroups = new Map<string, string[]>();
  sw.ports.forEach((p) => {
    if (p.lagGroup && p.lagGroup !== 'mlag-peer') {
      const list = lagGroups.get(p.lagGroup) ?? [];
      list.push(p.name);
      lagGroups.set(p.lagGroup, list);
    }
  });

  if (lagGroups.size > 0) {
    lines.push(`/interface bonding`);
    lagGroups.forEach((slaves, bondName) => {
      lines.push(
        `add name=${bondName} mode=802.3ad lacp-rate=1sec transmit-hash-policy=layer-2-and-3 slaves=${slaves.join(',')}`
      );
    });
    lines.push('');
  }

  // Ethernet port admin status & comments
  lines.push(`/interface ethernet`);
  sw.ports.forEach((p) => {
    const disabledStr = p.enabled ? 'no' : 'yes';
    const comment = p.label ? ` comment="${p.label.replace(/"/g, "'")}"` : '';
    lines.push(`set [ find default-name=${p.name} ] disabled=${disabledStr}${comment}`);
  });
  lines.push('');

  // PoE configuration if capable
  const poePorts = sw.ports.filter((p) => p.poeCapable);
  if (poePorts.length > 0) {
    lines.push(`/interface ethernet poe`);
    poePorts.forEach((p) => {
      lines.push(`set ${p.name} poe-out=${p.poeMode}`);
    });
    lines.push('');
  }

  // Bridge ports with PVID & STP Edge
  lines.push(`/interface bridge port`);
  const addedBonds = new Set<string>();
  sw.ports.forEach((p) => {
    if (p.lagGroup && p.lagGroup !== 'mlag-peer') {
      if (!addedBonds.has(p.lagGroup)) {
        addedBonds.add(p.lagGroup);
        lines.push(
          `add bridge=bridge1 interface=${p.lagGroup} pvid=${p.nativeVlan} edge=no hw=yes`
        );
      }
      return;
    }
    const edgeStr = p.stpEdge ? 'yes' : 'no';
    const horizon = p.isolation ? ' horizon=10' : '';
    lines.push(
      `add bridge=bridge1 interface=${p.name} pvid=${p.nativeVlan} edge=${edgeStr} hw=yes${horizon}`
    );
  });
  lines.push('');

  // Bridge VLAN table
  lines.push(`/interface bridge vlan`);
  vlans.forEach((v) => {
    const taggedSet = new Set<string>();
    const untaggedSet = new Set<string>();

    // Management VLAN needs bridge1 CPU interface tagged
    if (v.vlanId === 10) {
      taggedSet.add('bridge1');
    }

    sw.ports.forEach((p) => {
      const iface =
        p.lagGroup && p.lagGroup !== 'mlag-peer' ? p.lagGroup : p.name;
      if (p.nativeVlan === v.vlanId) {
        untaggedSet.add(iface);
      }
      if (p.taggedVlans.includes(v.vlanId)) {
        taggedSet.add(iface);
      }
    });

    if (taggedSet.size > 0 || untaggedSet.size > 0) {
      const taggedPart =
        taggedSet.size > 0 ? ` tagged=${Array.from(taggedSet).join(',')}` : '';
      const untaggedPart =
        untaggedSet.size > 0
          ? ` untagged=${Array.from(untaggedSet).join(',')}`
          : '';
      lines.push(
        `add bridge=bridge1 vlan-ids=${v.vlanId}${taggedPart}${untaggedPart} comment="${v.name}"`
      );
    }
  });
  lines.push('');

  // Management VLAN interface & REST API
  lines.push(`/interface vlan`);
  lines.push(`add interface=bridge1 name=vlan10-mgmt vlan-id=10`);
  lines.push(`/ip address`);
  lines.push(`add address=${sw.ip}/24 interface=vlan10-mgmt`);
  lines.push(`/ip service`);
  lines.push(`set www-ssl disabled=${sw.restApiEnabled ? 'no' : 'yes'}`);

  return lines.join('\n');
}

export function downloadTextFile(filename: string, content: string): void {
  void downloadAuditedFile(filename, content, 'text/plain;charset=utf-8');
}

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}T ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function calcSwitchPoeDraw(sw: MikroTikSwitch): number {
  return Number(
    sw.ports.reduce((sum, p) => sum + (p.enabled && p.linkUp ? p.poeWatts : 0), 0).toFixed(1)
  );
}

export function calcSwitchThroughputMbps(sw: MikroTikSwitch): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const p of sw.ports) {
    if (p.enabled && p.linkUp) {
      rx += p.rxMbps;
      tx += p.txMbps;
    }
  }
  return { rx: Math.round(rx), tx: Math.round(tx) };
}
