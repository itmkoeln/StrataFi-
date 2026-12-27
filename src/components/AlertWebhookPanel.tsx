import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Loader2,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AlertEventType,
  WebhookDeliveryRecord,
  WebhookProvider,
  WebhookTargetPublic,
} from '../types/cluster';
import { apiFetch } from '../utils/apiFetch';

const PROVIDER_META: Record<
  WebhookProvider,
  { label: string; placeholder: string; tokenHint?: string }
> = {
  ntfy: {
    label: 'ntfy (Self-Hosted / ntfy.sh)',
    placeholder: 'https://ntfy.example.lan/stratafi-alerts',
    tokenHint: 'Optionales Bearer-Token (tk_...)',
  },
  gotify: {
    label: 'Gotify (Self-Hosted)',
    placeholder: 'https://gotify.example.lan/message',
    tokenHint: 'Gotify App-Token (X-Gotify-Key)',
  },
  discord: {
    label: 'Discord Webhook',
    placeholder: 'https://discord.com/api/webhooks/123456789/token',
  },
  teams: {
    label: 'Microsoft Teams (Workflows / Connector)',
    placeholder: 'https://contoso.webhook.office.com/webhookb2/...',
  },
  slack: {
    label: 'Slack Incoming Webhook',
    placeholder: 'https://hooks.slack.com/services/T00000000/B00000000/XXXX',
  },
  generic: {
    label: 'Generic JSON Webhook',
    placeholder: 'https://alerts.example.lan/hooks/stratafi',
    tokenHint: 'Optionales Bearer-Token',
  },
};

const ALERT_EVENT_LABELS: { id: AlertEventType; label: string }[] = [
  { id: 'switchOffline', label: 'Switch-Ausfall' },
  { id: 'switchRecovered', label: 'Switch wieder online' },
  { id: 'broadcastStorm', label: 'Broadcast-Storm' },
  { id: 'highTemp', label: 'Hohe Temperatur' },
  { id: 'maintenanceFailed', label: 'Wartung fehlgeschlagen' },
];

