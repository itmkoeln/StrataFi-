/**
 * StrataFi Controller — Real-Time Webhook Alerting Engine
 *
 * Hardwired outbound HTTP POST alerting for:
 *   - ntfy (self-hosted or ntfy.sh)
 *   - Gotify (self-hosted)
 *   - Discord Webhooks
 *   - Microsoft Teams (Workflows / Incoming Webhook)
 *   - Slack Incoming Webhooks
 *   - Generic JSON Webhook
 *
 * Security hardening:
 *   - Strict URL & hostname validation (blocks loopback, link-local/cloud metadata, non-HTTP(S) schemes)
 *   - Official host allowlist + HTTPS enforcement for cloud providers (Discord, Teams, Slack)
 *   - Redirects disabled (`redirect: 'error'`) and strict 8s AbortController timeout
 *   - Secret tokens stored with 0o600 permissions and never echoed back to API clients
 *   - Per-(target, device, eventType) cooldown prevents alert storms
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type WebhookProvider = 'ntfy' | 'gotify' | 'discord' | 'teams' | 'slack' | 'generic';

export type AlertEventType =
  | 'switchOffline'
  | 'switchRecovered'
  | 'broadcastStorm'
  | 'highTemp'
  | 'maintenanceFailed';

export interface WebhookTargetConfig {
  id: string;
  name: string;
  provider: WebhookProvider;
  url: string;
  secretToken?: string;
  enabled: boolean;
  events: AlertEventType[];
  tempThresholdC: number;
  createdAt: string;
  updatedAt: string;
  lastStatus?: 'ok' | 'error';
  lastSentAt?: string;
  lastError?: string;
}

export interface PublicWebhookTarget {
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

export interface AlertDispatchPayload {
  type: AlertEventType | 'test';
  severity: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  deviceName: string;
  details?: Record<string, string | number | boolean>;
  temperatureC?: number;
}

const VALID_PROVIDERS: ReadonlySet<string> = new Set([
  'ntfy',
  'gotify',
  'discord',
  'teams',
  'slack',
  'generic',
]);

const VALID_EVENTS: ReadonlySet<AlertEventType> = new Set([
  'switchOffline',
  'switchRecovered',
  'broadcastStorm',
  'highTemp',
  'maintenanceFailed',
]);

const DEFAULT_EVENTS: AlertEventType[] = [
  'switchOffline',
  'switchRecovered',
  'broadcastStorm',
  'highTemp',
  'maintenanceFailed',
];

const COOLDOWN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_TARGETS = 24;
const MAX_DELIVERY_HISTORY = 40;

function isBlockedHost(hostname: string): string | null {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return 'Hostname fehlt.';
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '0.0.0.0' ||
    h === '::' ||
    h === '::1' ||
    h === '0:0:0:0:0:0:0:1'
  ) {
    return 'Loopback- oder lokale Host-Adressen sind als Webhook-Ziel nicht zulässig.';
  }
  if (/^127\./.test(h)) {
    return 'Loopback-Adressen (127.0.0.0/8) sind nicht zulässig.';
  }
  if (/^169\.254\./.test(h) || h.startsWith('fe80:') || h === 'metadata.google.internal') {
    return 'Link-Local- oder Cloud-Metadata-Adressen (169.254.0.0/16, fe80::) sind blockiert.';
  }
  if (/^0\./.test(h)) {
    return 'Ungültige IPv4-Adresse.';
  }
  return null;
}

export function validateWebhookUrl(
  rawUrl: string,
  provider: WebhookProvider
): { ok: true; normalizedUrl: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Webhook-URL fehlt oder ist zu lang (max. 2048 Zeichen).' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Ungültiges URL-Format.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Nur HTTP- oder HTTPS-URLs sind als Webhook-Ziel zulässig.' };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Bitte Zugangsdaten über das Token-Feld statt eingebettet in der URL angeben.',
    };
  }

  const hostBlock = isBlockedHost(parsed.hostname);
  if (hostBlock) {
    return { ok: false, error: hostBlock };
  }

  const host = parsed.hostname.toLowerCase();

  if (provider === 'discord') {
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Discord-Webhooks erfordern HTTPS.' };
    }
    const allowed =
      host === 'discord.com' ||
      host === 'discordapp.com' ||
      host.endsWith('.discord.com');
    if (!allowed || !parsed.pathname.includes('/api/webhooks/')) {
      return {
        ok: false,
        error: 'Ungültige Discord-Webhook-URL (erwartet https://discord.com/api/webhooks/...).',
      };
    }
  } else if (provider === 'slack') {
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Slack-Webhooks erfordern HTTPS.' };
    }
    if (host !== 'hooks.slack.com' && host !== 'hooks.slack-gov.com') {
      return {
        ok: false,
        error: 'Ungültige Slack-Webhook-URL (erwartet https://hooks.slack.com/services/...).',
      };
    }
  } else if (provider === 'teams') {
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Microsoft-Teams-Webhooks erfordern HTTPS.' };
    }
    const allowed =
      host.endsWith('.webhook.office.com') ||
      host.endsWith('.logic.azure.com') ||
      host.endsWith('.powerplatform.com') ||
      host.endsWith('.api.powerplatform.com');
    if (!allowed) {
      return {
        ok: false,
        error:
          'Ungültige Teams-Webhook-URL (erwartet *.webhook.office.com, *.logic.azure.com oder *.powerplatform.com).',
      };
    }
  }

  return { ok: true, normalizedUrl: parsed.toString() };
}

function buildProviderRequest(
  target: WebhookTargetConfig,
  payload: AlertDispatchPayload
): { url: string; headers: Record<string, string>; body: string } {
  const severityColorHex =
    payload.severity === 'error' ? 'D92D20' : payload.severity === 'warning' ? 'F79009' : '12B76A';
  const severityColorDec =
    payload.severity === 'error' ? 0xd92d20 : payload.severity === 'warning' ? 0xf79009 : 0x12b76a;
  const detailsText = payload.details
    ? Object.entries(payload.details)
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join(' | ')
    : '';
  const fullMessage = detailsText ? `${payload.message}\n${detailsText}` : payload.message;
  const isoNow = new Date().toISOString();

  if (target.provider === 'ntfy') {
    const priority =
      payload.severity === 'error' ? '5' : payload.severity === 'warning' ? '4' : '3';
    const tags =
      payload.severity === 'error'
        ? 'rotating_light,stratafi'
        : payload.severity === 'warning'
          ? 'warning,stratafi'
          : 'white_check_mark,stratafi';
    const headers: Record<string, string> = {
      'Content-Type': 'text/plain; charset=utf-8',
      Title: `[StrataFi] ${payload.title}`.slice(0, 180),
      Priority: priority,
      Tags: tags,
    };
    if (target.secretToken) {
      headers.Authorization = target.secretToken.startsWith('Bearer ')
        ? target.secretToken
        : `Bearer ${target.secretToken}`;
    }
    return {
      url: target.url,
      headers,
      body: `${payload.deviceName}: ${fullMessage}`,
    };
  }

  if (target.provider === 'gotify') {
    const priority =
      payload.severity === 'error' ? 8 : payload.severity === 'warning' ? 6 : 3;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (target.secretToken) {
      headers['X-Gotify-Key'] = target.secretToken;
    }
    return {
      url: target.url,
      headers,
      body: JSON.stringify({
        title: `[StrataFi] ${payload.title}`,
        message: `${payload.deviceName} — ${fullMessage}`,
        priority,
        extras: {
          'stratafi:event': payload.type,
          'stratafi:device': payload.deviceName,
          'stratafi:timestamp': isoNow,
        },
      }),
    };
  }

  if (target.provider === 'discord') {
    const fields = Object.entries(payload.details || {}).map(([name, value]) => ({
      name,
      value: String(value),
      inline: true,
    }));
    return {
      url: target.url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'StrataFi Controller',
        embeds: [
          {
            title: payload.title,
            description: payload.message,
            color: severityColorDec,
            fields: [
              { name: 'Gerät', value: payload.deviceName, inline: true },
              { name: 'Ereignis', value: payload.type, inline: true },
              ...fields,
            ],
            timestamp: isoNow,
            footer: { text: 'StrataFi MikroTik Switch Cluster Controller' },
          },
        ],
      }),
    };
  }

  if (target.provider === 'slack') {
    const facts = Object.entries(payload.details || {})
      .map(([k, v]) => `*${k}:* ${String(v)}`)
      .join('  •  ');
    return {
      url: target.url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `[StrataFi] ${payload.title} (${payload.deviceName})`,
        attachments: [
          {
            color: `#${severityColorHex}`,
            blocks: [
              {
                type: 'section',
                text: {
                  type: 'mrkdwn',
                  text: `*${payload.title}*\n*Gerät:* ${payload.deviceName}\n${payload.message}${facts ? `\n${facts}` : ''}`,
                },
              },
            ],
          },
        ],
      }),
    };
  }

  if (target.provider === 'teams') {
    const facts = [
      { name: 'Gerät', value: payload.deviceName },
      { name: 'Ereignis', value: payload.type },
      ...Object.entries(payload.details || {}).map(([name, value]) => ({
        name,
        value: String(value),
      })),
    ];
    return {
      url: target.url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        '@type': 'MessageCard',
        '@context': 'http://schema.org/extensions',
        themeColor: severityColorHex,
        summary: `[StrataFi] ${payload.title}`,
        sections: [
          {
            activityTitle: `[StrataFi] ${payload.title}`,
            activitySubtitle: `${payload.deviceName} • ${isoNow}`,
            text: payload.message,
            facts,
            markdown: true,
          },
        ],
      }),
    };
  }

  // Generic JSON webhook
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-StrataFi-Event': payload.type,
  };
  if (target.secretToken) {
    headers.Authorization = target.secretToken.startsWith('Bearer ')
      ? target.secretToken
      : `Bearer ${target.secretToken}`;
  }
  return {
    url: target.url,
    headers,
    body: JSON.stringify({
      source: 'StrataFi Controller',
      event: payload.type,
      severity: payload.severity,
      deviceName: payload.deviceName,
      title: payload.title,
      message: payload.message,
      details: payload.details || {},
      timestamp: isoNow,
    }),
  };
}

export class StrataFiWebhookManager {
  private readonly filePath: string;
  private targets: WebhookTargetConfig[] = [];
  private deliveryHistory: WebhookDeliveryRecord[] = [];
  private readonly cooldowns = new Map<string, number>();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(dataDir, 'stratafi-webhooks.json');
    this.load();
  }

  private load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.targets)) {
        this.targets = parsed.targets.filter(
          (t: unknown): t is WebhookTargetConfig =>
            typeof t === 'object' &&
            t !== null &&
            typeof (t as WebhookTargetConfig).id === 'string' &&
            typeof (t as WebhookTargetConfig).url === 'string' &&
            VALID_PROVIDERS.has((t as WebhookTargetConfig).provider)
        );
      }
      if (Array.isArray(parsed?.deliveryHistory)) {
        this.deliveryHistory = parsed.deliveryHistory.slice(0, MAX_DELIVERY_HISTORY);
      }
    } catch (err) {
      console.error('[StrataFi Webhooks] Konfigurationsdatei konnte nicht geladen werden:', err);
    }
  }

  private persist() {
    const tmp = `${this.filePath}.tmp`;
    const payload = JSON.stringify(
      {
        version: 1,
        updatedAt: new Date().toISOString(),
        targets: this.targets,
        deliveryHistory: this.deliveryHistory.slice(0, MAX_DELIVERY_HISTORY),
      },
      null,
      2
    );
    fs.writeFileSync(tmp, payload, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
  }

  private toPublic(t: WebhookTargetConfig): PublicWebhookTarget {
    return {
      id: t.id,
      name: t.name,
      provider: t.provider,
      url: t.url,
      hasSecretToken: Boolean(t.secretToken && t.secretToken.length > 0),
      enabled: t.enabled,
      events: t.events,
      tempThresholdC: t.tempThresholdC,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      lastStatus: t.lastStatus,
      lastSentAt: t.lastSentAt,
      lastError: t.lastError,
    };
  }

  public listPublicState(): {
    targets: PublicWebhookTarget[];
    deliveryHistory: WebhookDeliveryRecord[];
  } {
    return {
      targets: this.targets.map((t) => this.toPublic(t)),
      deliveryHistory: [...this.deliveryHistory],
    };
  }

  public upsertTarget(input: {
    id?: string;
    name: string;
    provider: WebhookProvider;
    url: string;
    secretToken?: string;
    keepExistingSecret?: boolean;
    enabled?: boolean;
    events?: AlertEventType[];
    tempThresholdC?: number;
  }): { ok: true; target: PublicWebhookTarget } | { ok: false; error: string } {
    const name = String(input.name || '').trim().slice(0, 80);
    if (!name) {
      return { ok: false, error: 'Bitte einen Namen für das Webhook-Ziel angeben.' };
    }
    if (!VALID_PROVIDERS.has(input.provider)) {
      return { ok: false, error: 'Unbekannter Webhook-Provider.' };
    }

    const urlCheck = validateWebhookUrl(input.url, input.provider);
    if (!urlCheck.ok) {
      return urlCheck;
    }

    const rawEvents = Array.isArray(input.events) ? input.events : DEFAULT_EVENTS;
    const events = Array.from(
      new Set(rawEvents.filter((e): e is AlertEventType => VALID_EVENTS.has(e)))
    );
    if (events.length === 0) {
      return { ok: false, error: 'Mindestens ein Alarm-Ereignis muss aktiviert sein.' };
    }

    const tempThresholdC = Math.min(
      95,
      Math.max(35, Number.isFinite(Number(input.tempThresholdC)) ? Number(input.tempThresholdC) : 65)
    );
    const now = new Date().toISOString();

    const existingIndex = input.id ? this.targets.findIndex((t) => t.id === input.id) : -1;
    if (existingIndex >= 0) {
      const prev = this.targets[existingIndex];
      const nextSecret =
        input.secretToken !== undefined && input.secretToken.trim().length > 0
          ? input.secretToken.trim()
          : input.keepExistingSecret !== false
            ? prev.secretToken
            : undefined;
      const updated: WebhookTargetConfig = {
        ...prev,
        name,
        provider: input.provider,
        url: urlCheck.normalizedUrl,
        secretToken: nextSecret,
        enabled: input.enabled ?? prev.enabled,
        events,
        tempThresholdC,
        updatedAt: now,
      };
      this.targets[existingIndex] = updated;
      this.persist();
      return { ok: true, target: this.toPublic(updated) };
    }

    if (this.targets.length >= MAX_TARGETS) {
      return { ok: false, error: `Maximal ${MAX_TARGETS} Webhook-Ziele erlaubt.` };
    }

    const created: WebhookTargetConfig = {
      id: `wh-${crypto.randomBytes(6).toString('hex')}`,
      name,
      provider: input.provider,
      url: urlCheck.normalizedUrl,
      secretToken: input.secretToken?.trim() || undefined,
      enabled: input.enabled ?? true,
      events,
      tempThresholdC,
      createdAt: now,
      updatedAt: now,
    };
    this.targets.push(created);
    this.persist();
    return { ok: true, target: this.toPublic(created) };
  }

  public deleteTarget(id: string): boolean {
    const before = this.targets.length;
    this.targets = this.targets.filter((t) => t.id !== id);
    if (this.targets.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }

  private async deliverToTarget(
    target: WebhookTargetConfig,
    payload: AlertDispatchPayload
  ): Promise<WebhookDeliveryRecord> {
    const start = Date.now();
    const sentAt = new Date().toISOString();

    // Re-validate URL immediately before dispatch (defense in depth)
    const urlCheck = validateWebhookUrl(target.url, target.provider);
    if (!urlCheck.ok) {
      const rec: WebhookDeliveryRecord = {
        id: `dlv-${crypto.randomBytes(5).toString('hex')}`,
        targetId: target.id,
        targetName: target.name,
        provider: target.provider,
        eventType: payload.type,
        severity: payload.severity,
        deviceName: payload.deviceName,
        title: payload.title,
        ok: false,
        latencyMs: Date.now() - start,
        error: urlCheck.error,
        sentAt,
      };
      this.recordDelivery(target, rec);
      return rec;
    }

    const req = buildProviderRequest(target, payload);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        redirect: 'error',
        signal: controller.signal,
      });
      const latencyMs = Date.now() - start;
      const ok = response.ok;
      let errorText: string | undefined;
      if (!ok) {
        const snippet = await response.text().catch(() => '');
        errorText = `HTTP ${response.status}${snippet ? `: ${snippet.slice(0, 140)}` : ''}`;
      }
      const rec: WebhookDeliveryRecord = {
        id: `dlv-${crypto.randomBytes(5).toString('hex')}`,
        targetId: target.id,
        targetName: target.name,
        provider: target.provider,
        eventType: payload.type,
        severity: payload.severity,
        deviceName: payload.deviceName,
        title: payload.title,
        ok,
        httpStatus: response.status,
        latencyMs,
        error: errorText,
        sentAt,
      };
      this.recordDelivery(target, rec);
      return rec;
    } catch (err) {
      const latencyMs = Date.now() - start;
      const message =
        err instanceof Error
          ? err.name === 'AbortError'
            ? `Zeitüberschreitung nach ${REQUEST_TIMEOUT_MS}ms`
            : err.message
          : String(err);
      const rec: WebhookDeliveryRecord = {
        id: `dlv-${crypto.randomBytes(5).toString('hex')}`,
        targetId: target.id,
        targetName: target.name,
        provider: target.provider,
        eventType: payload.type,
        severity: payload.severity,
        deviceName: payload.deviceName,
        title: payload.title,
        ok: false,
        latencyMs,
        error: message,
        sentAt,
      };
      this.recordDelivery(target, rec);
      return rec;
    } finally {
      clearTimeout(timer);
    }
  }

  private recordDelivery(target: WebhookTargetConfig, record: WebhookDeliveryRecord) {
    target.lastStatus = record.ok ? 'ok' : 'error';
    target.lastSentAt = record.sentAt;
    target.lastError = record.error;
    this.deliveryHistory = [record, ...this.deliveryHistory].slice(0, MAX_DELIVERY_HISTORY);
    try {
      this.persist();
    } catch (err) {
      console.error('[StrataFi Webhooks] Zustellprotokoll konnte nicht gespeichert werden:', err);
    }
  }

  public async sendTestAlert(
    targetId: string
  ): Promise<{ ok: true; delivery: WebhookDeliveryRecord } | { ok: false; error: string }> {
    const target = this.targets.find((t) => t.id === targetId);
    if (!target) {
      return { ok: false, error: 'Webhook-Ziel nicht gefunden.' };
    }
    const delivery = await this.deliverToTarget(target, {
      type: 'test',
      severity: 'info',
      deviceName: 'StrataFi Controller',
      title: 'Test-Alarm erfolgreich ausgelöst',
      message: `Live-Verbindungstest für "${target.name}" (${target.provider}) vom StrataFi Switch-Cluster-Controller.`,
      details: {
        Provider: target.provider,
        Temperaturschwelle: `${target.tempThresholdC}°C`,
        Status: 'Hardwired Active',
      },
    });
    return { ok: true, delivery };
  }

  public async dispatchAlert(payload: AlertDispatchPayload): Promise<WebhookDeliveryRecord[]> {
    const now = Date.now();
    const matching = this.targets.filter((target) => {
      if (!target.enabled) return false;
      if (payload.type !== 'test' && !target.events.includes(payload.type)) return false;
      if (
        payload.type === 'highTemp' &&
        typeof payload.temperatureC === 'number' &&
        payload.temperatureC < target.tempThresholdC
      ) {
        return false;
      }
      const key = `${target.id}:${payload.deviceName}:${payload.type}`;
      const last = this.cooldowns.get(key) || 0;
      if (now - last < COOLDOWN_MS) {
        return false;
      }
      this.cooldowns.set(key, now);
      return true;
    });

    if (matching.length === 0) return [];
    return Promise.all(matching.map((target) => this.deliverToTarget(target, payload)));
  }
}
