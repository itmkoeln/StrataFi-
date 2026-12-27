export type NavSection =
  | 'dashboard'
  | 'topology'
  | 'devices'
  | 'ports'
  | 'vlans'
  | 'routeros'
  | 'events'
  | 'controller';

export type SwitchRole = 'Core Master' | 'Core Backup' | 'Distribution' | 'Access' | 'Edge';

export type SwitchStatus =
  | 'online'
  | 'pending'
  | 'adopting'
  | 'upgrading'
  | 'warning'
  | 'offline';

export type PortMediaType = 'rj45' | 'sfp+' | 'qsfp+';

export type PortSpeed = 'down' | '100M' | '1G' | '2.5G' | '10G' | '40G';

export type PoeMode = 'off' | 'auto-on' | 'forced-on';

export interface SwitchPort {
  id: string;
  index: number;
  name: string; // e.g. ether1, sfp-sfpplus1, qsfpplus1-1
  label: string; // custom admin label e.g. "Uplink Core-01"
  media: PortMediaType;
  enabled: boolean;
  linkUp: boolean;
  speed: PortSpeed;
  maxSpeed: Exclude<PortSpeed, 'down'>;
  poeCapable: boolean;
  poeMode: PoeMode;
  poeWatts: number; // live draw
  nativeVlan: number;
  taggedVlans: number[];
  profileId?: string;
  lagGroup?: string; // e.g. "bond-uplink1"
  stpEdge: boolean;
  isolation: boolean;
  rxMbps: number;
  txMbps: number;
  connectedDevice?: string;
  connectedMac?: string;
  sfpModule?: string; // e.g. "S+85DLC03D 10G SR"
  sfpTempC?: number;
  sfpRxDbm?: number;
  sfpTxDbm?: number;
  // Real RouterOS hardware counters & live samples
  rxBytes?: number;
  txBytes?: number;
  rxPackets?: number;
  txPackets?: number;
  rxPps?: number;
  txPps?: number;
  rxBroadcast?: number;
  txBroadcast?: number;
  rxMulticast?: number;
  txMulticast?: number;
  rxFcsErrors?: number;
  rxDrops?: number;
  txDrops?: number;
  rxPause?: number;
  poeVoltage?: number;
  poeCurrentMa?: number;
  poeStatus?: string;
  packetHistory?: { label: string; rxKpps: number; txKpps: number }[];
  poeHistory?: { label: string; watts: number }[];
}

export interface MikroTikSwitch {
  id: string;
  siteId: string;
  name: string;
  model: string;
  series: 'CRS3xx' | 'CRS5xx' | 'CSS6xx' | 'RouterOS';
  role: SwitchRole;
  status: SwitchStatus;
  ip: string;
  mac: string;
  serial: string;
  firmware: string;
  latestFirmware: string;
  upgradeProgress?: number;
  upgradeStage?: string;
  uptimeSeconds: number;
  cpuLoad: number;
  ramUsedPct: number;
  tempC: number;
  fanRpm: number;
  poeBudgetWatts: number;
  rstpPriority: number;
  isRootBridge: boolean;
  mlagClusterId?: string;
  uplinkSwitchId?: string;
  uplinkPortName?: string;
  downlinkPortName?: string;
  locationRack: string;
  clientsCount: number;
  configDirty: boolean;
  restApiEnabled: boolean;
  apiProtocol?: 'https' | 'http';
  apiPort?: number;
  apiUsername?: string;
  bridgeName?: string;
  lastPolledAt?: string;
  lastError?: string;
  ports: SwitchPort[];
}

export interface DiscoveredMikroTikDevice {
  mac: string;
  ip: string;
  identity: string;
  board: string;
  version: string;
  platform: string;
  interfaceName?: string;
  uptimeSeconds?: number;
  discoveredAt: string;
}

export interface VlanNetwork {
  id: string;
  siteId: string;
  vlanId: number;
  name: string;
  subnet: string;
  gateway: string;
  dhcpEnabled: boolean;
  igmpSnooping: boolean;
  isolation: boolean;
  colorHex: string;
  description: string;
}

export interface PortProfile {
  id: string;
  name: string;
  nativeVlan: number;
  taggedVlans: number[];
  poeMode: PoeMode;
  stpEdge: boolean;
  isolation: boolean;
  description: string;
}

export interface ClusterSite {
  id: string;
  name: string;
  city: string;
  subnet: string;
  mlagDomain: string;
  rstpMode: 'rstp' | 'mstp';
}

export interface ClusterEvent {
  id: string;
  siteId: string;
  timestamp: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  category: 'Port' | 'Cluster' | 'Firmware' | 'PoE' | 'VLAN' | 'System';
  deviceName: string;
  message: string;
}

export interface ThroughputPoint {
  time: string;
  rxGbps: number;
  txGbps: number;
}

export interface RestApiConfig {
  protocol: 'https' | 'http';
  port: number;
  username: string;
  verifyTls: boolean;
  autoBackupBeforePush: boolean;
  syncIntervalSec: number;
}

export type MaintenanceScope = 'all' | 'access' | 'core' | 'selected';

