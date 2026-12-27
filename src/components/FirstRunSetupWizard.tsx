import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Loader2,
  Moon,
  Radar,
  RefreshCw,
  Server,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';
import {
  ClusterSite,
  ControllerRuntimeInfo,
  ControllerSetupProfile,
  DiscoveredMikroTikDevice,
  MikroTikSwitch,
  RestApiConfig,
  SnmpV3Config,
  SwitchSnmpMetrics,
} from '../types/cluster';
import { apiFetch, setAuthToken } from '../utils/apiFetch';

export interface FirstRunSetupResult {
  setupProfile: ControllerSetupProfile;
  primarySite: {
    name: string;
    city: string;
    subnet: string;
    rstpMode: 'rstp' | 'mstp';
  };
  apiConfig: Partial<RestApiConfig>;
  snmpConfig: Partial<SnmpV3Config>;
  adoptedSwitches: { sw: MikroTikSwitch; snmpMetrics: SwitchSnmpMetrics }[];
  darkMode: boolean;
}

interface FirstRunSetupWizardProps {
  initialProfile: ControllerSetupProfile;
  initialPrimarySite: ClusterSite;
  initialApiConfig: RestApiConfig;
  initialSnmpConfig: SnmpV3Config;
  runtimeInfo: ControllerRuntimeInfo | null;
  darkMode: boolean;
  isRerun: boolean;
  onToggleDarkMode: (next: boolean) => void;
  onComplete: (result: FirstRunSetupResult) => void;
  onImportBackup: (rawJson: string) => boolean;
  onCancelRerun?: () => void;
}

const STEPS = [
  { id: 1, title: 'Controller & Region', desc: 'Name, Zeitzone und Design' },
  { id: 2, title: 'Admin-Konto', desc: 'Lokaler Controller-Zugang' },
  { id: 3, title: 'Standort & API', desc: 'RouterOS v7 & SNMPv3' },
  { id: 4, title: 'MNDP LAN-Scan', desc: 'Echte MikroTik-Hardware' },
  { id: 5, title: 'Zusammenfassung', desc: 'Prüfen & Initialisieren' },
] as const;

function evaluatePasswordStrength(pw: string): {
  score: number;
  label: string;
  barClass: string;
} {
  if (!pw) {
    return {
      score: 0,
      label: 'Noch kein Passwort',
      barClass: 'bg-slate-300 dark:bg-slate-700',
    };
  }
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/[0-9]/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score += 1;

  if (score <= 1) {
    return { score, label: 'Schwach (mind. 8 Zeichen)', barClass: 'bg-rose-500' };
  }
  if (score === 2) return { score, label: 'Mittel', barClass: 'bg-amber-500' };
  if (score === 3) return { score, label: 'Gut', barClass: 'bg-[#006FFF]' };
  return { score, label: 'Stark', barClass: 'bg-emerald-500' };
}

