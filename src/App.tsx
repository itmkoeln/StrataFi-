import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Menu, Plus, RefreshCw, X } from 'lucide-react';
import {
  BackupAeadCipher,
  ClusterEvent,
  ClusterSite,
  ControllerRuntimeInfo,
  ControllerSetupProfile,
  GitHubRepoConfig,
  MaintenanceWindow,
  MikroTikSwitch,
  NavSection,
  PortProfile,
  RestApiConfig,
  SnmpV3Config,
  SwitchPort,
  SwitchSnmpMetrics,
  ThroughputPoint,
  VlanNetwork,
} from './types/cluster';
import {
  INITIAL_MAINTENANCE_WINDOWS,
  INITIAL_PORT_PROFILES,
  INITIAL_REST_API_CONFIG,
  INITIAL_SITES,
  INITIAL_SNMPV3_CONFIG,
  INITIAL_VLANS,
} from './data/initialCluster';
import { Sidebar } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { TopologyView } from './components/TopologyView';
import { DevicesView } from './components/DevicesView';
import { PortManagerView } from './components/PortManagerView';
import { VlansProfilesView } from './components/VlansProfilesView';
import { RouterOsSyncView } from './components/RouterOsSyncView';
import { EventsView } from './components/EventsView';
import { WindowsControllerView } from './components/WindowsControllerView';
import {
  FirstRunSetupResult,
  FirstRunSetupWizard,
} from './components/FirstRunSetupWizard';
import { DeviceInspector } from './components/DeviceInspector';
import { AdoptModal } from './components/AdoptModal';
import { LoginModal } from './components/LoginModal';
import { resolveMaintenanceTargets } from './components/MaintenanceScheduler';
import {
  calcSwitchThroughputMbps,
  downloadTextFile,
  generateSwitchRouterOsScript,
} from './utils/routerosGenerator';
import {
  AUDIT_EXPORT_EVENT,
  type AuditedExportEventDetail,
} from './utils/auditedExport';

const STORAGE_KEY = 'stratafi_cluster_state_v2';
const AUTH_TOKEN_KEY = 'stratafi_pqc_session_token';

const DEFAULT_GITHUB_REPO: GitHubRepoConfig = {
  owner: '',
  repo: '',
  branch: 'main',
};

const DEFAULT_SETUP_PROFILE: ControllerSetupProfile = {
  completed: false,
  controllerName: 'StrataFi Core HQ',
  country: 'Deutschland',
  timezone: 'Europe/Berlin',
  adminUsername: 'admin',
  adminPasswordConfigured: false,
  deploymentMode: 'production-lan',
};

interface PersistedState {
  sites: ClusterSite[];
  switches: MikroTikSwitch[];
  vlans: VlanNetwork[];
  profiles: PortProfile[];
  events: ClusterEvent[];
  maintenanceWindows: MaintenanceWindow[];
  apiConfig: RestApiConfig;
  snmpConfig: SnmpV3Config;
  setupProfile: ControllerSetupProfile;
  githubRepo: GitHubRepoConfig;
  darkMode: boolean;
}

const SECTION_LABELS: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  topology: 'Topologie',
  devices: 'MikroTik Switche',
  ports: 'Port-Manager',
  vlans: 'VLANs & Profile',
  routeros: 'RouterOS Sync',
  events: 'Protokolle',
  controller: 'Windows Controller',
};

function nowLabel(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `Heute, ${hh}:${mm}:${ss}`;
}

