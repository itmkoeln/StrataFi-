import React, { useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
  Radar,
  Server,
  Shield,
  X,
} from 'lucide-react';
import {
  DiscoveredMikroTikDevice,
  MikroTikSwitch,
  RestApiConfig,
  SwitchRole,
  SwitchSnmpMetrics,
} from '../types/cluster';
import { apiFetch } from '../utils/apiFetch';

interface AdoptModalProps {
  siteId: string;
  siteSwitches: MikroTikSwitch[];
  apiConfig: RestApiConfig;
  hardwareCredsConfigured: boolean;
  onClose: () => void;
  onAdoptedSwitch: (sw: MikroTikSwitch, snmpMetrics: SwitchSnmpMetrics) => void;
}

const ROLES: SwitchRole[] = [
  'Access',
  'Distribution',
  'Edge',
  'Core Backup',
  'Core Master',
];

export const AdoptModal: React.FC<AdoptModalProps> = ({
  siteId,
  siteSwitches,
  apiConfig,
  hardwareCredsConfigured,
  onClose,
  onAdoptedSwitch,
}) => {
  const [ip, setIp] = useState('');
  const [protocol, setProtocol] = useState<'https' | 'http'>(apiConfig.protocol);
  const [port, setPort] = useState<number>(apiConfig.port);
  const [username, setUsername] = useState(apiConfig.username || 'admin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [verifyTls, setVerifyTls] = useState(apiConfig.verifyTls);
  const [role, setRole] = useState<SwitchRole>(
    siteSwitches.length === 0 ? 'Core Master' : 'Access'
  );
  const [uplinkSwitchId, setUplinkSwitchId] = useState<string>(
    siteSwitches[0]?.id ?? ''
  );
  const [locationRack, setLocationRack] = useState('Rack 01');

  const [isScanning, setIsScanning] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredMikroTikDevice[]>([]);
  const [scanNote, setScanNote] = useState<string | null>(null);

  const [isProbing, setIsProbing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleMndpScan = async () => {
    setIsScanning(true);
    setErrorMsg(null);
    setScanNote(null);
    try {
      const res = await apiFetch('/api/hardware/discover', { method: 'POST' });
      const data = (await res.json()) as {
        devices?: DiscoveredMikroTikDevice[];
        error?: string;
        durationMs?: number;
      };
      if (!res.ok) {
        setErrorMsg(data.error ?? 'MNDP-Scan fehlgeschlagen.');
        return;
      }
      const list = Array.isArray(data.devices) ? data.devices : [];
      setDiscovered(list);
      if (list.length === 0) {
        setScanNote(
          'Keine MikroTik-Geräte per MNDP (UDP 5678) im lokalen Layer-2-Subnetz geantwortet. Sie können die Management-IP direkt unten eingeben.'
        );
      } else {
        setScanNote(
          `${list.length} MikroTik-Gerät(e) per MNDP erkannt (${data.durationMs ?? 1800} ms). Klicken Sie zum Übernehmen.`
        );
      }
    } catch {
      setErrorMsg('Controller-Backend für MNDP-Scan nicht erreichbar.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedIp = ip.trim();
    if (!trimmedIp) {
      setErrorMsg('Bitte geben Sie die IPv4-Management-Adresse des MikroTik-Switches ein.');
      return;
    }

    setIsProbing(true);
    setErrorMsg(null);

    try {
      const res = await apiFetch('/api/hardware/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: trimmedIp,
          protocol,
          port,
          username: username.trim() || 'admin',
          password,
          verifyTls,
          siteId,
          role,
          uplinkSwitchId: uplinkSwitchId || undefined,
          locationRack: locationRack.trim() || 'Rack 01',
          saveCredentials: true,
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        sw?: MikroTikSwitch;
        snmpMetrics?: SwitchSnmpMetrics;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.sw || !data.snmpMetrics) {
        setErrorMsg(
          data?.error ??
            `Verbindung zu ${trimmedIp} fehlgeschlagen (HTTP ${res.status}). Prüfen Sie RouterOS v7 REST API (www-ssl/www) und Zugangsdaten.`
        );
        return;
      }

      onAdoptedSwitch(data.sw, data.snmpMetrics);
      onClose();
    } catch {
      setErrorMsg(
        'Der Controller-Server konnte die Hardware-Anfrage nicht ausführen.'
      );
    } finally {
      setIsProbing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="adopt-modal-title"
    >
      <div className="w-full max-w-xl bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h2
              id="adopt-modal-title"
              className="font-display text-base font-bold text-slate-900 dark:text-white"
            >
              MikroTik Hardware-Switch verbinden & adoptieren
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Liest System-Identität, Modell, Ports, VLANs und PoE-Status direkt per RouterOS v7 REST API aus.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Schließen"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          {/* Live MNDP Discovery Strip */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171C27] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs font-medium text-slate-800 dark:text-slate-200 flex items-center gap-2">
                <Radar className="w-4 h-4 text-[#006FFF]" />
                <span>LAN-Geräteerkennung (MNDP UDP 5678)</span>
              </div>
              <button
                type="button"
                onClick={handleMndpScan}
                disabled={isScanning || isProbing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap transition-colors disabled:opacity-50"
              >
                {isScanning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#006FFF]" />
                ) : (
                  <Radar className="w-3.5 h-3.5 text-[#006FFF]" />
                )}
                <span>{isScanning ? 'Scanne LAN...' : 'Nach MikroTik scannen'}</span>
              </button>
            </div>

            {scanNote && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {scanNote}
              </p>
            )}

            {discovered.length > 0 && (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-[#131720] max-h-32 overflow-y-auto">
                {discovered.map((dev) => (
                  <button
                    key={`${dev.ip}-${dev.mac}`}
                    type="button"
                    onClick={() => setIp(dev.ip)}
                    className="w-full px-3 py-2 text-left flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors text-xs"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Server className="w-3.5 h-3.5 text-[#006FFF] shrink-0" />
                      <span className="font-mono font-semibold text-slate-900 dark:text-white truncate">
                        {dev.identity}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {dev.board} · v{dev.version}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-[#006FFF] tabular-nums shrink-0">
                      {dev.ip}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Connection Parameters */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-6">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Management IPv4-Adresse
              </label>
              <input
                type="text"
                required
                placeholder="z. B. 192.168.88.1 oder 10.10.10.2"
                value={ip}
                onChange={(e) => setIp(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Protokoll
              </label>
              <select
                value={protocol}
                onChange={(e) => {
                  const next = e.target.value as 'https' | 'http';
                  setProtocol(next);
                  setPort(next === 'https' ? 443 : 80);
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="https">HTTPS</option>
                <option value="http">HTTP</option>
              </select>
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                API Port
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value) || 443)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                RouterOS Benutzername (REST API)
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                RouterOS Passwort{' '}
                {hardwareCredsConfigured ? '(leer = Standard-Zugang)' : ''}
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    hardwareCredsConfigured
                      ? 'Standard-Passwort hinterlegt'
                      : 'Switch-Passwort eingeben'
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] pl-3 pr-9 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {showPassword ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Cluster-Rolle
              </label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as SwitchRole)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Uplink-Switch (Topologie)
              </label>
              <select
                value={uplinkSwitchId}
                onChange={(e) => setUplinkSwitchId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="">Kein Uplink (Standalone / Core)</option>
                {siteSwitches.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.ip})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Standort / Rack-Bezeichnung
              </label>
              <input
                type="text"
                value={locationRack}
                onChange={(e) => setLocationRack(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-4">
              <input
                type="checkbox"
                checked={verifyTls}
                onChange={(e) => setVerifyTls(e.target.checked)}
                className="rounded border-slate-300 text-[#006FFF]"
              />
              <span>TLS-Zertifikat strikt prüfen</span>
            </label>
          </div>

          <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <Shield className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Zugangsdaten werden ausschließlich lokal auf dem Controller-Server gespeichert und nicht im Browser abgelegt.
            </span>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isProbing}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={isProbing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-50 text-white text-xs font-medium transition-colors"
            >
              {isProbing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {isProbing
                  ? 'Verbinde mit RouterOS...'
                  : 'Verbinden & Adoptieren'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