export const FirstRunSetupWizard: React.FC<FirstRunSetupWizardProps> = ({
  initialProfile,
  initialPrimarySite,
  initialApiConfig,
  initialSnmpConfig,
  runtimeInfo,
  darkMode,
  isRerun,
  onToggleDarkMode,
  onComplete,
  onImportBackup,
  onCancelRerun,
}) => {
  const [step, setStep] = useState<number>(1);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Step 1: Controller & Region
  const [controllerName, setControllerName] = useState<string>(
    initialProfile.controllerName || 'StrataFi Core HQ'
  );
  const [country, setCountry] = useState<string>(initialProfile.country || 'Deutschland');
  const [timezone, setTimezone] = useState<string>(initialProfile.timezone || 'Europe/Berlin');

  // Step 2: Local Admin Account
  const [adminUsername, setAdminUsername] = useState<string>(
    initialProfile.adminUsername || 'admin'
  );
  const [adminEmail, setAdminEmail] = useState<string>(initialProfile.adminEmail || '');
  const [adminPassword, setAdminPassword] = useState<string>('');
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  // Step 3: Primary Site & RouterOS / SNMPv3 Defaults
  const [siteName, setSiteName] = useState<string>(initialPrimarySite.name);
  const [siteCity, setSiteCity] = useState<string>(initialPrimarySite.city);
  const [siteSubnet, setSiteSubnet] = useState<string>(initialPrimarySite.subnet);
  const [rstpMode, setRstpMode] = useState<'rstp' | 'mstp'>(initialPrimarySite.rstpMode);
  const [apiProtocol, setApiProtocol] = useState<'https' | 'http'>(initialApiConfig.protocol);
  const [apiPort, setApiPort] = useState<number>(initialApiConfig.port);
  const [apiUsername, setApiUsername] = useState<string>(initialApiConfig.username);
  const [apiPassword, setApiPassword] = useState<string>('');
  const [showApiPassword, setShowApiPassword] = useState<boolean>(false);
  const [verifyTls, setVerifyTls] = useState<boolean>(initialApiConfig.verifyTls);
  const [autoBackup, setAutoBackup] = useState<boolean>(initialApiConfig.autoBackupBeforePush);
  const [snmpEnabled, setSnmpEnabled] = useState<boolean>(initialSnmpConfig.enabled);
  const [snmpSecurityName, setSnmpSecurityName] = useState<string>(
    initialSnmpConfig.securityName
  );

  // Step 4: Live MNDP Discovery
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredMikroTikDevice[]>([]);
  const [selectedIps, setSelectedIps] = useState<string[]>([]);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [hasScanned, setHasScanned] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Step 5: Provisioning State
  const [isProvisioning, setIsProvisioning] = useState<boolean>(false);
  const [provisionStatus, setProvisionStatus] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const adminAlreadyConfigured =
    Boolean(runtimeInfo?.adminConfigured) || initialProfile.adminPasswordConfigured;
  const pwStrength = useMemo(() => evaluatePasswordStrength(adminPassword), [adminPassword]);

  const runMndpScan = async () => {
    setIsScanning(true);
    setScanError(null);
    try {
      const res = await apiFetch('/api/hardware/discover', { method: 'POST' });
      const data = (await res.json().catch(() => null)) as {
        devices?: DiscoveredMikroTikDevice[];
        error?: string;
      } | null;
      if (!res.ok) {
        setScanError(data?.error ?? 'MNDP-Netzwerkscan konnte nicht gestartet werden.');
        return;
      }
      const list = Array.isArray(data?.devices) ? data.devices : [];
      setDiscoveredDevices(list);
      setSelectedIps(list.map((d) => d.ip));
      setHasScanned(true);
    } catch {
      setScanError('Controller-Backend für MNDP-Scan nicht erreichbar.');
    } finally {
      setIsScanning(false);
    }
  };

  useEffect(() => {
    if (step === 4 && !hasScanned && !isScanning) {
      runMndpScan();
    }
  }, [step, hasScanned, isScanning]);

  const validateCurrentStep = (): string | null => {
    if (step === 1) {
      if (controllerName.trim().length < 2) {
        return 'Bitte geben Sie einen gültigen Controller-Namen (mind. 2 Zeichen) ein.';
      }
    }
    if (step === 2) {
      if (adminUsername.trim().length < 2) {
        return 'Der Administrator-Benutzername muss mindestens 2 Zeichen lang sein.';
      }
      if (!adminAlreadyConfigured && adminPassword.length > 0 && adminPassword.length < 8) {
        return 'Das lokale Admin-Passwort muss mindestens 8 Zeichen lang sein.';
      }
      if (adminPassword.length > 0 && adminPassword !== adminPasswordConfirm) {
        return 'Die eingegebenen Passwörter stimmen nicht überein.';
      }
    }
    if (step === 3) {
      if (siteName.trim().length < 2) {
        return 'Bitte geben Sie einen Standort-Namen für Ihren ersten Cluster an.';
      }
      if (!siteSubnet.trim().includes('/')) {
        return 'Bitte geben Sie das Management-Subnetz im CIDR-Format (z. B. 10.10.10.0/24) an.';
      }
    }
    return null;
  };

  const handleNext = () => {
    const err = validateCurrentStep();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setStep((s) => Math.min(5, s + 1));
  };

  const handleBack = () => {
    setErrorMsg(null);
    setStep((s) => Math.max(1, s - 1));
  };

  const toggleIpSelection = (ip: string) => {
    setSelectedIps((prev) =>
      prev.includes(ip) ? prev.filter((item) => item !== ip) : [...prev, ip]
    );
  };

  const handleBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const ok = onImportBackup(reader.result);
        if (!ok) {
          setErrorMsg('Die ausgewählte Datei ist kein gültiges StrataFi Controller-Backup.');
        }
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleFinishProvisioning = async () => {
    const err = validateCurrentStep();
    if (err) {
      setErrorMsg(err);
      return;
    }

    setErrorMsg(null);
    setIsProvisioning(true);
    setProvisionStatus('Lokales Administrator-Konto wird gespeichert...');

    const finalControllerName = controllerName.trim() || 'StrataFi Core HQ';
    const finalAdminUser = adminUsername.trim() || 'admin';
    const finalApiUser = apiUsername.trim() || 'admin';
    let serverAdminConfigured = adminAlreadyConfigured;

    try {
      const res = await apiFetch('/api/controller/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          controllerName: finalControllerName,
          adminUsername: finalAdminUser,
          adminPassword,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { adminConfigured?: boolean; token?: string };
        serverAdminConfigured = Boolean(data.adminConfigured);
        if (typeof data.token === 'string' && data.token.length > 0) {
          setAuthToken(data.token);
        }
      } else {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        if (errBody?.error) {
          setIsProvisioning(false);
          setProvisionStatus('');
          setErrorMsg(errBody.error);
          return;
        }
      }
    } catch {
      setIsProvisioning(false);
      setProvisionStatus('');
      setErrorMsg('Controller-Server ist nicht erreichbar.');
      return;
    }

    // Store default RouterOS REST API credentials server-side (never in browser localStorage)
    if (apiPassword.length > 0 || finalApiUser) {
      setProvisionStatus('RouterOS REST API Zugangsdaten werden lokal hinterlegt...');
      try {
        await apiFetch('/api/hardware/credentials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: finalApiUser,
            ...(apiPassword.length > 0 ? { password: apiPassword } : {}),
          }),
        });
      } catch {
        // Non-blocking if user configures credentials later
      }
    }

    // Probe any real MNDP-discovered switches selected by the user
    const adoptedSwitches: { sw: MikroTikSwitch; snmpMetrics: SwitchSnmpMetrics }[] = [];
    for (let i = 0; i < selectedIps.length; i++) {
      const ip = selectedIps[i];
      setProvisionStatus(`Verbinde mit MikroTik Switch ${ip} (${i + 1}/${selectedIps.length})...`);
      try {
        const probeRes = await apiFetch('/api/hardware/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ip,
            protocol: apiProtocol,
            port: apiPort,
            username: finalApiUser,
            password: apiPassword,
            verifyTls,
            siteId: initialPrimarySite.id,
            role: i === 0 ? 'Core Master' : 'Access',
            locationRack: 'Rack 01',
            saveCredentials: true,
          }),
        });
        if (probeRes.ok) {
          const probeData = (await probeRes.json()) as {
            ok?: boolean;
            sw?: MikroTikSwitch;
            snmpMetrics?: SwitchSnmpMetrics;
          };
          if (probeData.ok && probeData.sw && probeData.snmpMetrics) {
            adoptedSwitches.push({
              sw: probeData.sw,
              snmpMetrics: probeData.snmpMetrics,
            });
          }
        }
      } catch {
        // Individual switch probe failure does not block controller initialization
      }
    }

    setProvisionStatus('StrataFi Controller wird gestartet...');
    onComplete({
      setupProfile: {
        completed: true,
        completedAt: new Date().toISOString(),
        controllerName: finalControllerName,
        country,
        timezone,
        adminUsername: finalAdminUser,
        adminEmail: adminEmail.trim() || undefined,
        adminPasswordConfigured: serverAdminConfigured || adminPassword.length >= 8,
        deploymentMode: 'production-lan',
      },
      primarySite: {
        name: siteName.trim() || initialPrimarySite.name,
        city: siteCity.trim() || initialPrimarySite.city,
        subnet: siteSubnet.trim() || initialPrimarySite.subnet,
        rstpMode,
      },
      apiConfig: {
        protocol: apiProtocol,
        port: apiPort,
        username: finalApiUser,
        verifyTls,
        autoBackupBeforePush: autoBackup,
      },
      snmpConfig: {
        enabled: snmpEnabled,
        securityName: snmpSecurityName.trim() || 'stratafi-snmpv3-ro',
      },
      adoptedSwitches,
      darkMode,
    });
  };

  const primaryUrl = runtimeInfo?.localUrls?.[0] ?? 'http://localhost:3000';

  return (
    <div className="min-h-screen bg-[#F6F7F9] dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Minimal Brand Strip */}
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131720] px-6 lg:px-10 flex items-center justify-between gap-8 shrink-0">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div className="w-7 h-7 rounded-md bg-[#006FFF] flex items-center justify-center text-white font-display font-bold text-sm tracking-tight">
            S
          </div>
          <span className="font-display font-bold text-[15px] tracking-tight text-slate-900 dark:text-white">
            StrataFi
          </span>
        </div>

        <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
          <span>Ersteinrichtung</span>
          <span aria-hidden="true">·</span>
          <span>Schritt {step} von 5</span>
          <span aria-hidden="true">·</span>
          <span>{primaryUrl}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onToggleDarkMode(!darkMode)}
            aria-label={darkMode ? 'Helles Design aktivieren' : 'Dunkles Design aktivieren'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap transition-colors"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{darkMode ? 'Hell' : 'Dunkel'}</span>
          </button>
          {isRerun && onCancelRerun && (
            <button
              type="button"
              onClick={onCancelRerun}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap transition-colors"
            >
              Zurück zum Dashboard
            </button>
          )}
        </div>
      </header>

      {/* Main Centered Enterprise Setup Frame */}
      <main className="flex-1 flex items-center justify-center p-5 lg:p-10">
        <div className="w-full max-w-[1120px] bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-[288px_1fr] min-h-[620px]">
          {/* Left Vertical Step Rail */}
          <aside className="bg-slate-50/70 dark:bg-[#10141C] border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 p-6 flex flex-col justify-between gap-6">
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white tracking-tight text-balance">
                  StrataFi einrichten
                </h1>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Konfigurieren Sie Ihren lokalen MikroTik Hardware-Controller für Ihr LAN.
                </p>
              </div>

              <ol className="space-y-1.5" aria-label="Installationsschritte">
                {STEPS.map((item) => {
                  const isCurrent = step === item.id;
                  const isDone = step > item.id;
                  const canJump = !isProvisioning && item.id < step;

                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        disabled={!canJump}
                        onClick={() => canJump && setStep(item.id)}
                        className={`w-full text-left flex items-start gap-3 px-3 py-2.5 rounded-lg transition-colors ${
                          isCurrent
                            ? 'bg-[#006FFF]/10 dark:bg-[#006FFF]/20 text-[#006FFF] dark:text-[#4DA1FF]'
                            : isDone
                              ? 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60 cursor-pointer'
                              : 'text-slate-400 dark:text-slate-500 cursor-default'
                        }`}
                      >
                        <span
                          className={`w-5 h-5 rounded-md flex items-center justify-center text-[11px] font-mono font-semibold shrink-0 mt-0.5 tabular-nums ${
                            isDone
                              ? 'bg-emerald-600 text-white'
                              : isCurrent
                                ? 'bg-[#006FFF] text-white'
                                : 'border border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {isDone ? <Check className="w-3 h-3" /> : item.id}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold leading-tight">
                            {item.title}
                          </span>
                          <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            {item.desc}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>

            <div className="pt-5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums space-y-1">
              <div>Host: {runtimeInfo?.hostname ?? 'localhost'}</div>
              <div>Speicher: data/stratafi-cluster.json</div>
              <div>API: RouterOS v7 REST · MNDP 5678</div>
            </div>
          </aside>

          {/* Right Setup Form Canvas */}
          <section className="p-6 lg:p-9 flex flex-col justify-between">
            <div className="space-y-6">
              {/* Step 1: Controller & Region */}
              {step === 1 && (
                <div className="space-y-6">
                  <div>
                    <div className="text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF]">
                      Schritt 1 von 5
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                      Controller-Name & Region festlegen
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-xl leading-relaxed">
                      Dieser Name identifiziert Ihre lokale StrataFi-Instanz im Netzwerk, im Windows System-Tray und in generierten RouterOS-Konfigurationen.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="setup-controller-name"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Controller-Name
                      </label>
                      <input
                        id="setup-controller-name"
                        type="text"
                        value={controllerName}
                        onChange={(e) => setControllerName(e.target.value)}
                        placeholder="z. B. StrataFi Core HQ"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="setup-country"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Land / Regulierungsdomäne
                      </label>
                      <select
                        id="setup-country"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      >
                        <option value="Deutschland">Deutschland (DE)</option>
                        <option value="Österreich">Österreich (AT)</option>
                        <option value="Schweiz">Schweiz (CH)</option>
                        <option value="Europäische Union">Europäische Union (EU)</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="setup-timezone"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Zeitzone (für Wartungsfenster & Logs)
                      </label>
                      <select
                        id="setup-timezone"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      >
                        <option value="Europe/Berlin">Europe/Berlin (MEZ/MESZ)</option>
                        <option value="Europe/Vienna">Europe/Vienna (MEZ/MESZ)</option>
                        <option value="Europe/Zurich">Europe/Zurich (MEZ/MESZ)</option>
                        <option value="UTC">UTC</option>
                      </select>
                    </div>
                  </div>

                  {/* Restore from Backup Option */}
                  <div className="pt-5 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Umzug von einem anderen Windows-Host?
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Importieren Sie eine vorhandene StrataFi-Backup-Datei (.json) und überspringen Sie die Ersteinrichtung.
                      </p>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={handleBackupFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#006FFF]" />
                      <span>Aus Backup wiederherstellen</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Step 2: Local Administrator Account */}
              {step === 2 && (
                <div className="space-y-6">
                  <div>
                    <div className="text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF]">
                      Schritt 2 von 5
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                      Lokales Administrator-Konto anlegen
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-xl leading-relaxed">
                      Kein Cloud-Account erforderlich. Ihr Passwort wird ausschließlich lokal auf dem Controller-Server mit scrypt gehasht gespeichert.
                    </p>
                  </div>

                  {adminAlreadyConfigured && (
                    <div className="px-4 py-3 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-start gap-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                      <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Auf diesem Host ist bereits ein lokales Administrator-Passwort hinterlegt. Lassen Sie die Passwortfelder leer, um den bestehenden Schutz beizubehalten.
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="setup-admin-user"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Administrator-Benutzername
                      </label>
                      <input
                        id="setup-admin-user"
                        type="text"
                        autoComplete="username"
                        value={adminUsername}
                        onChange={(e) => setAdminUsername(e.target.value)}
                        placeholder="admin"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="setup-admin-email"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Benachrichtigungs-E-Mail (optional)
                      </label>
                      <input
                        id="setup-admin-email"
                        type="email"
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        placeholder="noc@firma.de"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="setup-admin-pw"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Lokales Passwort {adminAlreadyConfigured ? '(optional)' : '(empfohlen, mind. 8 Zeichen)'}
                      </label>
                      <div className="relative">
                        <input
                          id="setup-admin-pw"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={adminPassword}
                          onChange={(e) => setAdminPassword(e.target.value)}
                          placeholder="Mindestens 8 Zeichen"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] pl-3.5 pr-10 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="setup-admin-pw-confirm"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Passwort bestätigen
                      </label>
                      <input
                        id="setup-admin-pw-confirm"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={adminPasswordConfirm}
                        onChange={(e) => setAdminPasswordConfirm(e.target.value)}
                        placeholder="Passwort wiederholen"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>
                  </div>

                  {/* Password Strength Meter */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-500 dark:text-slate-400">Passwort-Stärke</span>
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {pwStrength.label}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5 h-1.5">
                      {[1, 2, 3, 4].map((level) => (
                        <div
                          key={level}
                          className={`rounded-full transition-colors ${
                            pwStrength.score >= level
                              ? pwStrength.barClass
                              : 'bg-slate-200 dark:bg-slate-800'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Step 3: Primary Site & RouterOS / SNMPv3 Defaults */}
              {step === 3 && (
                <div className="space-y-5">
                  <div>
                    <div className="text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF]">
                      Schritt 3 von 5
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                      Erster Standort & MikroTik REST API Zugangsdaten
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-xl leading-relaxed">
                      Hinterlegen Sie Ihr Management-Subnetz und die Standard-Zugangsdaten für die RouterOS v7 REST API (`www-ssl` / `www`) Ihrer MikroTik Switche.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label
                        htmlFor="setup-site-name"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Standort-Name
                      </label>
                      <input
                        id="setup-site-name"
                        type="text"
                        value={siteName}
                        onChange={(e) => setSiteName(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="setup-site-city"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Stadt / Gebäude
                      </label>
                      <input
                        id="setup-site-city"
                        type="text"
                        value={siteCity}
                        onChange={(e) => setSiteCity(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="setup-site-subnet"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Management-Subnetz (VLAN 10)
                      </label>
                      <input
                        id="setup-site-subnet"
                        type="text"
                        value={siteSubnet}
                        onChange={(e) => setSiteSubnet(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3.5 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Spanning-Tree Protokoll
                      </label>
                      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
                        {(['rstp', 'mstp'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setRstpMode(mode)}
                            className={`py-1.5 rounded-md text-xs font-mono font-medium uppercase transition-colors ${
                              rstpMode === mode
                                ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* RouterOS v7 REST API Credentials */}
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        RouterOS REST API Protokoll & Port
                      </label>
                      <div className="flex items-center gap-2">
                        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#1B212D] flex-1">
                          {(['https', 'http'] as const).map((proto) => (
                            <button
                              key={proto}
                              type="button"
                              onClick={() => {
                                setApiProtocol(proto);
                                setApiPort(proto === 'https' ? 443 : 80);
                              }}
                              className={`py-1.5 rounded-md text-xs font-mono uppercase transition-colors ${
                                apiProtocol === proto
                                  ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                                  : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {proto}
                            </button>
                          ))}
                        </div>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          aria-label="REST API Port"
                          value={apiPort}
                          onChange={(e) => setApiPort(Number(e.target.value) || 443)}
                          className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-2.5 py-2 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="setup-api-user"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        RouterOS API Benutzer
                      </label>
                      <input
                        id="setup-api-user"
                        type="text"
                        value={apiUsername}
                        onChange={(e) => setApiUsername(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="setup-api-pass"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        RouterOS API Passwort (optional, serverseitig)
                      </label>
                      <div className="relative">
                        <input
                          id="setup-api-pass"
                          type={showApiPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={apiPassword}
                          onChange={(e) => setApiPassword(e.target.value)}
                          placeholder="Standard-Passwort für Switche"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] pl-3 pr-9 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowApiPassword((v) => !v)}
                          aria-label={showApiPassword ? 'Verbergen' : 'Anzeigen'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                          {showApiPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="setup-snmp-user"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        SNMPv3 Security-Name
                      </label>
                      <input
                        id="setup-snmp-user"
                        type="text"
                        value={snmpSecurityName}
                        onChange={(e) => setSnmpSecurityName(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                      />
                    </div>

                    <label className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 cursor-pointer">
                      <span className="text-xs text-slate-700 dark:text-slate-200">
                        Pre-Reboot Backup vor Konfig-Push
                      </span>
                      <input
                        type="checkbox"
                        checked={autoBackup}
                        onChange={(e) => setAutoBackup(e.target.checked)}
                        className="w-4 h-4 accent-[#006FFF]"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 cursor-pointer">
                      <span className="text-xs text-slate-700 dark:text-slate-200">
                        TLS-Zertifikate strikt prüfen
                      </span>
                      <input
                        type="checkbox"
                        checked={verifyTls}
                        onChange={(e) => setVerifyTls(e.target.checked)}
                        className="w-4 h-4 accent-[#006FFF]"
                      />
                    </label>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={snmpEnabled}
                      onChange={(e) => setSnmpEnabled(e.target.checked)}
                      className="w-4 h-4 accent-[#006FFF]"
                    />
                    <span>Automatisches Live-Hardware-Polling nach Einrichtung aktivieren</span>
                  </label>
                </div>
              )}

              {/* Step 4: Live MNDP Discovery */}
              {step === 4 && (
                <div className="space-y-5">
                  <div>
                    <div className="text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF]">
                      Schritt 4 von 5
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                      Live MikroTik-Hardware-Erkennung (MNDP UDP 5678)
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-xl leading-relaxed">
                      Der Controller sendet ein echtes MNDP-Discovery-Paket ins lokale Layer-2-Netzwerk. Gefundene Switche können direkt adoptiert oder später jederzeit per IP verbunden werden.
                    </p>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#171C27] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-200 tabular-nums flex items-center gap-2">
                        <Radar className="w-3.5 h-3.5 text-[#006FFF]" />
                        {isScanning
                          ? 'Suche im LAN nach MikroTik-Geräten (UDP 5678 / MNDP)...'
                          : discoveredDevices.length > 0
                            ? `${selectedIps.length} von ${discoveredDevices.length} erkannten Geräten ausgewählt`
                            : 'Keine MNDP-Antworten im lokalen Subnetz'}
                      </div>
                      <button
                        type="button"
                        onClick={runMndpScan}
                        disabled={isScanning}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF] hover:underline whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                        <span>Erneut scannen</span>
                      </button>
                    </div>

                    {scanError && (
                      <div className="px-4 py-3 text-xs text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{scanError}</span>
                      </div>
                    )}

                    {isScanning ? (
                      <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin text-[#006FFF]" />
                        <span>Sende MNDP Broadcast auf UDP 5678...</span>
                      </div>
                    ) : discoveredDevices.length === 0 ? (
                      <div className="p-6 text-center space-y-2">
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Aktuell keine MikroTik-Switche im direkten Layer-2-Broadcast gefunden
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                          Das ist normal, wenn Ihre Switche in einem gerouteten Management-VLAN stehen oder der Controller in einer isolierten Umgebung läuft. Sie können die Einrichtung abschließen und Switche danach direkt über ihre Management-IP adoptieren.
                        </p>
                      </div>
                    ) : (
                      <div className="max-h-[250px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                        {discoveredDevices.map((dev) => {
                          const checked = selectedIps.includes(dev.ip);
                          return (
                            <label
                              key={`${dev.ip}-${dev.mac}`}
                              className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                            >
                              <span className="flex items-center gap-3 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleIpSelection(dev.ip)}
                                  className="w-4 h-4 accent-[#006FFF] shrink-0"
                                />
                                <Server className="w-3.5 h-3.5 text-[#006FFF] shrink-0" />
                                <span className="min-w-0">
                                  <span className="font-mono font-semibold text-slate-900 dark:text-white block truncate">
                                    {dev.identity}
                                  </span>
                                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                                    {dev.board} · RouterOS {dev.version} · {dev.mac}
                                  </span>
                                </span>
                              </span>
                              <span className="font-mono text-xs text-slate-700 dark:text-slate-200 tabular-nums shrink-0">
                                {dev.ip}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Step 5: Summary & Provision */}
              {step === 5 && (
                <div className="space-y-6">
                  <div>
                    <div className="text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF]">
                      Schritt 5 von 5
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                      Konfiguration prüfen & Controller starten
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-xl leading-relaxed">
                      Überprüfen Sie Ihre Angaben. Alle Einstellungen werden lokal auf dem Host gespeichert und können jederzeit angepasst werden.
                    </p>
                  </div>

                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171C27] text-xs">
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Controller-Name</dt>
                      <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                        {controllerName}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Region & Zeitzone</dt>
                      <dd className="font-mono text-slate-800 dark:text-slate-200 mt-0.5">
                        {country} · {timezone}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Lokaler Administrator</dt>
                      <dd className="font-mono text-slate-800 dark:text-slate-200 mt-0.5">
                        {adminUsername} ({adminPassword.length >= 8 || adminAlreadyConfigured ? 'Passwort aktiv' : 'Kein Passwort'})
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Primärer Standort</dt>
                      <dd className="font-mono text-slate-800 dark:text-slate-200 mt-0.5">
                        {siteName} · {siteSubnet} ({rstpMode.toUpperCase()})
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">RouterOS v7 REST API</dt>
                      <dd className="font-mono text-slate-800 dark:text-slate-200 mt-0.5">
                        {apiProtocol.toUpperCase()}:{apiPort} · User: {apiUsername}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Direkt zu verbindende Hardware</dt>
                      <dd className="font-semibold text-slate-900 dark:text-white mt-0.5">
                        {selectedIps.length > 0
                          ? `${selectedIps.length} erkannte MikroTik Switche`
                          : 'Bereit für manuelle IP-Adoption'}
                      </dd>
                    </div>
                  </dl>

                  {isProvisioning && (
                    <div className="rounded-lg border border-[#006FFF]/40 bg-[#006FFF]/5 dark:bg-[#006FFF]/15 px-4 py-3 flex items-center gap-3 text-xs text-slate-800 dark:text-slate-200">
                      <Loader2 className="w-4 h-4 animate-spin text-[#006FFF] shrink-0" />
                      <span>{provisionStatus || 'Controller wird initialisiert...'}</span>
                    </div>
                  )}
                </div>
              )}

              {errorMsg && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>

            {/* Footer Navigation */}
            <div className="pt-6 mt-6 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                {step > 1 && (
                  <button
                    type="button"
                    disabled={isProvisioning}
                    onClick={handleBack}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Zurück</span>
                  </button>
                )}
              </div>

              <div>
                {step < 5 ? (
                  <button
                    type="button"
                    onClick={handleNext}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                  >
                    <span>Weiter</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isProvisioning}
                    onClick={handleFinishProvisioning}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-50 text-white text-xs font-medium transition-colors"
                  >
                    {isProvisioning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isProvisioning
                        ? 'Wird eingerichtet...'
                        : 'Einrichtung abschließen'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};