function shortTimeLabel(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function loadInitialState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (Array.isArray(parsed.switches)) {
        return {
          sites:
            Array.isArray(parsed.sites) && parsed.sites.length > 0
              ? parsed.sites
              : INITIAL_SITES,
          switches: parsed.switches,
          vlans: parsed.vlans ?? INITIAL_VLANS,
          profiles: parsed.profiles ?? INITIAL_PORT_PROFILES,
          events: Array.isArray(parsed.events) ? parsed.events : [],
          maintenanceWindows:
            parsed.maintenanceWindows ?? INITIAL_MAINTENANCE_WINDOWS,
          apiConfig: parsed.apiConfig ?? INITIAL_REST_API_CONFIG,
          snmpConfig: parsed.snmpConfig ?? INITIAL_SNMPV3_CONFIG,
          setupProfile: parsed.setupProfile
            ? {
                ...DEFAULT_SETUP_PROFILE,
                ...parsed.setupProfile,
                deploymentMode: 'production-lan',
              }
            : DEFAULT_SETUP_PROFILE,
          githubRepo: parsed.githubRepo
            ? { ...DEFAULT_GITHUB_REPO, ...parsed.githubRepo }
            : DEFAULT_GITHUB_REPO,
          darkMode: Boolean(parsed.darkMode),
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    sites: INITIAL_SITES,
    switches: [],
    vlans: INITIAL_VLANS,
    profiles: INITIAL_PORT_PROFILES,
    events: [],
    maintenanceWindows: INITIAL_MAINTENANCE_WINDOWS,
    apiConfig: INITIAL_REST_API_CONFIG,
    snmpConfig: INITIAL_SNMPV3_CONFIG,
    setupProfile: DEFAULT_SETUP_PROFILE,
    githubRepo: DEFAULT_GITHUB_REPO,
    darkMode: false,
  };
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

export default function App() {
  const initial = useMemo(() => loadInitialState(), []);

  const [sites, setSites] = useState<ClusterSite[]>(initial.sites);
  const [activeSiteId, setActiveSiteId] = useState<string>(initial.sites[0].id);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [switches, setSwitches] = useState<MikroTikSwitch[]>(initial.switches);
  const [vlans, setVlans] = useState<VlanNetwork[]>(initial.vlans);
  const [profiles, setProfiles] = useState<PortProfile[]>(initial.profiles);
  const [events, setEvents] = useState<ClusterEvent[]>(initial.events);
  const [maintenanceWindows, setMaintenanceWindows] = useState<MaintenanceWindow[]>(
    initial.maintenanceWindows
  );
  const [apiConfig, setApiConfig] = useState<RestApiConfig>(initial.apiConfig);
  const [snmpConfig, setSnmpConfig] = useState<SnmpV3Config>(initial.snmpConfig);
  const [setupProfile, setSetupProfile] = useState<ControllerSetupProfile>(
    initial.setupProfile
  );
  const [githubRepo, setGithubRepo] = useState<GitHubRepoConfig>(initial.githubRepo);
  const [authStatus, setAuthStatus] = useState<{
    authConfigured: boolean;
    authenticated: boolean;
    username: string | null;
  }>({ authConfigured: false, authenticated: true, username: null });
  const [showSetupWizard, setShowSetupWizard] = useState<boolean>(
    !initial.setupProfile.completed
  );
  const [setupIsRerun, setSetupIsRerun] = useState<boolean>(false);
  const [snmpMetricsMap, setSnmpMetricsMap] = useState<
    Record<string, SwitchSnmpMetrics>
  >({});
  const [darkMode, setDarkMode] = useState<boolean>(initial.darkMode);

  const [throughputHistory, setThroughputHistory] = useState<ThroughputPoint[]>([]);
  const [liveTelemetry, setLiveTelemetry] = useState<boolean>(true);
  const [selectedSwitchId, setSelectedSwitchId] = useState<string | null>(null);
  const [showAdoptModal, setShowAdoptModal] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<ControllerRuntimeInfo | null>(null);
  const [serverSyncStatus, setServerSyncStatus] = useState<
    'connected' | 'saving' | 'offline'
  >('connected');
  const [saveRevision, setSaveRevision] = useState<number>(0);

  const serverHydratedRef = useRef<boolean>(false);
  const pollInFlightRef = useRef<boolean>(false);
  const switchesRef = useRef<MikroTikSwitch[]>(switches);
  switchesRef.current = switches;
  const apiConfigRef = useRef<RestApiConfig>(apiConfig);
  apiConfigRef.current = apiConfig;
  const snmpConfigRef = useRef<SnmpV3Config>(snmpConfig);
  snmpConfigRef.current = snmpConfig;

  const latestPayloadRef = useRef<PersistedState>({
    sites,
    switches,
    vlans,
    profiles,
    events: events.slice(0, 80),
    maintenanceWindows,
    apiConfig,
    snmpConfig,
    setupProfile,
    githubRepo,
    darkMode,
  });

  const bumpSave = useCallback(() => {
    setSaveRevision((r) => r + 1);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3600);
  }, []);

  const pushEvent = useCallback(
    (
      siteId: string,
      severity: ClusterEvent['severity'],
      category: ClusterEvent['category'],
      deviceName: string,
      message: string
    ) => {
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}-${prev.length}`,
          siteId,
          timestamp: nowLabel(),
          severity,
          category,
          deviceName,
          message,
        },
        ...prev,
      ]);
    },
    []
  );

  const fetchControllerInfo = useCallback(async () => {
    try {
      const res = await fetch('/api/controller/info');
      if (!res.ok) throw new Error('HTTP error');
      const data = (await res.json()) as ControllerRuntimeInfo;
      setRuntimeInfo(data);
      setServerSyncStatus((curr) => (curr === 'saving' ? curr : 'connected'));
    } catch {
      setServerSyncStatus('offline');
    }
  }, []);

  const checkAuthStatus = useCallback(async () => {
    try {
      const token = sessionStorage.getItem(AUTH_TOKEN_KEY) ?? '';
      const res = await fetch('/api/auth/status', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        authConfigured?: boolean;
        authenticated?: boolean;
        username?: string | null;
      };
      setAuthStatus({
        authConfigured: Boolean(data.authConfigured),
        authenticated: Boolean(data.authenticated),
        username: data.username ?? null,
      });
    } catch {
      // ignore offline
    }
  }, []);

  // Hydrate persisted cluster state from the local self-hosted Express controller on mount
  useEffect(() => {
    let active = true;
    fetchControllerInfo();
    void checkAuthStatus();

    (async () => {
      try {
        const res = await fetch('/api/cluster/state');
        if (!res.ok) throw new Error('HTTP error');
        const data = (await res.json()) as {
          exists?: boolean;
          state?: Partial<PersistedState> | null;
        };
        if (!active) return;

        if (data.exists && data.state && Array.isArray(data.state.switches)) {
          if (Array.isArray(data.state.sites) && data.state.sites.length > 0) {
            setSites(data.state.sites);
            setActiveSiteId(data.state.sites[0].id);
          }
          setSwitches(data.state.switches);
          if (Array.isArray(data.state.vlans)) setVlans(data.state.vlans);
          if (Array.isArray(data.state.profiles)) setProfiles(data.state.profiles);
          if (Array.isArray(data.state.events)) setEvents(data.state.events);
          if (Array.isArray(data.state.maintenanceWindows)) {
            setMaintenanceWindows(data.state.maintenanceWindows);
          }
          if (data.state.apiConfig) setApiConfig(data.state.apiConfig);
          if (data.state.snmpConfig) setSnmpConfig(data.state.snmpConfig);
          if (data.state.githubRepo) {
            setGithubRepo({ ...DEFAULT_GITHUB_REPO, ...data.state.githubRepo });
          }
          if (data.state.setupProfile) {
            const hydratedSetup: ControllerSetupProfile = {
              ...DEFAULT_SETUP_PROFILE,
              ...data.state.setupProfile,
              deploymentMode: 'production-lan',
            };
            setSetupProfile(hydratedSetup);
            if (hydratedSetup.completed) {
              setShowSetupWizard(false);
            }
          }
          if (typeof data.state.darkMode === 'boolean') {
            setDarkMode(data.state.darkMode);
          }
        }
        serverHydratedRef.current = true;
        setServerSyncStatus('connected');
      } catch {
        if (!active) return;
        serverHydratedRef.current = true;
        setServerSyncStatus('offline');
      }
    })();

    return () => {
      active = false;
    };
  }, [fetchControllerInfo, checkAuthStatus]);

  // Sync dark mode class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Observe every audited export result from the 3-Level Anti-Regression/Stub/Mockup Gate
  useEffect(() => {
    const onExportAudit = (evt: Event) => {
      const detail = (evt as CustomEvent<AuditedExportEventDetail>).detail;
      if (!detail) return;
      if (detail.ok && detail.report) {
        pushEvent(
          activeSiteId,
          'success',
          'System',
          '3-Level Audit Gate',
          `Export „${detail.filename}“ bestanden (L1/L2/L3, v${detail.report.version}, Iter. #${detail.report.iteration}).`
        );
        showToast(
          `3-Level Audit PASS (L1/L2/L3 · v${detail.report.version}) — ${detail.filename} exportiert`
        );
        void fetchControllerInfo();
      } else {
        pushEvent(
          activeSiteId,
          'critical',
          'System',
          '3-Level Audit Gate',
          `Export „${detail.filename}“ blockiert: ${detail.error ?? 'Audit fehlgeschlagen'}`
        );
        showToast(detail.error ?? `Export „${detail.filename}“ durch 3-Level Audit blockiert`);
      }
    };
    window.addEventListener(AUDIT_EXPORT_EVENT, onExportAudit);
    return () => window.removeEventListener(AUDIT_EXPORT_EVENT, onExportAudit);
  }, [activeSiteId, pushEvent, showToast, fetchControllerInfo]);

  // Keep ref in sync & persist to localStorage
  useEffect(() => {
    const payload: PersistedState = {
      sites,
      switches,
      vlans,
      profiles,
      events: events.slice(0, 80),
      maintenanceWindows,
      apiConfig,
      snmpConfig,
      setupProfile,
      githubRepo,
      darkMode,
    };
    latestPayloadRef.current = payload;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [
    sites,
    switches,
    vlans,
    profiles,
    events,
    maintenanceWindows,
    apiConfig,
    snmpConfig,
    setupProfile,
    githubRepo,
    darkMode,
  ]);

  // Debounced disk persistence to Express backend on configuration mutations
  const configHydrationSkipRef = useRef<boolean>(true);
  useEffect(() => {
    if (!serverHydratedRef.current) return;
    if (configHydrationSkipRef.current && saveRevision === 0) {
      configHydrationSkipRef.current = false;
      return;
    }
    configHydrationSkipRef.current = false;

    const timer = setTimeout(async () => {
      try {
        setServerSyncStatus('saving');
        const res = await fetch('/api/cluster/state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(latestPayloadRef.current),
        });
        if (!res.ok) throw new Error('Save failed');
        setServerSyncStatus('connected');
        fetchControllerInfo();
      } catch {
        setServerSyncStatus('offline');
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [
    saveRevision,
    sites,
    vlans,
    profiles,
    maintenanceWindows,
    apiConfig,
    snmpConfig,
    setupProfile,
    githubRepo,
    darkMode,
    fetchControllerInfo,
  ]);

  // Real hardware telemetry poll via /api/hardware/poll
  const pollHardwareSwitches = useCallback(
    async (notifyOnComplete = false) => {
      const currentList = switchesRef.current;
      if (currentList.length === 0 || pollInFlightRef.current) return;

      pollInFlightRef.current = true;
      try {
        const res = await fetch('/api/hardware/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            switches: currentList,
            apiConfig: apiConfigRef.current,
            snmpConfig: snmpConfigRef.current,
          }),
        });
        if (!res.ok) {
          if (notifyOnComplete) {
            showToast('Hardware-Poll fehlgeschlagen');
          }
          return;
        }
        const data = (await res.json()) as {
          results: Array<
            | {
                switchId: string;
                ok: true;
                sw: MikroTikSwitch;
                snmpMetrics: SwitchSnmpMetrics;
              }
            | {
                switchId: string;
                ok: false;
                error: string;
              }
          >;
        };

        const sampleTime = shortTimeLabel();
        const byId = new Map(data.results.map((r) => [r.switchId, r]));

        let aggregateRxMbps = 0;
        let aggregateTxMbps = 0;
        let onlinePolled = 0;

        setSwitches((prev) =>
          prev.map((sw) => {
            const r = byId.get(sw.id);
            if (!r) return sw;
            if (!r.ok) {
              return {
                ...sw,
                status: 'offline',
                lastError: r.error,
              };
            }
            onlinePolled += 1;
            const mergedPorts = mergePortHistories(sw.ports, r.sw.ports, sampleTime);
            const mergedSw: MikroTikSwitch = {
              ...r.sw,
              ports: mergedPorts,
              configDirty: sw.configDirty,
            };
            const t = calcSwitchThroughputMbps(mergedSw);
            aggregateRxMbps += t.rx;
            aggregateTxMbps += t.tx;
            return mergedSw;
          })
        );

        setSnmpMetricsMap((prev) => {
          const next = { ...prev };
          data.results.forEach((r) => {
            if (!r.ok) return;
            const prevEntry = prev[r.switchId];
            const totalBps = r.snmpMetrics.rxBytesPerSec + r.snmpMetrics.txBytesPerSec;
            const history = [
              ...(prevEntry?.historyBytesPerSec ?? []).slice(-15),
              totalBps,
            ];
            next[r.switchId] = {
              ...r.snmpMetrics,
              historyBytesPerSec: history,
            };
          });
          return next;
        });

        if (onlinePolled > 0) {
          setThroughputHistory((prev) => [
            ...prev.slice(-47),
            {
              time: sampleTime,
              rxGbps: Number((aggregateRxMbps / 1000).toFixed(3)),
              txGbps: Number((aggregateTxMbps / 1000).toFixed(3)),
            },
          ]);
        }

        if (notifyOnComplete) {
          showToast(
            `Live-Poll abgeschlossen (${onlinePolled}/${currentList.length} Switche erreichbar)`
          );
        }
      } catch {
        if (notifyOnComplete) {
          showToast('Controller-Backend für Hardware-Poll nicht erreichbar');
        }
      } finally {
        pollInFlightRef.current = false;
      }
    },
    [showToast]
  );

  // Live Server-Sent Events (SSE) stream from the hardwired controller daemon
  useEffect(() => {
    if (!liveTelemetry || typeof EventSource === 'undefined') return;

    const es = new EventSource('/api/hardware/stream');

    const handleConnected = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data) as {
          snmpMetricsMap?: Record<string, SwitchSnmpMetrics>;
          throughputHistory?: ThroughputPoint[];
        };
        if (data.snmpMetricsMap && Object.keys(data.snmpMetricsMap).length > 0) {
          setSnmpMetricsMap(data.snmpMetricsMap);
        }
        if (Array.isArray(data.throughputHistory) && data.throughputHistory.length > 0) {
          setThroughputHistory(data.throughputHistory);
        }
      } catch {
        // ignore malformed SSE frame
      }
    };

    const handleTelemetry = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data) as {
          switches?: MikroTikSwitch[];
          snmpMetricsMap?: Record<string, SwitchSnmpMetrics>;
          throughputHistory?: ThroughputPoint[];
        };
        if (Array.isArray(data.switches) && data.switches.length > 0) {
          const updatedById = new Map(data.switches.map((s) => [s.id, s]));
          setSwitches((prev) =>
            prev.map((sw) => {
              const incoming = updatedById.get(sw.id);
              return incoming ? { ...incoming, configDirty: sw.configDirty } : sw;
            })
          );
        }
        if (data.snmpMetricsMap) {
          setSnmpMetricsMap(data.snmpMetricsMap);
        }
        if (Array.isArray(data.throughputHistory)) {
          setThroughputHistory(data.throughputHistory);
        }
      } catch {
        // ignore malformed SSE frame
      }
    };

    const handleMaintenance = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data) as {
          trigger?: 'manual' | 'scheduled';
          maintenanceWindows?: MaintenanceWindow[];
          events?: ClusterEvent[];
        };
        if (Array.isArray(data.maintenanceWindows)) {
          setMaintenanceWindows(data.maintenanceWindows);
        }
        if (Array.isArray(data.events)) {
          setEvents(data.events);
        }
        if (data.trigger === 'scheduled') {
          showToast('Automatisches Wartungsfenster vom Controller-Daemon ausgeführt');
        }
        void fetchControllerInfo();
      } catch {
        // ignore malformed SSE frame
      }
    };

    es.addEventListener('connected', handleConnected as EventListener);
    es.addEventListener('telemetry', handleTelemetry as EventListener);
    es.addEventListener('maintenance', handleMaintenance as EventListener);

    return () => {
      es.close();
    };
  }, [liveTelemetry, showToast, fetchControllerInfo]);

  const activeSite = sites.find((s) => s.id === activeSiteId) ?? sites[0];

  const siteSwitches = useMemo(
    () => switches.filter((s) => s.siteId === activeSiteId),
    [switches, activeSiteId]
  );

  const siteVlans = useMemo(
    () => vlans.filter((v) => v.siteId === activeSiteId),
    [vlans, activeSiteId]
  );

  const siteEvents = useMemo(
    () => events.filter((e) => e.siteId === activeSiteId),
    [events, activeSiteId]
  );

  const siteMaintenanceWindows = useMemo(
    () => maintenanceWindows.filter((m) => m.siteId === activeSiteId),
    [maintenanceWindows, activeSiteId]
  );

  const selectedSwitch = useMemo(
    () => switches.find((s) => s.id === selectedSwitchId) ?? null,
    [switches, selectedSwitchId]
  );

  const pendingAdoptCount = siteSwitches.filter((s) => s.status === 'pending').length;
  const dirtyConfigCount = siteSwitches.filter((s) => s.configDirty).length;

  // Switch & Port Mutation Handlers wired to live RouterOS v7 REST API
  const handleUpdateSwitch = (switchId: string, patch: Partial<MikroTikSwitch>) => {
    setSwitches((prev) =>
      prev.map((sw) =>
        sw.id === switchId ? { ...sw, ...patch, configDirty: true } : sw
      )
    );
    bumpSave();
  };

  const pushPortPatchToHardware = async (
    sw: MikroTikSwitch,
    portName: string,
    patch: Partial<SwitchPort>
  ): Promise<boolean> => {
    try {
      const res = await fetch(`/api/hardware/switches/${encodeURIComponent(sw.id)}/port`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portName,
          patch,
          sw,
          apiConfig: apiConfigRef.current,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        pushEvent(
          sw.siteId,
          'warning',
          'Port',
          sw.name,
          `RouterOS Push für ${portName} fehlgeschlagen: ${err?.error ?? `HTTP ${res.status}`}`
        );
        showToast(`${sw.name} (${portName}): ${err?.error ?? 'Push fehlgeschlagen'}`);
        return false;
      }
      return true;
    } catch {
      showToast(`${sw.name} (${portName}): Hardware-API nicht erreichbar`);
      return false;
    }
  };

  const handleUpdatePort = (
    switchId: string,
    portId: string,
    patch: Partial<SwitchPort>
  ) => {
    const sw = switchesRef.current.find((s) => s.id === switchId);
    const port = sw?.ports.find((p) => p.id === portId);

    setSwitches((prev) =>
      prev.map((item) => {
        if (item.id !== switchId) return item;
        return {
          ...item,
          configDirty: true,
          ports: item.ports.map((p) => (p.id === portId ? { ...p, ...patch } : p)),
        };
      })
    );
    bumpSave();

    if (sw && port) {
      void pushPortPatchToHardware(sw, port.name, patch).then((ok) => {
        if (ok) {
          setSwitches((prev) =>
            prev.map((item) =>
              item.id === switchId ? { ...item, configDirty: false } : item
            )
          );
          bumpSave();
        }
      });
    }
  };

  const handleApplyProfileToPort = (
    switchId: string,
    portId: string,
    profileId: string
  ) => {
    const prof = profiles.find((p) => p.id === profileId);
    if (!prof) return;
    handleUpdatePort(switchId, portId, {
      profileId: prof.id,
      nativeVlan: prof.nativeVlan,
      taggedVlans: [...prof.taggedVlans],
      poeMode: prof.poeMode,
      stpEdge: prof.stpEdge,
      isolation: prof.isolation,
    });
    const sw = switches.find((s) => s.id === switchId);
    const pt = sw?.ports.find((p) => p.id === portId);
    if (sw && pt) {
      pushEvent(
        sw.siteId,
        'info',
        'Port',
        sw.name,
        `Port-Profil „${prof.name}“ auf ${pt.name} angewendet und an RouterOS übertragen.`
      );
      showToast(`Profil „${prof.name}“ auf ${pt.name} angewendet`);
    }
  };

  const handleBatchUpdatePorts = async (
    selections: { switchId: string; portId: string }[],
    patch: Partial<SwitchPort>
  ) => {
    const bySwitch = new Map<string, Set<string>>();
    selections.forEach(({ switchId, portId }) => {
      const set = bySwitch.get(switchId) ?? new Set<string>();
      set.add(portId);
      bySwitch.set(switchId, set);
    });

    setSwitches((prev) =>
      prev.map((sw) => {
        const ids = bySwitch.get(sw.id);
        if (!ids) return sw;
        return {
          ...sw,
          configDirty: true,
          ports: sw.ports.map((p) => {
            if (!ids.has(p.id)) return p;
            const nextPatch = { ...patch };
            if (nextPatch.poeMode && !p.poeCapable) {
              delete nextPatch.poeMode;
            }
            if (nextPatch.linkUp === undefined) {
              delete nextPatch.linkUp;
            }
            return { ...p, ...nextPatch };
          }),
        };
      })
    );
    bumpSave();

    let okCount = 0;
    for (const sel of selections) {
      const sw = switchesRef.current.find((s) => s.id === sel.switchId);
      const port = sw?.ports.find((p) => p.id === sel.portId);
      if (!sw || !port) continue;
      const effectivePatch = { ...patch };
      if (effectivePatch.poeMode && !port.poeCapable) {
        delete effectivePatch.poeMode;
      }
      const ok = await pushPortPatchToHardware(sw, port.name, effectivePatch);
      if (ok) okCount += 1;
    }

    pushEvent(
      activeSiteId,
      okCount === selections.length ? 'success' : 'warning',
      'Port',
      activeSite.name,
      `Massen-Konfiguration an RouterOS übertragen (${okCount}/${selections.length} Ports erfolgreich).`
    );
    showToast(`${okCount}/${selections.length} Ports auf Hardware aktualisiert`);
  };

  const handleBatchApplyProfile = (
    selections: { switchId: string; portId: string }[],
    profileId: string
  ) => {
    const prof = profiles.find((p) => p.id === profileId);
    if (!prof) return;
    void handleBatchUpdatePorts(selections, {
      profileId: prof.id,
      nativeVlan: prof.nativeVlan,
      taggedVlans: [...prof.taggedVlans],
      poeMode: prof.poeMode,
      stpEdge: prof.stpEdge,
      isolation: prof.isolation,
    });
  };

  const handlePowerCyclePort = async (switchId: string, portId: string) => {
    const sw = switches.find((s) => s.id === switchId);
    const port = sw?.ports.find((p) => p.id === portId);
    if (!sw || !port) return;

    showToast(`PoE Power-Cycle an ${sw.name} (${port.name}) wird ausgeführt...`);
    try {
      const res = await fetch(`/api/hardware/switches/${encodeURIComponent(sw.id)}/poe-cycle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portName: port.name,
          sw,
          apiConfig: apiConfigRef.current,
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        pushEvent(
          sw.siteId,
          'critical',
          'PoE',
          sw.name,
          `PoE Power-Cycle an ${port.name} fehlgeschlagen: ${data?.error ?? `HTTP ${res.status}`}`
        );
        showToast(data?.error ?? 'PoE Power-Cycle fehlgeschlagen');
        return;
      }
      pushEvent(
        sw.siteId,
        'success',
        'PoE',
        sw.name,
        `PoE Power-Cycle an ${port.name} erfolgreich per RouterOS API ausgeführt.`
      );
      showToast(`PoE Power-Cycle an ${port.name} abgeschlossen`);
      void pollHardwareSwitches(false);
    } catch {
      showToast('Hardware-API für PoE Power-Cycle nicht erreichbar');
    }
  };

  const handleResetPortCounters = async (switchId: string, portName: string) => {
    const sw = switches.find((s) => s.id === switchId);
    if (!sw) return;

    try {
      const res = await fetch(
        `/api/hardware/switches/${encodeURIComponent(sw.id)}/reset-counters`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            portName,
            sw,
            apiConfig: apiConfigRef.current,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        showToast(data?.error ?? 'Zähler-Reset auf Hardware fehlgeschlagen');
        return;
      }
      pushEvent(
        sw.siteId,
        'info',
        'Port',
        sw.name,
        `Hardware-Paket- & Fehlerzähler an ${portName} zurückgesetzt.`
      );
      showToast(`Hardware-Zähler für ${portName} genullt`);
      void pollHardwareSwitches(false);
    } catch {
      showToast('Hardware-API für Zähler-Reset nicht erreichbar');
    }
  };

  const handleAdoptedSwitch = (sw: MikroTikSwitch, metrics: SwitchSnmpMetrics) => {
    const sampleTime = shortTimeLabel();
    const enrichedSw: MikroTikSwitch = {
      ...sw,
      ports: mergePortHistories([], sw.ports, sampleTime),
    };

    setSwitches((prev) => {
      const existsIdx = prev.findIndex((s) => s.id === enrichedSw.id || s.ip === enrichedSw.ip);
      if (existsIdx >= 0) {
        const copy = [...prev];
        copy[existsIdx] = enrichedSw;
        return copy;
      }
      return [...prev, enrichedSw];
    });
    setSnmpMetricsMap((prev) => ({
      ...prev,
      [enrichedSw.id]: {
        ...metrics,
        historyBytesPerSec: [metrics.rxBytesPerSec + metrics.txBytesPerSec],
      },
    }));
    const t = calcSwitchThroughputMbps(enrichedSw);
    setThroughputHistory((prev) => [
      ...prev.slice(-47),
      {
        time: sampleTime,
        rxGbps: Number((t.rx / 1000).toFixed(3)),
        txGbps: Number((t.tx / 1000).toFixed(3)),
      },
    ]);
    pushEvent(
      enrichedSw.siteId,
      'success',
      'Cluster',
      enrichedSw.name,
      `MikroTik ${enrichedSw.model} (${enrichedSw.ip}, RouterOS ${enrichedSw.firmware}) live per REST API verbunden.`
    );
    bumpSave();
    fetchControllerInfo();
    setSelectedSwitchId(enrichedSw.id);
    showToast(`${enrichedSw.name} (${enrichedSw.model}) erfolgreich verbunden`);
  };

  const handleAdoptSwitch = async (switchId: string) => {
    const target = switches.find((s) => s.id === switchId);
    if (!target) return;

    setSwitches((prev) =>
      prev.map((sw) => (sw.id === switchId ? { ...sw, status: 'adopting' } : sw))
    );
    showToast(`Verbinde mit ${target.name} (${target.ip})...`);

    try {
      const res = await fetch('/api/hardware/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: target.ip,
          protocol: target.apiProtocol ?? apiConfig.protocol,
          port: target.apiPort ?? apiConfig.port,
          username: target.apiUsername ?? apiConfig.username,
          verifyTls: apiConfig.verifyTls,
          siteId: target.siteId,
          role: target.role,
          uplinkSwitchId: target.uplinkSwitchId,
          locationRack: target.locationRack,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        sw?: MikroTikSwitch;
        snmpMetrics?: SwitchSnmpMetrics;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.sw || !data.snmpMetrics) {
        setSwitches((prev) =>
          prev.map((sw) =>
            sw.id === switchId
              ? { ...sw, status: 'offline', lastError: data?.error ?? 'Nicht erreichbar' }
              : sw
          )
        );
        showToast(data?.error ?? `Verbindung zu ${target.name} fehlgeschlagen`);
        return;
      }
      handleAdoptedSwitch(data.sw, data.snmpMetrics);
    } catch {
      setSwitches((prev) =>
        prev.map((sw) => (sw.id === switchId ? { ...sw, status: 'offline' } : sw))
      );
      showToast('Controller-Backend für Adoption nicht erreichbar');
    }
  };

  const handleUpgradeFirmware = async (
    switchId: string,
    options?: { withPreRebootBackup?: boolean }
  ) => {
    const target = switches.find((s) => s.id === switchId);
    if (!target || target.status === 'upgrading') return;

    setSwitches((prev) =>
      prev.map((sw) =>
        sw.id === switchId
          ? {
              ...sw,
              status: 'upgrading',
              upgradeProgress: 25,
              upgradeStage: options?.withPreRebootBackup
                ? 'Erstelle RouterOS Pre-Reboot Backup & prüfe Pakete...'
                : 'Prüfe RouterOS Update-Kanal...',
            }
          : sw
      )
    );

    try {
      const res = await fetch(
        `/api/hardware/switches/${encodeURIComponent(target.id)}/upgrade`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sw: target,
            apiConfig: apiConfigRef.current,
            withPreRebootBackup: Boolean(options?.withPreRebootBackup),
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: string;
        latestVersion?: string;
        backupCreated?: boolean;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setSwitches((prev) =>
          prev.map((sw) =>
            sw.id === switchId
              ? {
                  ...sw,
                  status: 'online',
                  upgradeProgress: undefined,
                  upgradeStage: undefined,
                }
              : sw
          )
        );
        pushEvent(
          target.siteId,
          'critical',
          'Firmware',
          target.name,
          `RouterOS Firmware-Update fehlgeschlagen: ${data?.error ?? `HTTP ${res.status}`}`
        );
        showToast(data?.error ?? 'Firmware-Update fehlgeschlagen');
        return;
      }

      setSwitches((prev) =>
        prev.map((sw) =>
          sw.id === switchId
            ? {
                ...sw,
                status: 'online',
                latestFirmware: data.latestVersion || sw.latestFirmware,
                upgradeProgress: undefined,
                upgradeStage: undefined,
              }
            : sw
        )
      );
      pushEvent(
        target.siteId,
        'success',
        'Firmware',
        target.name,
        `RouterOS Update-Befehl ausgeführt (${data.status ?? 'ok'}${
          data.backupCreated ? ', Pre-Reboot Backup erstellt' : ''
        }).`
      );
      showToast(`${target.name}: ${data.status ?? 'Update-Vorgang gestartet'}`);
      bumpSave();
    } catch {
      setSwitches((prev) =>
        prev.map((sw) =>
          sw.id === switchId
            ? { ...sw, status: 'online', upgradeProgress: undefined, upgradeStage: undefined }
            : sw
        )
      );
      showToast('Hardware-API für Firmware-Update nicht erreichbar');
    }
  };

  const handleBulkUpgradeFirmware = () => {
    const targets = siteSwitches.filter(
      (s) => s.firmware !== s.latestFirmware && s.status !== 'pending' && s.status !== 'upgrading'
    );
    targets.forEach((sw) => {
      void handleUpgradeFirmware(sw.id, { withPreRebootBackup: apiConfig.autoBackupBeforePush });
    });
  };

  const handleRebootSwitch = async (switchId: string) => {
    const target = switches.find((s) => s.id === switchId);
    if (!target) return;

    showToast(`Sende Neustart-Befehl an ${target.name} (${target.ip})...`);
    try {
      const res = await fetch(
        `/api/hardware/switches/${encodeURIComponent(target.id)}/reboot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sw: target,
            apiConfig: apiConfigRef.current,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        pushEvent(
          target.siteId,
          'critical',
          'System',
          target.name,
          `Neustart fehlgeschlagen: ${data?.error ?? `HTTP ${res.status}`}`
        );
        showToast(data?.error ?? 'Neustart fehlgeschlagen');
        return;
      }
      setSwitches((prev) =>
        prev.map((sw) =>
          sw.id === switchId ? { ...sw, status: 'offline', uptimeSeconds: 0 } : sw
        )
      );
      pushEvent(
        target.siteId,
        'info',
        'System',
        target.name,
        `RouterOS /system/reboot erfolgreich an ${target.ip} gesendet.`
      );
      showToast(`${target.name} startet jetzt neu`);
    } catch {
      showToast('Hardware-API für Neustart nicht erreichbar');
    }
  };

  const handleDeleteSwitch = (switchId: string) => {
    const target = switches.find((s) => s.id === switchId);
    setSwitches((prev) => prev.filter((sw) => sw.id !== switchId));
    setSnmpMetricsMap((prev) => {
      const copy = { ...prev };
      delete copy[switchId];
      return copy;
    });
    bumpSave();
    if (target) {
      pushEvent(
        target.siteId,
        'warning',
        'Cluster',
        target.name,
        `Gerät aus der Cluster-Verwaltung entfernt.`
      );
      showToast(`${target.name} entfernt`);
    }
  };

  const handleSyncCluster = async () => {
    const dirtyTargets = siteSwitches.filter((s) => s.configDirty);
    if (dirtyTargets.length === 0) return;
    setIsSyncing(true);

    let successCount = 0;
    const syncedIds = new Set<string>();

    for (const sw of dirtyTargets) {
      try {
        const res = await fetch(`/api/hardware/switches/${encodeURIComponent(sw.id)}/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sw,
            vlans: siteVlans,
            apiConfig: apiConfigRef.current,
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          appliedPorts?: number;
          backupCreated?: boolean;
          error?: string;
        } | null;
        if (res.ok && data?.ok) {
          successCount += 1;
          syncedIds.add(sw.id);
          pushEvent(
            sw.siteId,
            'success',
            'Cluster',
            sw.name,
            `RouterOS v7 Konfiguration synchronisiert (${data.appliedPorts ?? 0} Ports${
              data.backupCreated ? ', .backup erstellt' : ''
            }).`
          );
        } else {
          pushEvent(
            sw.siteId,
            'critical',
            'Cluster',
            sw.name,
            `Synchronisierung fehlgeschlagen: ${data?.error ?? `HTTP ${res.status}`}`
          );
        }
      } catch {
        pushEvent(
          sw.siteId,
          'critical',
          'Cluster',
          sw.name,
          `Synchronisierung fehlgeschlagen: Hardware-API nicht erreichbar.`
        );
      }
    }

    if (syncedIds.size > 0) {
      setSwitches((prev) =>
        prev.map((sw) => (syncedIds.has(sw.id) ? { ...sw, configDirty: false } : sw))
      );
      bumpSave();
    }

    setIsSyncing(false);
    showToast(
      `Cluster-Sync abgeschlossen (${successCount}/${dirtyTargets.length} Switche erfolgreich)`
    );
  };

  const handleSaveHardwareCredentials = async (username: string, password: string) => {
    try {
      const res = await fetch('/api/hardware/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          ...(password.length > 0 ? { password } : {}),
        }),
      });
      if (!res.ok) {
        showToast('RouterOS Zugangsdaten konnten nicht gespeichert werden');
        return;
      }
      await fetchControllerInfo();
      showToast('RouterOS Standard-Zugangsdaten sicher auf dem Server gespeichert');
    } catch {
      showToast('Controller-Server nicht erreichbar');
    }
  };

  const handleSaveSnmpCredentials = async (payload: {
    authKey?: string;
    privKey?: string;
    port?: number;
  }) => {
    try {
      const res = await fetch('/api/hardware/snmp-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        showToast(data?.error ?? 'SNMPv3-Schlüssel konnten nicht gespeichert werden');
        return;
      }
      await fetchControllerInfo();
      showToast('SNMPv3-Schlüssel sicher auf dem Server gespeichert (UDP 161 aktiv)');
    } catch {
      showToast('Controller-Server für SNMPv3-Konfiguration nicht erreichbar');
    }
  };

  const handleAddVlan = (vlan: Omit<VlanNetwork, 'id'>) => {
    const created: VlanNetwork = { ...vlan, id: `vlan-${Date.now()}` };
    setVlans((prev) => [...prev, created].sort((a, b) => a.vlanId - b.vlanId));
    setSwitches((prev) =>
      prev.map((sw) =>
        sw.siteId === activeSiteId ? { ...sw, configDirty: true } : sw
      )
    );
    pushEvent(
      activeSiteId,
      'info',
      'VLAN',
      activeSite.name,
      `VLAN ${created.vlanId} (${created.name}) im Subnetz ${created.subnet} angelegt.`
    );
    showToast(`VLAN ${created.vlanId} erstellt`);
  };

  const handleDeleteVlan = (id: string) => {
    const target = vlans.find((v) => v.id === id);
    setVlans((prev) => prev.filter((v) => v.id !== id));
    if (target) {
      pushEvent(
        activeSiteId,
        'warning',
        'VLAN',
        activeSite.name,
        `VLAN ${target.vlanId} (${target.name}) entfernt.`
      );
      showToast(`VLAN ${target.vlanId} entfernt`);
    }
  };

  const handleAddProfile = (profile: Omit<PortProfile, 'id'>) => {
    setProfiles((prev) => [...prev, { ...profile, id: `prof-${Date.now()}` }]);
    showToast(`Port-Profil „${profile.name}“ gespeichert`);
  };

  const handleDeleteProfile = (id: string) => {
    setProfiles((prev) => prev.filter((p) => p.id !== id));
    showToast('Port-Profil entfernt');
  };

  const handleAddMaintenanceWindow = (win: Omit<MaintenanceWindow, 'id'>) => {
    const created: MaintenanceWindow = { ...win, id: `mw-${Date.now()}` };
    setMaintenanceWindows((prev) => [created, ...prev]);
    pushEvent(
      activeSiteId,
      'info',
      'Firmware',
      activeSite.name,
      `Wartungsfenster „${created.name}“ (${created.dayOfWeek}, ${created.startTime}–${created.endTime} Uhr) geplant.`
    );
    showToast(`Wartungsfenster „${created.name}“ gespeichert`);
  };

  const handleToggleMaintenanceWindow = (id: string) => {
    setMaintenanceWindows((prev) =>
      prev.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m))
    );
  };

  const handleDeleteMaintenanceWindow = (id: string) => {
    const target = maintenanceWindows.find((m) => m.id === id);
    setMaintenanceWindows((prev) => prev.filter((m) => m.id !== id));
    if (target) {
      pushEvent(
        activeSiteId,
        'warning',
        'Firmware',
        activeSite.name,
        `Wartungsfenster „${target.name}“ gelöscht.`
      );
      showToast(`Wartungsfenster entfernt`);
    }
  };

  const buildPreRebootBackupBundle = (
    win: MaintenanceWindow,
    targetSwitches: MikroTikSwitch[]
  ): { filename: string; content: string } => {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const filename = `${activeSite.id}-pre-reboot-backup-${win.targetFirmware}-${stamp}.rsc`;
    const header = [
      `# StrataFi Automatischer Pre-Reboot Backup-Snapshot`,
      `# Wartungsfenster: ${win.name}`,
      `# Standort: ${activeSite.name} (${activeSite.city})`,
      `# RouterOS Ziel-Version: ${win.targetFirmware}`,
      `# Enthaltene Switche: ${targetSwitches.map((s) => s.name).join(', ')}`,
      '',
      ...targetSwitches.map(
        (s) =>
          `# /system backup save name="${s.name.toLowerCase()}-pre-${win.targetFirmware}" dont-encrypt=no`
      ),
      '',
    ].join('\n');

    const body = targetSwitches
      .map((sw) => generateSwitchRouterOsScript(sw, siteVlans))
      .join('\n\n# ============================================================\n\n');

    return { filename, content: `${header}\n${body}` };
  };

  const handleDownloadMaintenanceBackup = async (win: MaintenanceWindow) => {
    if (win.lastBackupFile) {
      try {
        const res = await fetch(
          `/api/hardware/backups/${encodeURIComponent(win.lastBackupFile)}`
        );
        if (res.ok) {
          const text = await res.text();
          downloadTextFile(win.lastBackupFile, text);
          showToast(`Server-Backup (${win.lastBackupFile}) geladen`);
          return;
        }
      } catch {
        // Fallback to local generation if file is not present on server
      }
    }
    const targets = resolveMaintenanceTargets(win, siteSwitches);
    const { filename, content } = buildPreRebootBackupBundle(
      win,
      targets.length > 0 ? targets : siteSwitches
    );
    downloadTextFile(win.lastBackupFile ?? filename, content);
    showToast(`Pre-Reboot Backup (${win.lastBackupFile ?? filename}) geladen`);
  };

  const handleRunMaintenanceWindow = async (id: string) => {
    const win = maintenanceWindows.find((m) => m.id === id);
    if (!win) return;
    const targets = resolveMaintenanceTargets(win, siteSwitches);
    if (targets.length === 0) {
      showToast('Keine aktiven Ziel-Switche für dieses Wartungsfenster vorhanden');
      return;
    }

    showToast(`Wartungsfenster „${win.name}“ wird auf dem Server-Daemon gestartet...`);

    try {
      // Ensure latest maintenance windows & switches are persisted before daemon execution
      await fetch('/api/cluster/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(latestPayloadRef.current),
      });

      const res = await fetch(`/api/hardware/maintenance/${encodeURIComponent(id)}/run`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        backupFile?: string;
        succeeded?: number;
        failed?: number;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        showToast(data?.error ?? 'Wartungsfenster konnte nicht ausgeführt werden');
        return;
      }

      // Refresh persisted state & controller info after daemon completes
      const stateRes = await fetch('/api/cluster/state');
      if (stateRes.ok) {
        const hydrated = (await stateRes.json()) as {
          exists?: boolean;
          state?: Partial<PersistedState> | null;
        };
        if (hydrated.exists && hydrated.state) {
          if (Array.isArray(hydrated.state.maintenanceWindows)) {
            setMaintenanceWindows(hydrated.state.maintenanceWindows);
          }
          if (Array.isArray(hydrated.state.events)) {
            setEvents(hydrated.state.events);
          }
        }
      }
      void fetchControllerInfo();
      showToast(
        `Wartungsfenster abgeschlossen (${data.succeeded ?? 0} erfolgreich, ${data.failed ?? 0} fehlgeschlagen)`
      );
    } catch {
      showToast('Controller-Daemon für Wartungsfenster nicht erreichbar');
    }
  };

  const handleResetController = () => {
    localStorage.removeItem(STORAGE_KEY);
    fetch('/api/cluster/state', { method: 'DELETE' })
      .then(() => fetchControllerInfo())
      .catch(() => {});
    setSites(INITIAL_SITES);
    setActiveSiteId(INITIAL_SITES[0].id);
    setSwitches([]);
    setVlans(INITIAL_VLANS);
    setProfiles(INITIAL_PORT_PROFILES);
    setEvents([]);
    setThroughputHistory([]);
    setMaintenanceWindows(INITIAL_MAINTENANCE_WINDOWS);
    setApiConfig(INITIAL_REST_API_CONFIG);
    setSnmpConfig(INITIAL_SNMPV3_CONFIG);
    setSetupProfile(DEFAULT_SETUP_PROFILE);
    setSetupIsRerun(false);
    setShowSetupWizard(true);
    setSnmpMetricsMap({});
    setSelectedSwitchId(null);
    showToast('Controller auf Werkseinstellungen zurückgesetzt');
  };

  const handleCompleteFirstRunSetup = (result: FirstRunSetupResult) => {
    const primaryId = sites[0]?.id ?? INITIAL_SITES[0].id;
    const updatedSites = sites.map((s, idx) =>
      idx === 0
        ? {
            ...s,
            name: result.primarySite.name,
            city: result.primarySite.city,
            subnet: result.primarySite.subnet,
            rstpMode: result.primarySite.rstpMode,
          }
        : s
    );

    const nextApiConfig: RestApiConfig = { ...apiConfig, ...result.apiConfig };
    const nextSnmpConfig: SnmpV3Config = { ...snmpConfig, ...result.snmpConfig };
    const sampleTime = shortTimeLabel();

    const adoptedList = result.adoptedSwitches.map((item) => ({
      ...item.sw,
      ports: mergePortHistories([], item.sw.ports, sampleTime),
    }));

    const rebuiltSnmp: Record<string, SwitchSnmpMetrics> = {};
    result.adoptedSwitches.forEach((item) => {
      rebuiltSnmp[item.sw.id] = {
        ...item.snmpMetrics,
        historyBytesPerSec: [
          item.snmpMetrics.rxBytesPerSec + item.snmpMetrics.txBytesPerSec,
        ],
      };
    });

    setSites(updatedSites);
    setActiveSiteId(primaryId);
    if (adoptedList.length > 0) {
      setSwitches((prev) => {
        const merged = [...prev];
        adoptedList.forEach((sw) => {
          const idx = merged.findIndex((x) => x.id === sw.id || x.ip === sw.ip);
          if (idx >= 0) merged[idx] = sw;
          else merged.push(sw);
        });
        return merged;
      });
      setSnmpMetricsMap((prev) => ({ ...prev, ...rebuiltSnmp }));
    }
    setApiConfig(nextApiConfig);
    setSnmpConfig(nextSnmpConfig);
    setSetupProfile(result.setupProfile);
    setDarkMode(result.darkMode);
    setSelectedSwitchId(null);
    setShowSetupWizard(false);
    setSetupIsRerun(false);
    setActiveSection('dashboard');

    pushEvent(
      primaryId,
      'success',
      'System',
      result.setupProfile.controllerName,
      `Ersteinrichtung abgeschlossen (${adoptedList.length} Hardware-Switche direkt verbunden, Admin: ${result.setupProfile.adminUsername}).`
    );
    bumpSave();
    fetchControllerInfo();
    showToast(`${result.setupProfile.controllerName} erfolgreich eingerichtet`);
  };

  const handleExportControllerBackup = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `stratafi-controller-backup-${stamp}.json`,
      JSON.stringify(latestPayloadRef.current, null, 2)
    );
    pushEvent(
      activeSiteId,
      'info',
      'System',
      setupProfile.controllerName || 'StrataFi Controller',
      `Klartext-Controller-Backup (stratafi-controller-backup-${stamp}.json) exportiert.`
    );
    showToast('StrataFi Controller-Backup heruntergeladen');
  };

  const handleExportPqcBackup = async (
    cipher: BackupAeadCipher,
    passphrase: string
  ): Promise<void> => {
    try {
      const res = await fetch('/api/backup/encrypt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: latestPayloadRef.current,
          cipher,
          passphrase: passphrase.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        filename?: string;
        envelope?: unknown;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.envelope || !data.filename) {
        showToast(data?.error ?? 'PQC-Backup fehlgeschlagen');
        return;
      }

      const content = JSON.stringify(data.envelope, null, 2);
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      pushEvent(
        activeSiteId,
        'success',
        'System',
        'PQC-Tresor',
        `Verschlüsseltes PQC-Backup „${data.filename}“ (${cipher}, ML-KEM-1024+X25519, ML-DSA-87 signiert, 3-Level Audit PASS) exportiert.`
      );
      showToast(`PQC-Backup (${cipher} + ML-DSA-87) heruntergeladen`);
      void fetchControllerInfo();
    } catch {
      showToast('PQC-Backup-Dienst nicht erreichbar');
    }
  };

  const applyRestoredState = (
    parsed: Partial<PersistedState>,
    sourceLabel: string
  ): boolean => {
    if (!Array.isArray(parsed.switches)) {
      showToast('Ungültiges Backup: Keine gültige Switch-Konfiguration enthalten');
      return false;
    }
    if (Array.isArray(parsed.sites) && parsed.sites.length > 0) {
      setSites(parsed.sites);
      setActiveSiteId(parsed.sites[0].id);
    }
    setSwitches(parsed.switches);
    if (Array.isArray(parsed.vlans)) setVlans(parsed.vlans);
    if (Array.isArray(parsed.profiles)) setProfiles(parsed.profiles);
    if (Array.isArray(parsed.events)) setEvents(parsed.events);
    if (Array.isArray(parsed.maintenanceWindows)) {
      setMaintenanceWindows(parsed.maintenanceWindows);
    }
    if (parsed.apiConfig) setApiConfig(parsed.apiConfig);
    if (parsed.snmpConfig) setSnmpConfig(parsed.snmpConfig);
    if (parsed.githubRepo) {
      setGithubRepo({ ...DEFAULT_GITHUB_REPO, ...parsed.githubRepo });
    }
    if (typeof parsed.darkMode === 'boolean') setDarkMode(parsed.darkMode);
    setSetupProfile({
      ...DEFAULT_SETUP_PROFILE,
      ...(parsed.setupProfile ?? {}),
      completed: true,
      deploymentMode: 'production-lan',
      completedAt: parsed.setupProfile?.completedAt ?? new Date().toISOString(),
    });

    setSnmpMetricsMap({});
    setThroughputHistory([]);
    setSelectedSwitchId(null);
    setShowSetupWizard(false);
    setSetupIsRerun(false);
    bumpSave();
    pushEvent(
      activeSiteId,
      'success',
      'System',
      'StrataFi Controller',
      `${sourceLabel} mit ${parsed.switches.length} Switchen erfolgreich wiederhergestellt.`
    );
    showToast(`${sourceLabel} wiederhergestellt (${parsed.switches.length} Switche)`);
    return true;
  };

  const handleImportControllerBackup = async (
    rawJson: string,
    passphrase?: string
  ): Promise<{ ok: boolean; needsPassphrase?: boolean; error?: string }> => {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;

      // Detect Hybrid PQC encrypted & ML-DSA-87 signed backup envelope
      if (parsed && parsed.format === 'stratafi-pqc-backup-v1') {
        const res = await fetch('/api/backup/decrypt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ envelope: parsed, passphrase }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          state?: Partial<PersistedState>;
          cipher?: string;
          decryptedVia?: string;
          needsPassphrase?: boolean;
          error?: string;
        } | null;

        if (!res.ok || !data?.ok || !data.state) {
          const errMsg = data?.error ?? 'PQC-Backup konnte nicht entschlüsselt werden.';
          showToast(errMsg);
          return {
            ok: false,
            needsPassphrase: Boolean(data?.needsPassphrase),
            error: errMsg,
          };
        }

        const via =
          data.decryptedVia === 'scrypt-passphrase'
            ? 'scrypt Recovery-Passphrase'
            : 'ML-KEM-1024 + X25519';
        const ok = applyRestoredState(
          data.state,
          `PQC-Backup (ML-DSA-87 verifiziert, ${data.cipher ?? 'AEAD'}, ${via})`
        );
        return { ok };
      }

      const ok = applyRestoredState(parsed as Partial<PersistedState>, 'Controller-Backup');
      return { ok };
    } catch {
      const errMsg = 'Backup-Datei konnte nicht gelesen werden (ungültiges JSON).';
      showToast(errMsg);
      return { ok: false, error: errMsg };
    }
  };

  const handleLockSession = async () => {
    const token = sessionStorage.getItem(AUTH_TOKEN_KEY) ?? '';
    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
      sessionStorage.removeItem(AUTH_TOKEN_KEY);
    }
    await checkAuthStatus();
    showToast('ML-DSA-87 Administrator-Sitzung gesperrt');
  };

  const handleUpdateGitHubRepo = (next: GitHubRepoConfig) => {
    setGithubRepo(next);
    bumpSave();
    showToast(
      next.owner && next.repo
        ? `GitHub-Repository ${next.owner}/${next.repo} verknüpft`
        : 'GitHub-Verknüpfung aktualisiert'
    );
  };

  const handleUpdateSnmpConfig = (patch: Partial<SnmpV3Config>) => {
    const nextCfg = { ...snmpConfig, ...patch };
    setSnmpConfig(nextCfg);
    if (patch.broadcastStormThresholdPps !== undefined) {
      setSnmpMetricsMap((prev) => {
        const updated: Record<string, SwitchSnmpMetrics> = {};
        Object.entries(prev).forEach(([id, m]) => {
          const stormStatus: SwitchSnmpMetrics['stormStatus'] =
            m.broadcastPps >= nextCfg.broadcastStormThresholdPps
              ? 'storm'
              : m.broadcastPps >= nextCfg.broadcastStormThresholdPps * 0.72
                ? 'elevated'
                : 'normal';
          updated[id] = {
            ...m,
            stormStatus,
            stormPortName: stormStatus === 'normal' ? undefined : m.stormPortName,
          };
        });
        return updated;
      });
    }
  };

  const handlePollSnmpNow = () => {
    void pollHardwareSwitches(true);
  };

  const handleMitigateStorm = async (switchId: string, portName?: string) => {
    const sw = switches.find((s) => s.id === switchId);
    if (!sw) return;
    const targetPort =
      portName ||
      sw.ports.find((p) => p.enabled && p.linkUp)?.name ||
      sw.ports[0]?.name;
    if (!targetPort) return;

    try {
      const res = await fetch(
        `/api/hardware/switches/${encodeURIComponent(sw.id)}/storm-control`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            portName: targetPort,
            sw,
            apiConfig: apiConfigRef.current,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        pushEvent(
          sw.siteId,
          'critical',
          'Port',
          sw.name,
          `Storm-Control auf ${targetPort} fehlgeschlagen: ${data?.error ?? `HTTP ${res.status}`}`
        );
        showToast(data?.error ?? 'Storm-Control fehlgeschlagen');
        return;
      }

      setSwitches((prev) =>
        prev.map((item) => {
          if (item.id !== switchId) return item;
          return {
            ...item,
            ports: item.ports.map((p) =>
              p.name === targetPort ? { ...p, isolation: true } : p
            ),
          };
        })
      );
      pushEvent(
        sw.siteId,
        'success',
        'Port',
        sw.name,
        `Broadcast-Storm-Control (Bridge-Horizon) auf ${targetPort} via RouterOS API aktiviert.`
      );
      bumpSave();
      showToast(`Storm-Control auf ${sw.name} (${targetPort}) aktiviert`);
      void pollHardwareSwitches(false);
    } catch {
      showToast('Hardware-API für Storm-Control nicht erreichbar');
    }
  };

  if (showSetupWizard) {
    const primarySite = sites[0] ?? INITIAL_SITES[0];
    return (
      <FirstRunSetupWizard
        initialProfile={setupProfile}
        initialPrimarySite={primarySite}
        initialApiConfig={apiConfig}
        initialSnmpConfig={snmpConfig}
        runtimeInfo={runtimeInfo}
        darkMode={darkMode}
        isRerun={setupIsRerun}
        onToggleDarkMode={setDarkMode}
        onComplete={handleCompleteFirstRunSetup}
        onImportBackup={(raw) => {
          void handleImportControllerBackup(raw);
          return true;
        }}
        onCancelRerun={
          setupIsRerun
            ? () => {
                setShowSetupWizard(false);
                setSetupIsRerun(false);
              }
            : undefined
        }
      />
    );
  }

  return (
    <div className="min-h-screen flex bg-[#F6F7F9] dark:bg-[#0D1117] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <div className="hidden lg:flex">
        <Sidebar
          activeSection={activeSection}
          onSelectSection={(sec) => {
            setActiveSection(sec);
            setMobileMenuOpen(false);
          }}
          sites={sites}
          activeSiteId={activeSiteId}
          onSelectSite={(id) => {
            setActiveSiteId(id);
            setSelectedSwitchId(null);
          }}
          pendingAdoptCount={pendingAdoptCount}
          dirtyConfigCount={dirtyConfigCount}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          onResetController={handleResetController}
          version={runtimeInfo?.version}
          iteration={runtimeInfo?.iteration}
        />
      </div>

      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="relative z-10 flex">
            <Sidebar
              activeSection={activeSection}
              onSelectSection={(sec) => {
                setActiveSection(sec);
                setMobileMenuOpen(false);
              }}
              sites={sites}
              activeSiteId={activeSiteId}
              onSelectSite={(id) => {
                setActiveSiteId(id);
                setSelectedSwitchId(null);
              }}
              pendingAdoptCount={pendingAdoptCount}
              dirtyConfigCount={dirtyConfigCount}
              darkMode={darkMode}
              onToggleDarkMode={() => setDarkMode((d) => !d)}
              onResetController={handleResetController}
              version={runtimeInfo?.version}
              iteration={runtimeInfo?.iteration}
            />
          </div>
          <button
            type="button"
            aria-label="Menü schließen"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-slate-950/50"
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Header */}
        <header className="h-14 sticky top-0 z-30 bg-white/95 dark:bg-[#131720]/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 px-5 lg:px-7 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Navigation öffnen"
              className="lg:hidden p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>

            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-2 text-sm min-w-0 whitespace-nowrap"
            >
              <span className="text-slate-500 dark:text-slate-400 truncate hidden sm:inline">
                {activeSite.name}
              </span>
              <span
                aria-hidden="true"
                className="text-slate-300 dark:text-slate-700 hidden sm:inline"
              >
                /
              </span>
              <h1 className="font-display font-semibold text-slate-900 dark:text-white truncate">
                {SECTION_LABELS[activeSection]}
              </h1>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {dirtyConfigCount > 0 && (
              <button
                type="button"
                disabled={isSyncing}
                onClick={handleSyncCluster}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-xs font-medium whitespace-nowrap transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>
                  {isSyncing
                    ? 'Synchronisiere...'
                    : `Cluster synchronisieren (${dirtyConfigCount})`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowAdoptModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Switch verbinden</span>
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main className="flex-1 p-5 lg:p-7 max-w-[1600px] w-full mx-auto">
          {activeSection === 'dashboard' && (
            <DashboardView
              site={activeSite}
              switches={siteSwitches}
              events={siteEvents}
              throughputHistory={throughputHistory}
              liveTelemetry={liveTelemetry}
              onToggleLiveTelemetry={() => setLiveTelemetry((v) => !v)}
              onSelectSwitch={setSelectedSwitchId}
              onAdoptSwitch={handleAdoptSwitch}
              onUpgradeFirmware={handleUpgradeFirmware}
              onNavigate={setActiveSection}
              onExportTelemetry={(format, range) => {
                const label = format.toUpperCase();
                pushEvent(
                  activeSiteId,
                  'info',
                  'System',
                  activeSite.name,
                  `Live-Telemetrie und Traffic-Statistiken (${range}) als ${label} exportiert.`
                );
                showToast(`Telemetrie- & Traffic-Export (.${format}) heruntergeladen`);
              }}
              maintenanceWindows={siteMaintenanceWindows}
              onAddMaintenanceWindow={handleAddMaintenanceWindow}
              onToggleMaintenanceWindow={handleToggleMaintenanceWindow}
              onDeleteMaintenanceWindow={handleDeleteMaintenanceWindow}
              onRunMaintenanceWindow={handleRunMaintenanceWindow}
              onDownloadMaintenanceBackup={handleDownloadMaintenanceBackup}
              snmpConfig={snmpConfig}
              snmpMetricsMap={snmpMetricsMap}
              snmpCredsConfigured={Boolean(runtimeInfo?.snmpCredsConfigured)}
              snmpPort={runtimeInfo?.snmpPort ?? 161}
              onUpdateSnmpConfig={handleUpdateSnmpConfig}
              onSaveSnmpCredentials={handleSaveSnmpCredentials}
              onPollSnmpNow={handlePollSnmpNow}
              onMitigateStorm={handleMitigateStorm}
              onOpenAdoptModal={() => setShowAdoptModal(true)}
            />
          )}

          {activeSection === 'topology' && (
            <TopologyView
              site={activeSite}
              switches={siteSwitches}
              selectedSwitchId={selectedSwitchId}
              onSelectSwitch={setSelectedSwitchId}
            />
          )}

          {activeSection === 'devices' && (
            <DevicesView
              switches={siteSwitches}
              selectedSwitchId={selectedSwitchId}
              onSelectSwitch={setSelectedSwitchId}
              onAdoptSwitch={handleAdoptSwitch}
              onUpgradeFirmware={handleUpgradeFirmware}
              onBulkUpgradeFirmware={handleBulkUpgradeFirmware}
              onOpenAdoptModal={() => setShowAdoptModal(true)}
            />
          )}

          {activeSection === 'ports' && (
            <PortManagerView
              switches={siteSwitches}
              vlans={siteVlans}
              profiles={profiles}
              onUpdatePort={handleUpdatePort}
              onPowerCyclePort={handlePowerCyclePort}
              onResetPortCounters={handleResetPortCounters}
              onBatchUpdatePorts={handleBatchUpdatePorts}
              onBatchApplyProfile={handleBatchApplyProfile}
              onSelectSwitch={setSelectedSwitchId}
              onOpenAdoptModal={() => setShowAdoptModal(true)}
            />
          )}

          {activeSection === 'vlans' && (
            <VlansProfilesView
              siteId={activeSiteId}
              vlans={siteVlans}
              profiles={profiles}
              onAddVlan={handleAddVlan}
              onDeleteVlan={handleDeleteVlan}
              onAddProfile={handleAddProfile}
              onDeleteProfile={handleDeleteProfile}
            />
          )}

          {activeSection === 'routeros' && (
            <RouterOsSyncView
              site={activeSite}
              switches={siteSwitches}
              vlans={siteVlans}
              apiConfig={apiConfig}
              hardwareCredsConfigured={Boolean(runtimeInfo?.hardwareCredsConfigured)}
              onUpdateApiConfig={(patch) =>
                setApiConfig((prev) => ({ ...prev, ...patch }))
              }
              onSaveHardwareCredentials={handleSaveHardwareCredentials}
              onSyncCluster={handleSyncCluster}
              isSyncing={isSyncing}
            />
          )}

          {activeSection === 'events' && <EventsView events={siteEvents} />}

          {activeSection === 'controller' && (
            <WindowsControllerView
              runtimeInfo={runtimeInfo}
              setupProfile={setupProfile}
              githubRepo={githubRepo}
              serverSyncStatus={serverSyncStatus}
              authStatus={authStatus}
              onRefreshRuntime={fetchControllerInfo}
              onUpdateGitHubRepo={handleUpdateGitHubRepo}
              onExportControllerBackup={handleExportControllerBackup}
              onExportPqcBackup={handleExportPqcBackup}
              onImportControllerBackup={handleImportControllerBackup}
              onLockSession={() => void handleLockSession()}
              onReopenSetupWizard={() => {
                setSetupIsRerun(true);
                setShowSetupWizard(true);
              }}
            />
          )}
        </main>
      </div>

      {/* Signature Slide-Over Device Inspector */}
      {selectedSwitch && (
        <>
          <div
            onClick={() => setSelectedSwitchId(null)}
            className="fixed inset-0 z-30 bg-slate-950/20 dark:bg-slate-950/45"
            aria-hidden="true"
          />
          <DeviceInspector
            sw={selectedSwitch}
            vlans={siteVlans}
            profiles={profiles}
            onClose={() => setSelectedSwitchId(null)}
            onUpdateSwitch={handleUpdateSwitch}
            onUpdatePort={handleUpdatePort}
            onApplyProfileToPort={handleApplyProfileToPort}
            onPowerCyclePort={handlePowerCyclePort}
            onAdoptSwitch={handleAdoptSwitch}
            onUpgradeFirmware={handleUpgradeFirmware}
            onRebootSwitch={handleRebootSwitch}
            onDeleteSwitch={handleDeleteSwitch}
          />
        </>
      )}

      {/* Real Hardware Adopt / Connect Switch Modal */}
      {showAdoptModal && (
        <AdoptModal
          siteId={activeSiteId}
          siteSwitches={siteSwitches}
          apiConfig={apiConfig}
          hardwareCredsConfigured={Boolean(runtimeInfo?.hardwareCredsConfigured)}
          onClose={() => setShowAdoptModal(false)}
          onAdoptedSwitch={handleAdoptedSwitch}
        />
      )}

      {/* Post-Quantum ML-DSA-87 Admin Login Modal */}
      {authStatus.authConfigured && !authStatus.authenticated && (
        <LoginModal
          controllerName={setupProfile.controllerName}
          defaultUsername={setupProfile.adminUsername}
          pqcStatus={runtimeInfo?.pqcStatus}
          onAuthenticated={(token, username) => {
            sessionStorage.setItem(AUTH_TOKEN_KEY, token);
            setAuthStatus({
              authConfigured: true,
              authenticated: true,
              username,
            });
            showToast(`Angemeldet als ${username} (ML-DSA-87 Sitzung aktiv)`);
          }}
        />
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-4 py-2.5 rounded-lg shadow-xl text-xs font-medium flex items-center gap-3"
        >
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Hinweis schließen"
            className="opacity-70 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