export const AlertWebhookPanel: React.FC = () => {
  const [targets, setTargets] = useState<WebhookTargetPublic[]>([]);
  const [history, setHistory] = useState<WebhookDeliveryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<WebhookProvider>('ntfy');
  const [url, setUrl] = useState('');
  const [secretToken, setSecretToken] = useState('');
  const [tempThresholdC, setTempThresholdC] = useState(65);
  const [events, setEvents] = useState<AlertEventType[]>([
    'switchOffline',
    'switchRecovered',
    'broadcastStorm',
    'highTemp',
    'maintenanceFailed',
  ]);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const loadWebhooks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/alerts/webhooks');
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        targets?: WebhookTargetPublic[];
        deliveryHistory?: WebhookDeliveryRecord[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? `Fehler beim Laden (HTTP ${res.status})`);
        return;
      }
      setTargets(data.targets ?? []);
      setHistory(data.deliveryHistory ?? []);
    } catch {
      setError('Controller-Backend für Webhook-Alarmierung nicht erreichbar.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWebhooks();
  }, [loadWebhooks]);

  const toggleEvent = (evt: AlertEventType) => {
    setEvents((prev) =>
      prev.includes(evt) ? prev.filter((e) => e !== evt) : [...prev, evt]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/alerts/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          provider,
          url: url.trim(),
          secretToken: secretToken.trim() || undefined,
          enabled: true,
          events,
          tempThresholdC,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        targets?: WebhookTargetPublic[];
        deliveryHistory?: WebhookDeliveryRecord[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? 'Webhook konnte nicht gespeichert werden.');
        return;
      }
      setTargets(data.targets ?? []);
      setHistory(data.deliveryHistory ?? []);
      setName('');
      setUrl('');
      setSecretToken('');
      setShowForm(false);
      setFeedback('Webhook-Ziel gespeichert (Zugriffsdaten mit 0600 geschützt).');
    } catch {
      setError('Verbindung zum Controller fehlgeschlagen.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (target: WebhookTargetPublic) => {
    setError(null);
    const res = await apiFetch('/api/alerts/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: target.id,
        name: target.name,
        provider: target.provider,
        url: target.url,
        keepExistingSecret: true,
        enabled: !target.enabled,
        events: target.events,
        tempThresholdC: target.tempThresholdC,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      targets?: WebhookTargetPublic[];
      error?: string;
    } | null;
    if (res.ok && data?.ok) {
      setTargets(data.targets ?? []);
    } else {
      setError(data?.error ?? 'Status konnte nicht geändert werden.');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    const res = await apiFetch(`/api/alerts/webhooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      targets?: WebhookTargetPublic[];
      deliveryHistory?: WebhookDeliveryRecord[];
      error?: string;
    } | null;
    if (res.ok && data?.ok) {
      setTargets(data.targets ?? []);
      setHistory(data.deliveryHistory ?? []);
      setFeedback('Webhook-Ziel entfernt.');
    } else {
      setError(data?.error ?? 'Löschen fehlgeschlagen.');
    }
  };

  const handleSendTest = async (id: string) => {
    setTestingId(id);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/alerts/webhooks/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        delivery?: WebhookDeliveryRecord;
        targets?: WebhookTargetPublic[];
        deliveryHistory?: WebhookDeliveryRecord[];
        error?: string;
      } | null;
      if (data?.targets) setTargets(data.targets);
      if (data?.deliveryHistory) setHistory(data.deliveryHistory);
      if (res.ok && data?.ok && data.delivery) {
        setFeedback(
          `Test-Alarm an „${data.delivery.targetName}“ zugestellt (HTTP ${data.delivery.httpStatus}, ${data.delivery.latencyMs}ms).`
        );
      } else {
        setError(
          data?.delivery?.error ?? data?.error ?? 'Test-Zustellung fehlgeschlagen.'
        );
      }
    } catch {
      setError('Test-Alarm konnte nicht gesendet werden.');
    } finally {
      setTestingId(null);
    }
  };

  const providerMeta = PROVIDER_META[provider];

  return (
    <div className="bg-white dark:bg-[#161B26] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#006FFF]" />
            Echtzeit-Alarmierung (Webhooks)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Direkte Benachrichtigung an ntfy, Gotify, Discord, Microsoft Teams oder Slack bei Switch-Ausfall, Broadcast-Storm, Übertemperatur und Wartungsfehlern.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowForm((s) => !s);
            setError(null);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{showForm ? 'Abbrechen' : 'Webhook hinzufügen'}</span>
        </button>
      </div>

      <div className="p-5 space-y-4">
        {error && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div className="px-3.5 py-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}

        {showForm && (
          <form
            onSubmit={handleSave}
            className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-3.5"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Bezeichnung
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="z.B. NOC ntfy Alarmkanal"
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#161B26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Provider
                </label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as WebhookProvider)}
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#161B26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
                >
                  {(Object.keys(PROVIDER_META) as WebhookProvider[]).map((p) => (
                    <option key={p} value={p}>
                      {PROVIDER_META[p].label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Temperatur-Schwelle (°C)
                </label>
                <input
                  type="number"
                  min={35}
                  max={95}
                  value={tempThresholdC}
                  onChange={(e) => setTempThresholdC(Number(e.target.value) || 65)}
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#161B26] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Ziel-URL
                </label>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={providerMeta.placeholder}
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#161B26] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Zugriffs-Token (optional, serverseitig maskiert)
                </label>
                <input
                  type="password"
                  value={secretToken}
                  onChange={(e) => setSecretToken(e.target.value)}
                  placeholder={providerMeta.tokenHint ?? 'Optionales Header-Token'}
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#161B26] border border-slate-200 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Alarm-Auslöser
              </div>
              <div className="flex flex-wrap gap-2">
                {ALERT_EVENT_LABELS.map((item) => {
                  const active = events.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleEvent(item.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs border transition-colors ${
                        active
                          ? 'bg-[#006FFF]/10 border-[#006FFF] text-[#006FFF] font-medium'
                          : 'bg-white dark:bg-[#161B26] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                Loopback- &amp; Cloud-Metadata-Ziele werden serverseitig blockiert; 5-Minuten Cooldown pro Switch.
              </span>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-medium"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Webhook speichern</span>
              </button>
            </div>
          </form>
        )}

        {/* Active Targets List */}
        {loading ? (
          <div className="py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Lade Webhook-Ziele...
          </div>
        ) : targets.length === 0 ? (
          <div className="py-5 px-4 rounded-lg border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500 dark:text-slate-400">
            Noch keine Webhook-Ziele konfiguriert. Füge ntfy, Gotify, Discord, Microsoft Teams oder Slack hinzu, um Echtzeit-Alarme vom Controller-Daemon zu empfangen.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 border border-slate-200 dark:border-slate-800 rounded-lg">
            {targets.map((t) => (
              <div
                key={t.id}
                className="p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                      {t.name}
                    </span>
                    <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase">
                      {t.provider}
                    </span>
                    {t.hasSecretToken && (
                      <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                        • Token hinterlegt
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500">
                      • ab {t.tempThresholdC}°C
                    </span>
                    {t.lastStatus === 'ok' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="w-3 h-3" /> OK
                      </span>
                    )}
                    {t.lastStatus === 'error' && (
                      <span
                        title={t.lastError}
                        className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400"
                      >
                        <XCircle className="w-3 h-3" /> Fehler
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {t.url}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleToggleEnabled(t)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                      t.enabled
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    {t.enabled ? 'Aktiv' : 'Pausiert'}
                  </button>

                  <button
                    type="button"
                    disabled={testingId === t.id}
                    onClick={() => void handleSendTest(t.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs text-slate-700 dark:text-slate-200 disabled:opacity-50"
                  >
                    {testingId === t.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5 text-[#006FFF]" />
                    )}
                    <span>Test</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDelete(t.id)}
                    aria-label="Webhook löschen"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Recent Delivery History */}
        {history.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Letzte Zustellungen ({history.length})
            </div>
            <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
              {history.slice(0, 10).map((rec) => (
                <div
                  key={rec.id}
                  className="px-3 py-2 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    {rec.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                    )}
                    <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {rec.targetName}
                    </span>
                    <span className="text-slate-500 truncate">{rec.title}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono text-slate-500">
                    <span>{rec.httpStatus ? `HTTP ${rec.httpStatus}` : 'Fehler'}</span>
                    <span>{rec.latencyMs}ms</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