export interface MaintenanceWindow {
  id: string;
  siteId: string;
  name: string;
  dayOfWeek:
    | 'Sonntag'
    | 'Montag'
    | 'Dienstag'
    | 'Mittwoch'
    | 'Donnerstag'
    | 'Freitag'
    | 'Samstag'
    | 'Täglich';
  startTime: string;
  endTime: string;
  targetScope: MaintenanceScope;
  targetSwitchIds: string[];
  targetFirmware: string;
  createBackupBeforeReboot: boolean;
  rollingUpdate: boolean;
  enabled: boolean;
  lastRunAt?: string;
  lastRunDate?: string;
  lastBackupFile?: string;
}

export type SnmpAuthProtocol = 'SHA256' | 'SHA512' | 'SHA1';
export type SnmpPrivProtocol = 'AES256' | 'AES128';

export interface SnmpV3Config {
  enabled: boolean;
  pollingIntervalSec: 5 | 10 | 30;
  securityName: string;
  securityLevel: 'authPriv' | 'authNoPriv';
  authProtocol: SnmpAuthProtocol;
  privProtocol: SnmpPrivProtocol;
  broadcastStormThresholdPps: number;
  errorRateThresholdPct: number;
}

export interface SwitchSnmpMetrics {
  switchId: string;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  inErrorsPerMin: number;
  outDiscardsPerMin: number;
  errorRatePct: number;
  broadcastPps: number;
  multicastPps: number;
  stormStatus: 'normal' | 'elevated' | 'storm';
  stormPortName?: string;
  lastPollDurationMs: number;
  lastPolledAt: string;
  historyBytesPerSec: number[];
  telemetrySource?: 'snmpv3' | 'routeros-rest';
}

export interface ControllerSetupProfile {
  completed: boolean;
  completedAt?: string;
  controllerName: string;
  country: string;
  timezone: string;
  adminUsername: string;
  adminEmail?: string;
  adminPasswordConfigured: boolean;
  deploymentMode: 'production-lan';
}

export interface VersionIterationEntry {
  iteration: number;
  version: string;
  summary: string;
}

export interface AuditFinding {
  level: 1 | 2 | 3;
  code: string;
  severity: 'error' | 'info';
  target: string;
  message: string;
}

export interface AuditLevelSummary {
  level: 1 | 2 | 3;
  name: string;
  passed: boolean;
  checksRun: number;
  findings: AuditFinding[];
}

export interface ThreeLevelAuditReport {
  passed: boolean;
  auditedAt: string;
  durationMs: number;
  version: string;
  iteration: number;
  exportFilename?: string;
  levels: [AuditLevelSummary, AuditLevelSummary, AuditLevelSummary];
}

export type BackupAeadCipher = 'AES-256-GCM' | 'ChaCha20-Poly1305';

export interface PqcPublicStatus {
  enabled: boolean;
  kemAlgorithm: string;
  kdfAlgorithm: string;
  signatureAlgorithm: string;
  supportedCiphers: BackupAeadCipher[];
  mlKem1024Fingerprint: string;
  x25519Fingerprint: string;
  mlDsa87Fingerprint: string;
  vaultCreatedAt: string;
  adminConfigured?: boolean;
  rateLimitMaxAttempts?: number;
  rateLimitWindowMinutes?: number;
}

export interface GitHubRepoConfig {
  owner: string;
  repo: string;
  branch: string;
}

export type WebhookProvider = 'ntfy' | 'gotify' | 'discord' | 'teams' | 'slack' | 'generic';

export type AlertEventType =
  | 'switchOffline'
  | 'switchRecovered'
  | 'broadcastStorm'
  | 'highTemp'
  | 'maintenanceFailed';

export interface WebhookTargetPublic {
  id: string;
  name: string;
  provider: WebhookProvider;
  url: string;
  hasSecretToken: boolean;
  enabled: boolean;
  events: AlertEventType[];
  tempThresholdC: number;
  createdAt: string;
  updatedAt: string;
  lastStatus?: 'ok' | 'error';
  lastSentAt?: string;
  lastError?: string;
}

export interface WebhookDeliveryRecord {
  id: string;
  targetId: string;
  targetName: string;
  provider: WebhookProvider;
  eventType: AlertEventType | 'test';
  severity: 'info' | 'warning' | 'error';
  deviceName: string;
  title: string;
  ok: boolean;
  httpStatus?: number;
  latencyMs: number;
  error?: string;
  sentAt: string;
}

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

export interface ControllerRuntimeInfo {
  brand: string;
  version: string;
  iteration?: number;
  versionHistory?: VersionIterationEntry[];
  lastAuditReport?: ThreeLevelAuditReport;
  platform: string;
  arch: string;
  hostname: string;
  nodeVersion: string;
  bindHost: string;
  port: number;
  mode: string;
  uptimeSeconds: number;
  localUrls: string[];
  dataFile: string;
  storageBytes: number;
  lastSavedAt: string | null;
  adminConfigured?: boolean;
  authEnforced?: boolean;
  hardwareCredsConfigured?: boolean;
  snmpCredsConfigured?: boolean;
  snmpPort?: number;
  daemonRunning?: boolean;
  containerized?: boolean;
  pollCycles?: number;
  lastDaemonPollAt?: string | null;
  schedulerTicks?: number;
  activeSseClients?: number;
  backupFilesCount?: number;
  pqcStatus?: PqcPublicStatus;
}
