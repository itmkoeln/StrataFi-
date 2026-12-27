import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyPortPatchToHardware,
  discoverMndpDevices,
  fetchSwitchLiveDiff,
  HardwareCredentialsStore,
  mitigateBroadcastStormHardware,
  powerCyclePoeHardware,
  probeAndPollSwitch,
  rebootSwitchHardware,
  resetPortCountersHardware,
  rollbackSwitchHardware,
  SwitchRollbackSnapshotStore,
  syncSwitchClusterConfig,
  upgradeSwitchHardware,
  validateSwitchIp,
} from './server/mikrotikHardware.ts';
import { StrataFiControllerDaemon } from './server/controllerDaemon.ts';
import {
  StrataFiWebhookManager,
  type AlertEventType,
  type WebhookProvider,
} from './server/webhookAlerts.ts';
import {
  readVersionManifest,
  runThreeLevelAudit,
  stampAuditedExportContent,
  type ThreeLevelAuditReport,
} from './server/auditEngine.ts';
import {
  hashPasswordScryptHardened,
  StrataFiPqcVault,
  verifyPasswordScrypt,
  type BackupAeadCipher,
  type PqcEncryptedBackupEnvelope,
} from './server/pqcCrypto.ts';
import type {
  MikroTikSwitch,
  RestApiConfig,
  SnmpV3Config,
  SwitchPort,
  SwitchRole,
  VlanNetwork,
} from './src/types/cluster.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT =
  path.basename(__dirname) === 'dist-server' ? path.resolve(__dirname, '..') : __dirname;

const PORT = (() => {
  const parsed = Number(process.env.STRATAFI_PORT || process.env.PORT || 3000);
  return Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535 ? parsed : 3000;
})();

const HOST = process.env.STRATAFI_HOST || process.env.HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';
const IS_CONTAINERIZED =
  process.env.STRATAFI_DOCKER === '1' || fs.existsSync('/.dockerenv');

// Confined local storage directory for self-hosted controller state (Docker volume /app/data or ./data)
const DATA_DIR = process.env.STRATAFI_DATA_DIR
  ? path.resolve(process.env.STRATAFI_DATA_DIR)
  : path.resolve(APP_ROOT, 'data');
const STATE_FILE = path.resolve(DATA_DIR, 'stratafi-cluster.json');
const AUTH_FILE = path.resolve(DATA_DIR, 'stratafi-auth.json');
if (
  !STATE_FILE.startsWith(DATA_DIR + path.sep) ||
  !AUTH_FILE.startsWith(DATA_DIR + path.sep)
) {
  throw new Error('Invalid controller data directory path');
}

const ALLOWED_STATE_KEYS = new Set([
  'sites',
  'switches',
  'vlans',
  'profiles',
  'events',
  'maintenanceWindows',
  'apiConfig',
  'snmpConfig',
  'setupProfile',
  'githubRepo',
  'darkMode',
]);

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function getLocalLanUrls(port: number): string[] {
  const urls: string[] = [`http://localhost:${port}`];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function sanitizeStatePayload(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const input = body as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (ALLOWED_STATE_KEYS.has(key)) {
      cleaned[key] = value;
    }
  }
  if (Object.keys(cleaned).length === 0) {
    return null;
  }
  return cleaned;
}

const startedAt = Date.now();

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  const hwCredsStore = new HardwareCredentialsStore(DATA_DIR);
  const pqcVault = new StrataFiPqcVault(DATA_DIR);
  const webhookManager = new StrataFiWebhookManager(DATA_DIR);
  const rollbackStore = new SwitchRollbackSnapshotStore(DATA_DIR);
  // Ensure Hybrid PQC keypair vault (ML-KEM-1024 + X25519 + ML-DSA-87) is initialized on startup
  pqcVault.getPublicStatus();

  const daemon = new StrataFiControllerDaemon({
    dataDir: DATA_DIR,
    stateFile: STATE_FILE,
    hwCredsStore,
    webhookManager,
  });
  daemon.start();

  // Read canonical version & iteration history and run initial 3-Level Audit Gate check
  let lastAuditReport: ThreeLevelAuditReport = runThreeLevelAudit({ appRoot: APP_ROOT });

  // Strict ML-DSA-87 Bearer API Authorization Enforcement:
  // Once a local administrator password is configured (AUTH_FILE exists), ALL mutating
  // API endpoints (POST/PUT/PATCH/DELETE) and ALL /api/hardware/*, /api/backup/*, /api/alerts/*
  // routes require a valid PQ-signed ML-DSA-87 Bearer token.
  const extractBearerToken = (req: express.Request): string => {
    const header = req.headers.authorization || '';
    return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  };

  const requireAdminTokenIfConfigured: express.RequestHandler = (req, res, next) => {
    const reqPath = req.path;
    if (!reqPath.startsWith('/api/')) {
      next();
      return;
    }

    if (!fs.existsSync(AUTH_FILE)) {
      next();
      return;
    }

    // Public auth / health / read-only metadata endpoints
    if (
      reqPath === '/api/auth/login' ||
      reqPath === '/api/auth/logout' ||
      reqPath === '/api/auth/status' ||
      reqPath === '/api/health' ||
      reqPath === '/api/security/pqc-status' ||
      reqPath === '/api/controller/info' ||
      reqPath === '/api/controller/version' ||
      reqPath === '/api/controller/docs' ||
      reqPath === '/api/controller/docker-files' ||
      reqPath === '/api/controller/vs2026-project' ||
      reqPath === '/api/audit/run'
    ) {
      next();
      return;
    }

    const isMutating =
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH' ||
      req.method === 'DELETE';
    const isProtectedNamespace =
      reqPath.startsWith('/api/hardware/') ||
      reqPath.startsWith('/api/backup/') ||
      reqPath.startsWith('/api/alerts/');

    if (!isMutating && !isProtectedNamespace) {
      next();
      return;
    }

    // EventSource (SSE) cannot set custom Authorization headers; accept optional ?token= on stream
    const token =
      extractBearerToken(req) ||
      (reqPath === '/api/hardware/stream' && typeof req.query.token === 'string'
        ? req.query.token.trim()
        : '');

    const verified = token ? pqcVault.verifyPqSessionToken(token) : { valid: false };
    if (!verified.valid) {
      res.status(401).json({
        ok: false,
        authRequired: true,
        error:
          'Zugriff verweigert: Gültiges ML-DSA-87 Administrator-Token im Authorization-Header erforderlich.',
      });
      return;
    }

    next();
  };

  app.use(requireAdminTokenIfConfigured);

  // Login brute-force rate limiter (max 5 failed attempts per 10 minutes per client IP)
  const LOGIN_MAX_ATTEMPTS = 5;
  const LOGIN_WINDOW_MS = 10 * 60 * 1000;
  const loginAttempts = new Map<string, { count: number; resetAt: number }>();

  const getClientIp = (req: express.Request): string => {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
      return fwd.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
  };

  const readStoredClusterState = (): {
    switches: MikroTikSwitch[];
    vlans: VlanNetwork[];
    apiConfig: RestApiConfig;
    snmpConfig: SnmpV3Config;
  } => {
    const fallbackApi: RestApiConfig = {
      protocol: 'https',
      port: 443,
      username: 'admin',
      verifyTls: false,
      autoBackupBeforePush: true,
      syncIntervalSec: 15,
    };
    const fallbackSnmp: SnmpV3Config = {
      enabled: true,
      pollingIntervalSec: 10,
      securityName: 'stratafi-snmpv3-ro',
      securityLevel: 'authPriv',
      authProtocol: 'SHA256',
      privProtocol: 'AES256',
      broadcastStormThresholdPps: 2500,
      errorRateThresholdPct: 0.15,
    };
    try {
      if (!fs.existsSync(STATE_FILE)) {
        return { switches: [], vlans: [], apiConfig: fallbackApi, snmpConfig: fallbackSnmp };
      }
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Record<string, unknown>;
      return {
        switches: Array.isArray(parsed.switches) ? (parsed.switches as MikroTikSwitch[]) : [],
        vlans: Array.isArray(parsed.vlans) ? (parsed.vlans as VlanNetwork[]) : [],
        apiConfig: (parsed.apiConfig as RestApiConfig) ?? fallbackApi,
        snmpConfig: (parsed.snmpConfig as SnmpV3Config) ?? fallbackSnmp,
      };
    } catch {
      return { switches: [], vlans: [], apiConfig: fallbackApi, snmpConfig: fallbackSnmp };
    }
  };

  // Docker & Container Healthcheck endpoint
  app.get('/api/health', (_req, res) => {
    let storageWritable = false;
    try {
      ensureDataDir();
      fs.accessSync(DATA_DIR, fs.constants.W_OK);
      storageWritable = true;
    } catch {
      storageWritable = false;
    }

    const daemonStatus = daemon.getStatus();
    const versionInfo = readVersionManifest(APP_ROOT);
    const healthy = storageWritable && daemonStatus.running;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      brand: versionInfo.brand,
      version: versionInfo.version,
      iteration: versionInfo.iteration,
      auditPassed: lastAuditReport.passed,
      containerized: IS_CONTAINERIZED,
      storageWritable,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      daemon: daemonStatus,
    });
  });

  // Post-Quantum Cryptography status endpoint (exposes only public fingerprints & active algorithms)
  app.get('/api/security/pqc-status', (_req, res) => {
    const adminConfigured = fs.existsSync(AUTH_FILE);
    res.status(200).json({
      ...pqcVault.getPublicStatus(),
      adminConfigured,
      authEnforced: adminConfigured,
      rateLimitMaxAttempts: LOGIN_MAX_ATTEMPTS,
      rateLimitWindowMinutes: Math.round(LOGIN_WINDOW_MS / 60000),
    });
  });

  // Hardened local administrator authentication (scrypt N=32768 + timingSafeEqual + ML-DSA-87 PQ-signed tokens)
  app.get('/api/auth/status', (req, res) => {
    const authConfigured = fs.existsSync(AUTH_FILE);
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const verified = token ? pqcVault.verifyPqSessionToken(token) : { valid: false };
    const authenticated = !authConfigured || verified.valid;
    res.status(200).json({
      authConfigured,
      authenticated,
      username: verified.username ?? null,
      signatureAlgorithm: 'ML-DSA-87',
      expiresAt: verified.expiresAt ?? null,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const clientIp = getClientIp(req);
    const now = Date.now();
    const attemptState = loginAttempts.get(clientIp);
    if (attemptState && attemptState.resetAt > now && attemptState.count >= LOGIN_MAX_ATTEMPTS) {
      const retrySec = Math.ceil((attemptState.resetAt - now) / 1000);
      res.status(429).json({
        error: `Zu viele fehlgeschlagene Anmeldeversuche. Bitte in ${retrySec} Sekunden erneut versuchen.`,
        retryAfterSec: retrySec,
      });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!fs.existsSync(AUTH_FILE)) {
      res.status(400).json({ error: 'Kein lokales Admin-Passwort konfiguriert.' });
      return;
    }
    try {
      const record = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8')) as {
        adminUsername?: string;
        salt?: string;
        passwordHash?: string;
        N?: number;
        r?: number;
        p?: number;
      };
      if (!record.salt || !record.passwordHash || !record.adminUsername) {
        res.status(500).json({ error: 'Ungültige Admin-Konfiguration.' });
        return;
      }
      const expectedUser = record.adminUsername;
      const userMatches = username.toLowerCase() === expectedUser.toLowerCase();
      const hashMatches = verifyPasswordScrypt({
        password,
        salt: record.salt,
        passwordHashHex: record.passwordHash,
        N: record.N,
        r: record.r,
        p: record.p,
      });

      if (!userMatches || !hashMatches) {
        const nextCount =
          attemptState && attemptState.resetAt > now ? attemptState.count + 1 : 1;
        loginAttempts.set(clientIp, {
          count: nextCount,
          resetAt: attemptState && attemptState.resetAt > now ? attemptState.resetAt : now + LOGIN_WINDOW_MS,
        });
        res.status(401).json({
          error: 'Ungültiger Benutzername oder Passwort.',
          remainingAttempts: Math.max(0, LOGIN_MAX_ATTEMPTS - nextCount),
        });
        return;
      }

      loginAttempts.delete(clientIp);
      const issued = pqcVault.issuePqSessionToken(expectedUser, 24 * 60 * 60);
      res.status(200).json({
        ok: true,
        token: issued.token,
        username: expectedUser,
        algorithm: issued.algorithm,
        expiresAt: issued.expiresAt,
      });
    } catch {
      res.status(500).json({ error: 'Anmeldung fehlgeschlagen.' });
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (token) {
      pqcVault.revokePqSessionToken(token);
    }
    res.status(200).json({ ok: true });
  });

  // Hybrid PQC Encrypted & ML-DSA-87 Signed Controller Backup (routed through 3-Level Audit Gate)
  app.post('/api/backup/encrypt', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ ok: false, error: 'Ungültige Backup-Anfrage.' });
      return;
    }

    const cipher: BackupAeadCipher =
      body.cipher === 'ChaCha20-Poly1305' ? 'ChaCha20-Poly1305' : 'AES-256-GCM';
    const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
    if (passphrase.length > 0 && (passphrase.length < 8 || passphrase.length > 128)) {
      res.status(400).json({
        ok: false,
        error: 'Recovery-Passphrase muss zwischen 8 und 128 Zeichen lang sein.',
      });
      return;
    }

    const payloadState = body.state ? sanitizeStatePayload(body.state) : null;
    const stateToBackup = payloadState ?? daemon.readState();
    const plaintext = JSON.stringify(stateToBackup, null, 2);
    const versionInfo = readVersionManifest(APP_ROOT);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `stratafi-backup-v${versionInfo.version}-${stamp}.pqc.json`;

    // Mandatory 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit Gate BEFORE encryption
    const auditReport = runThreeLevelAudit({
      appRoot: APP_ROOT,
      exportPayload: { filename, content: plaintext, exportType: 'pqc-backup' },
    });
    lastAuditReport = auditReport;
    if (!auditReport.passed) {
      res.status(422).json({
        ok: false,
        error: 'PQC-Backup durch 3-Level Audit blockiert.',
        auditReport,
      });
      return;
    }

    try {
      const envelope = pqcVault.encryptBackup({
        plaintext,
        cipher,
        passphrase: passphrase || undefined,
        controllerVersion: versionInfo.version,
        iteration: versionInfo.iteration,
      });
      res.status(200).json({
        ok: true,
        filename,
        envelope,
        auditReport,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : 'PQC-Backup-Verschlüsselung fehlgeschlagen.',
      });
    }
  });

  app.post('/api/backup/decrypt', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    const envelope = body?.envelope as PqcEncryptedBackupEnvelope | undefined;
    const passphrase = typeof body?.passphrase === 'string' ? body.passphrase : undefined;

    if (!envelope || typeof envelope !== 'object') {
      res.status(400).json({ ok: false, error: 'PQC-Backup-Envelope fehlt.' });
      return;
    }

    try {
      const decrypted = pqcVault.decryptBackup(envelope, passphrase);
      const parsed = JSON.parse(decrypted.plaintext) as Record<string, unknown>;
      const cleaned = sanitizeStatePayload(parsed);
      if (!cleaned) {
        res.status(400).json({
          ok: false,
          error: 'Entschlüsseltes Backup enthält keinen gültigen Cluster-Zustand.',
        });
        return;
      }
      res.status(200).json({
        ok: true,
        state: cleaned,
        verifiedSignature: decrypted.verifiedSignature,
        decryptedVia: decrypted.decryptedVia,
        cipher: envelope.cipher,
        controllerVersion: envelope.controllerVersion,
        createdAt: envelope.createdAt,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'PQC-Backup konnte nicht entschlüsselt werden.';
      const needsPassphrase = msg.includes('Recovery-Passphrase');
      res.status(needsPassphrase ? 401 : 400).json({
        ok: false,
        needsPassphrase,
        error: msg,
      });
    }
  });

  // Controller runtime diagnostics (local URLs, OS, storage & daemon status)
  app.get('/api/controller/info', (_req, res) => {
    let storageBytes = 0;
    let lastSavedAt: string | null = null;
    try {
      if (fs.existsSync(STATE_FILE)) {
        const stat = fs.statSync(STATE_FILE);
        storageBytes = stat.size;
        lastSavedAt = stat.mtime.toISOString();
      }
    } catch {
      // Ignore stat error
    }

    const credsSummary = hwCredsStore.getSummary();
    const daemonStatus = daemon.getStatus();
    const versionInfo = readVersionManifest(APP_ROOT);

    res.json({
      brand: versionInfo.brand,
      version: versionInfo.version,
      iteration: versionInfo.iteration,
      versionHistory: versionInfo.history,
      lastAuditReport,
      platform: os.platform(),
      arch: os.arch(),
      hostname: os.hostname(),
      nodeVersion: process.version,
      bindHost: HOST,
      port: PORT,
      mode: IS_PROD ? 'production' : 'development',
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      localUrls: getLocalLanUrls(PORT),
      dataFile: path.relative(APP_ROOT, STATE_FILE) || 'data/stratafi-cluster.json',
      storageBytes,
      lastSavedAt,
      adminConfigured: fs.existsSync(AUTH_FILE),
      authEnforced: fs.existsSync(AUTH_FILE),
      hardwareCredsConfigured: credsSummary.defaultConfigured,
      snmpCredsConfigured: credsSummary.snmpCredsConfigured,
      snmpPort: credsSummary.snmpPort,
      daemonRunning: daemonStatus.running,
      containerized: IS_CONTAINERIZED,
      pollCycles: daemonStatus.pollCycles,
      lastDaemonPollAt: daemonStatus.lastPollAt,
      schedulerTicks: daemonStatus.schedulerTicks,
      activeSseClients: daemonStatus.activeSseClients,
      backupFilesCount: daemonStatus.backupFilesCount,
      pqcStatus: pqcVault.getPublicStatus(),
    });
  });

  // Canonical version & iteration history endpoint
  app.get('/api/controller/version', (_req, res) => {
    res.status(200).json(readVersionManifest(APP_ROOT));
  });

  // 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit Endpoints
  app.get('/api/audit/run', (_req, res) => {
    const report = runThreeLevelAudit({ appRoot: APP_ROOT });
    lastAuditReport = report;
    res.status(report.passed ? 200 : 422).json(report);
  });

  app.post('/api/audit/verify-export', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    const filename = typeof body?.filename === 'string' ? body.filename.trim() : '';
    const content = typeof body?.content === 'string' ? body.content : '';
    const exportType = typeof body?.exportType === 'string' ? body.exportType.trim() : 'file';

    if (!filename || typeof content !== 'string') {
      res.status(400).json({
        ok: false,
        error: 'Export-Dateiname und Inhalt sind für das 3-Level Audit erforderlich.',
      });
      return;
    }

    const report = runThreeLevelAudit({
      appRoot: APP_ROOT,
      exportPayload: { filename, content, exportType },
    });
    lastAuditReport = report;

    if (!report.passed) {
      const failedLevels = report.levels
        .filter((l) => !l.passed)
        .map((l) => `L${l.level}`)
        .join('/');
      res.status(422).json({
        ok: false,
        error: `Export durch 3-Level Audit blockiert (${failedLevels}).`,
        report,
      });
      return;
    }

    const stampedContent = stampAuditedExportContent(filename, content, report);
    res.status(200).json({
      ok: true,
      report,
      stampedContent,
    });
  });

  // First-Run Setup: atomically hash and store local administrator credentials on the server
  app.post('/api/controller/setup', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Ungültige Setup-Anfrage.' });
      return;
    }

    const adminUsername =
      typeof body.adminUsername === 'string' ? body.adminUsername.trim() : '';
    const adminPassword =
      typeof body.adminPassword === 'string' ? body.adminPassword : '';
    const controllerName =
      typeof body.controllerName === 'string'
        ? body.controllerName.trim().slice(0, 80)
        : 'StrataFi Controller';

    if (adminUsername.length < 2 || adminUsername.length > 48) {
      res
        .status(400)
        .json({ error: 'Benutzername muss zwischen 2 und 48 Zeichen lang sein.' });
      return;
    }

    if (adminPassword.length > 0 && (adminPassword.length < 8 || adminPassword.length > 128)) {
      res
        .status(400)
        .json({ error: 'Passwort muss zwischen 8 und 128 Zeichen lang sein.' });
      return;
    }

    // One-time lock if an admin password was already claimed (unless explicitly re-configuring without a new secret)
    const alreadyClaimed = fs.existsSync(AUTH_FILE);
    if (adminPassword.length > 0 && alreadyClaimed) {
      // Allow updating controller metadata without overwriting an already-claimed credential unless reset
      res.status(200).json({
        ok: true,
        adminConfigured: true,
        controllerName,
        adminUsername,
      });
      return;
    }

    try {
      let issuedToken: string | undefined;
      if (adminPassword.length >= 8) {
        ensureDataDir();
        const hashed = hashPasswordScryptHardened(adminPassword);
        const authRecord = {
          controllerName,
          adminUsername,
          ...hashed,
          createdAt: new Date().toISOString(),
        };
        const tmpAuth = path.resolve(DATA_DIR, `stratafi-auth.${Date.now()}.tmp`);
        if (!tmpAuth.startsWith(DATA_DIR + path.sep)) {
          res.status(500).json({ error: 'Ungültiger Speicherpfad.' });
          return;
        }
        fs.writeFileSync(tmpAuth, JSON.stringify(authRecord, null, 2), {
          encoding: 'utf-8',
          mode: 0o600,
        });
        fs.renameSync(tmpAuth, AUTH_FILE);
        issuedToken = pqcVault.issuePqSessionToken(adminUsername, 24 * 60 * 60).token;
      }

      res.status(200).json({
        ok: true,
        adminConfigured: fs.existsSync(AUTH_FILE),
        controllerName,
        adminUsername,
        ...(issuedToken ? { token: issuedToken } : {}),
      });
    } catch {
      res.status(500).json({ error: 'Admin-Konfiguration konnte nicht gespeichert werden.' });
    }
  });

  // Load persisted cluster state from local disk
  app.get('/api/cluster/state', (_req, res) => {
    try {
      if (!fs.existsSync(STATE_FILE)) {
        res.status(200).json({ exists: false, state: null });
        return;
      }
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      res.status(200).json({ exists: true, state: parsed });
    } catch {
      res.status(500).json({ error: 'Cluster-Speicher konnte nicht gelesen werden.' });
    }
  });

  // Persist cluster state atomically to local disk
  app.put('/api/cluster/state', (req, res) => {
    const cleaned = sanitizeStatePayload(req.body);
    if (!cleaned) {
      res.status(400).json({ error: 'Ungültiges Cluster-Konfigurationsformat.' });
      return;
    }

    try {
      ensureDataDir();
      const tmpFile = path.resolve(DATA_DIR, `stratafi-cluster.${Date.now()}.tmp`);
      if (!tmpFile.startsWith(DATA_DIR + path.sep)) {
        res.status(500).json({ error: 'Ungültiger Speicherpfad.' });
        return;
      }
      const serialized = JSON.stringify(cleaned, null, 2);
      fs.writeFileSync(tmpFile, serialized, 'utf-8');
      fs.renameSync(tmpFile, STATE_FILE);
      res.status(200).json({
        ok: true,
        savedAt: new Date().toISOString(),
        bytes: Buffer.byteLength(serialized, 'utf-8'),
      });
    } catch {
      res.status(500).json({ error: 'Cluster-Speicher konnte nicht geschrieben werden.' });
    }
  });

  // Reset server-side stored state back to defaults
  app.delete('/api/cluster/state', (_req, res) => {
    try {
      if (fs.existsSync(STATE_FILE)) {
        fs.unlinkSync(STATE_FILE);
      }
      res.status(200).json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Cluster-Speicher konnte nicht zurückgesetzt werden.' });
    }
  });

  // Read-only Visual Studio 2026 (Windows x64 / .NET 10) project manifest from static allowlist
  const VS2026_DIR = path.resolve(APP_ROOT, 'vs2026');
  const VS2026_ALLOWLIST: { relPath: string; language: string }[] = [
    { relPath: 'StrataFi.Controller.slnx', language: 'xml' },
    { relPath: 'StrataFi.Controller.sln', language: 'sln' },
    { relPath: 'StrataFi.Controller/StrataFi.Controller.csproj', language: 'xml' },
    { relPath: 'StrataFi.Controller/Program.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/TrayApplicationContext.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/Services/ClusterStateStore.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/Services/LocalAuthService.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/Services/LanDiscoveryService.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/Services/MikroTikDiscoveryService.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/Services/MikroTikHardwareService.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/Services/WebhookAlertService.cs', language: 'csharp' },
    { relPath: 'StrataFi.Controller/appsettings.json', language: 'json' },
    { relPath: 'StrataFi.Controller/Properties/launchSettings.json', language: 'json' },
    {
      relPath: 'StrataFi.Controller/Properties/PublishProfiles/Windows-x64-SingleFile.pubxml',
      language: 'xml',
    },
    { relPath: 'README.md', language: 'markdown' },
  ];

  app.get('/api/controller/vs2026-project', (_req, res) => {
    try {
      const files: { path: string; language: string; bytes: number; content: string }[] = [];
      for (const entry of VS2026_ALLOWLIST) {
        const resolved = path.resolve(VS2026_DIR, entry.relPath);
        if (!resolved.startsWith(VS2026_DIR + path.sep)) {
          continue;
        }
        if (fs.existsSync(resolved)) {
          const content = fs.readFileSync(resolved, 'utf-8');
          files.push({
            path: entry.relPath,
            language: entry.language,
            bytes: Buffer.byteLength(content, 'utf-8'),
            content,
          });
        }
      }
      res.status(200).json({
        ide: 'Visual Studio 2026 (v18)',
        solution: 'StrataFi.Controller.slnx',
        targetFramework: 'net10.0-windows',
        runtimeIdentifier: 'win-x64',
        platformTarget: 'x64',
        languageVersion: 'C# 14',
        files,
      });
    } catch {
      res.status(500).json({ error: 'VS 2026 Projektdateien konnten nicht geladen werden.' });
    }
  });

  // Read-only Docker, Portainer Stack & GitHub Actions manifest from static allowlist
  const DOCKER_ALLOWLIST: { relPath: string; language: string }[] = [
    { relPath: 'portainer-stack.yml', language: 'yaml' },
    { relPath: 'Dockerfile', language: 'dockerfile' },
    { relPath: 'docker-compose.yml', language: 'yaml' },
    { relPath: '.dockerignore', language: 'text' },
    { relPath: '.github/workflows/controller-docker.yml', language: 'yaml' },
    { relPath: '.github/workflows/controller-windows.yml', language: 'yaml' },
    { relPath: '.env.example', language: 'text' },
  ];

  app.get('/api/controller/docker-files', (_req, res) => {
    try {
      const files: { path: string; language: string; bytes: number; content: string }[] = [];
      for (const entry of DOCKER_ALLOWLIST) {
        const resolved = path.resolve(APP_ROOT, entry.relPath);
        if (!resolved.startsWith(APP_ROOT + path.sep)) {
          continue;
        }
        if (fs.existsSync(resolved)) {
          const content = fs.readFileSync(resolved, 'utf-8');
          files.push({
            path: entry.relPath,
            language: entry.language,
            bytes: Buffer.byteLength(content, 'utf-8'),
            content,
          });
        }
      }
      res.status(200).json({
        imageBase: 'node:22-alpine',
        composeFile: 'docker-compose.yml',
        portainerStackFile: 'portainer-stack.yml',
        networkMode: 'host',
        dataVolume: 'stratafi_data -> /app/data',
        healthcheck: '/api/health',
        files,
      });
    } catch {
      res.status(500).json({ error: 'Docker-Konfigurationsdateien konnten nicht geladen werden.' });
    }
  });

  // Read-only Changelog, Third-Party Notices & README from static allowlist
  const DOCS_ALLOWLIST: { id: string; title: string; relPath: string }[] = [
    { id: 'changelog', title: 'CHANGELOG.md', relPath: 'CHANGELOG.md' },
    { id: 'third-party', title: 'THIRD_PARTY_NOTICES.md', relPath: 'THIRD_PARTY_NOTICES.md' },
    { id: 'readme', title: 'README.md', relPath: 'README.md' },
  ];

  app.get('/api/controller/docs', (_req, res) => {
    try {
      const documents: { id: string; title: string; path: string; bytes: number; content: string }[] = [];
      for (const doc of DOCS_ALLOWLIST) {
        const resolved = path.resolve(APP_ROOT, doc.relPath);
        if (!resolved.startsWith(APP_ROOT + path.sep)) {
          continue;
        }
        if (fs.existsSync(resolved)) {
          const content = fs.readFileSync(resolved, 'utf-8');
          documents.push({
            id: doc.id,
            title: doc.title,
            path: doc.relPath,
            bytes: Buffer.byteLength(content, 'utf-8'),
            content,
          });
        }
      }
      res.status(200).json({ documents });
    } catch {
      res.status(500).json({ error: 'Dokumentationsdateien konnten nicht geladen werden.' });
    }
  });

  // =========================================================================
  // REAL MIKROTIK HARDWARE API (MNDP UDP 5678 + RouterOS v7 REST API)
  // =========================================================================

  app.get('/api/hardware/credentials', (_req, res) => {
    res.status(200).json(hwCredsStore.getSummary());
  });

  app.post('/api/hardware/credentials', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Ungültige Zugangsdaten-Anfrage.' });
      return;
    }
    const switchId = typeof body.switchId === 'string' ? body.switchId.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : undefined;
    const protocol = body.protocol === 'http' ? 'http' : body.protocol === 'https' ? 'https' : undefined;
    const port = typeof body.port === 'number' && Number.isInteger(body.port) && body.port >= 1 && body.port <= 65535
      ? body.port
      : undefined;
    const verifyTls = typeof body.verifyTls === 'boolean' ? body.verifyTls : undefined;

    try {
      if (switchId) {
        hwCredsStore.setSwitchCredentials(switchId, {
          ...(username ? { username } : {}),
          ...(password !== undefined && password.length > 0 ? { password } : {}),
          ...(protocol ? { protocol } : {}),
          ...(port ? { port } : {}),
          ...(verifyTls !== undefined ? { verifyTls } : {}),
        });
      } else {
        hwCredsStore.setDefaultCredentials(username || 'admin', password);
      }
      res.status(200).json({ ok: true, summary: hwCredsStore.getSummary() });
    } catch {
      res.status(500).json({ error: 'Zugangsdaten konnten nicht gespeichert werden.' });
    }
  });

  // Server-side SNMPv3 UDP 161 Auth/Priv passphrases (stored mode 0600, never echoed)
  app.post('/api/hardware/snmp-credentials', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Ungültige SNMPv3-Anfrage.' });
      return;
    }
    const authKey = typeof body.authKey === 'string' ? body.authKey : undefined;
    const privKey = typeof body.privKey === 'string' ? body.privKey : undefined;
    const port =
      typeof body.port === 'number' &&
      Number.isInteger(body.port) &&
      body.port >= 1 &&
      body.port <= 65535
        ? body.port
        : undefined;

    if (authKey !== undefined && authKey.length > 0 && authKey.length < 8) {
      res
        .status(400)
        .json({ error: 'SNMPv3 Auth-Passphrase muss mindestens 8 Zeichen lang sein.' });
      return;
    }
    if (privKey !== undefined && privKey.length > 0 && privKey.length < 8) {
      res
        .status(400)
        .json({ error: 'SNMPv3 Priv-Passphrase muss mindestens 8 Zeichen lang sein.' });
      return;
    }

    try {
      hwCredsStore.setSnmpV3Credentials({ authKey, privKey, port });
      res.status(200).json({ ok: true, summary: hwCredsStore.getSummary() });
    } catch {
      res.status(500).json({ error: 'SNMPv3-Zugangsdaten konnten nicht gespeichert werden.' });
    }
  });

  // Hardwired background daemon status, SSE stream, maintenance execution & archived backups
  app.get('/api/hardware/daemon/status', (_req, res) => {
    res.status(200).json({
      ...daemon.getStatus(),
      backups: daemon.listBackupFiles(),
    });
  });

  app.get('/api/hardware/stream', (_req, res) => {
    daemon.registerSseClient(res);
  });

  app.get('/api/hardware/backups', (_req, res) => {
    res.status(200).json({ backups: daemon.listBackupFiles() });
  });

  app.get('/api/hardware/backups/:filename', (req, res) => {
    const filePath = daemon.resolveBackupFilePath(req.params.filename);
    if (!filePath) {
      res.status(404).json({ error: 'Backup-Datei nicht gefunden.' });
      return;
    }
    const baseName = path.basename(filePath);
    const rawContent = fs.readFileSync(filePath, 'utf-8');
    const report = runThreeLevelAudit({
      appRoot: APP_ROOT,
      exportPayload: { filename: baseName, content: rawContent, exportType: 'backup-rsc' },
    });
    lastAuditReport = report;
    if (!report.passed) {
      res.status(422).json({
        ok: false,
        error: 'Backup-Export durch 3-Level Audit blockiert.',
        report,
      });
      return;
    }
    const stamped = stampAuditedExportContent(baseName, rawContent, report);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}"`);
    res.setHeader('X-StrataFi-Version', report.version);
    res.setHeader('X-StrataFi-Iteration', String(report.iteration));
    res.setHeader('X-StrataFi-Audit', 'PASS (L1/L2/L3)');
    res.status(200).send(stamped);
  });

  app.post('/api/hardware/maintenance/:id/run', async (req, res) => {
    try {
      const outcome = await daemon.runMaintenanceWindowNow(req.params.id, 'manual');
      res.status(200).json(outcome);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Wartungsfenster konnte nicht ausgeführt werden.',
      });
    }
  });

  // Real MNDP (UDP 5678) broadcast discovery on the host LAN
  app.post('/api/hardware/discover', async (_req, res) => {
    try {
      const result = await discoverMndpDevices(1800);
      res.status(200).json(result);
    } catch {
      res.status(500).json({ error: 'MNDP Netzwerk-Scan fehlgeschlagen.' });
    }
  });

  // Probe & adopt a real physical MikroTik switch via RouterOS v7 REST API
  app.post('/api/hardware/probe', async (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Ungültige Probe-Anfrage.' });
      return;
    }
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
    const ipCheck = validateSwitchIp(ip);
    if (!ipCheck.ok) {
      res.status(400).json({ error: ipCheck.error });
      return;
    }

    const stored = readStoredClusterState();
    const protocol: 'https' | 'http' =
      body.protocol === 'http' ? 'http' : body.protocol === 'https' ? 'https' : stored.apiConfig.protocol;
    const port =
      typeof body.port === 'number' && Number.isInteger(body.port) && body.port >= 1 && body.port <= 65535
        ? body.port
        : protocol === 'https'
          ? 443
          : 80;
    const username =
      typeof body.username === 'string' && body.username.trim()
        ? body.username.trim()
        : stored.apiConfig.username || hwCredsStore.getSummary().defaultUsername;
    const password = typeof body.password === 'string' ? body.password : '';
    const verifyTls =
      typeof body.verifyTls === 'boolean' ? body.verifyTls : stored.apiConfig.verifyTls;
    const siteId = typeof body.siteId === 'string' && body.siteId.trim() ? body.siteId.trim() : 'site-primary';
    const role = (typeof body.role === 'string' ? body.role : 'Access') as SwitchRole;
    const locationRack = typeof body.locationRack === 'string' ? body.locationRack.trim() : 'Rack 01';
    const uplinkSwitchId =
      typeof body.uplinkSwitchId === 'string' && body.uplinkSwitchId.trim()
        ? body.uplinkSwitchId.trim()
        : undefined;
    const saveCredentials = body.saveCredentials !== false;

    const effectiveTarget = password
      ? { ip, protocol, port, username, password, verifyTls }
      : {
          ...hwCredsStore.resolveTargetForSwitch(
            { id: '__probe__', ip, apiProtocol: protocol, apiPort: port, apiUsername: username } as MikroTikSwitch,
            stored.apiConfig
          ),
          ip,
          protocol,
          port,
          username,
          verifyTls,
        };

    try {
      const probed = await probeAndPollSwitch({
        target: effectiveTarget,
        siteId,
        role,
        locationRack,
        uplinkSwitchId,
        snmpConfig: stored.snmpConfig,
      });

      if (saveCredentials && password) {
        hwCredsStore.setSwitchCredentials(probed.sw.id, {
          username,
          password,
          protocol,
          port,
          verifyTls,
        });
      }

      res.status(200).json({ ok: true, ...probed });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Switch konnte nicht abgefragt werden.',
      });
    }
  });

  // Live hardware telemetry poll across registered switches (RouterOS v7 REST + SNMPv3 UDP 161)
  app.post('/api/hardware/poll', async (req, res) => {
    const body = (req.body ?? {}) as {
      switches?: MikroTikSwitch[];
      apiConfig?: RestApiConfig;
      snmpConfig?: SnmpV3Config;
    };
    try {
      const outcome = await daemon.pollSwitches({
        switches: Array.isArray(body.switches) ? body.switches : undefined,
        apiConfig: body.apiConfig,
        snmpConfig: body.snmpConfig,
        persistToDisk: true,
      });
      res.status(200).json(outcome);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Hardware-Poll fehlgeschlagen.',
      });
    }
  });

  // Helper to resolve a registered switch target from request or disk state
  const resolveRegisteredSwitch = (
    switchId: string,
    bodySwitch?: MikroTikSwitch,
    bodyApiConfig?: RestApiConfig
  ) => {
    const stored = readStoredClusterState();
    const sw = bodySwitch ?? stored.switches.find((s) => s.id === switchId);
    if (!sw) return null;
    const apiConfig = bodyApiConfig ?? stored.apiConfig;
    const target = hwCredsStore.resolveTargetForSwitch(sw, apiConfig);
    return { sw, target, apiConfig, stored };
  };

  app.post('/api/hardware/switches/:id/port', async (req, res) => {
    const { portName, patch, sw: bodySw, apiConfig } = (req.body ?? {}) as {
      portName?: string;
      patch?: Partial<SwitchPort>;
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
    };
    if (!portName || !patch) {
      res.status(400).json({ error: 'portName und patch sind erforderlich.' });
      return;
    }
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      await applyPortPatchToHardware(ctx.target, portName, patch);
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Port-Konfiguration fehlgeschlagen.',
      });
    }
  });

  app.post('/api/hardware/switches/:id/poe-cycle', async (req, res) => {
    const { portName, sw: bodySw, apiConfig } = (req.body ?? {}) as {
      portName?: string;
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
    };
    if (!portName) {
      res.status(400).json({ error: 'portName ist erforderlich.' });
      return;
    }
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      await powerCyclePoeHardware(ctx.target, portName);
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'PoE Power-Cycle fehlgeschlagen.',
      });
    }
  });

  app.post('/api/hardware/switches/:id/reset-counters', async (req, res) => {
    const { portName, sw: bodySw, apiConfig } = (req.body ?? {}) as {
      portName?: string;
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
    };
    if (!portName) {
      res.status(400).json({ error: 'portName ist erforderlich.' });
      return;
    }
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      await resetPortCountersHardware(ctx.target, portName);
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Zähler-Reset fehlgeschlagen.',
      });
    }
  });

  app.post('/api/hardware/switches/:id/sync', async (req, res) => {
    const { sw: bodySw, vlans: bodyVlans, apiConfig } = (req.body ?? {}) as {
      sw?: MikroTikSwitch;
      vlans?: VlanNetwork[];
      apiConfig?: RestApiConfig;
    };
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      const vlans = Array.isArray(bodyVlans)
        ? bodyVlans
        : ctx.stored.vlans.filter((v) => v.siteId === ctx.sw.siteId);
      // Save automatic pre-push rollback snapshot before mutating physical hardware
      const previousSwitch =
        ctx.stored.switches.find((s) => s.id === ctx.sw.id) ?? ctx.sw;
      const snapshot = rollbackStore.saveSnapshot(
        previousSwitch,
        ctx.stored.vlans.filter((v) => v.siteId === previousSwitch.siteId),
        'Pre-Sync Snapshot'
      );
      const outcome = await syncSwitchClusterConfig(
        ctx.target,
        ctx.sw,
        vlans,
        ctx.apiConfig.autoBackupBeforePush
      );
      res.status(200).json({ ok: true, ...outcome, snapshot });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Cluster-Sync fehlgeschlagen.',
      });
    }
  });

  // Live Hardware Config-Diff against physical RouterOS v7 switch
  app.post('/api/hardware/switches/:id/diff', async (req, res) => {
    const { sw: bodySw, vlans: bodyVlans, apiConfig } = (req.body ?? {}) as {
      sw?: MikroTikSwitch;
      vlans?: VlanNetwork[];
      apiConfig?: RestApiConfig;
    };
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      const vlans = Array.isArray(bodyVlans)
        ? bodyVlans
        : ctx.stored.vlans.filter((v) => v.siteId === ctx.sw.siteId);
      const diff = await fetchSwitchLiveDiff(ctx.target, ctx.sw, vlans);
      res.status(200).json({ ok: true, diff });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Live Config-Diff konnte nicht von RouterOS abgefragt werden.',
      });
    }
  });

  // List stored pre-push Rollback Snapshots for a switch
  app.get('/api/hardware/switches/:id/snapshots', (req, res) => {
    const snapshots = rollbackStore.listSnapshots(req.params.id);
    res.status(200).json({ ok: true, switchId: req.params.id, snapshots });
  });

  // 1-Click Hardware Rollback to a saved pre-push snapshot
  app.post('/api/hardware/switches/:id/rollback', async (req, res) => {
    const { snapshotId, sw: bodySw, apiConfig } = (req.body ?? {}) as {
      snapshotId?: string;
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
    };
    if (!snapshotId || typeof snapshotId !== 'string') {
      res.status(400).json({ ok: false, error: 'snapshotId ist erforderlich.' });
      return;
    }
    const snapshot = rollbackStore.getSnapshot(req.params.id, snapshotId);
    if (!snapshot) {
      res.status(404).json({ ok: false, error: 'Rollback-Snapshot nicht gefunden.' });
      return;
    }
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw ?? snapshot.sw, apiConfig);
    if (!ctx) {
      res.status(404).json({ ok: false, error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      // Save safety snapshot of current state before rolling back
      rollbackStore.saveSnapshot(
        ctx.sw,
        ctx.stored.vlans.filter((v) => v.siteId === ctx.sw.siteId),
        `Vor Rollback auf ${snapshot.createdAt.slice(0, 16)}`
      );
      const outcome = await rollbackSwitchHardware(ctx.target, snapshot);
      res.status(200).json({ ok: true, ...outcome, restoredSwitch: snapshot.sw });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error ? err.message : '1-Klick-Rollback auf Hardware fehlgeschlagen.',
      });
    }
  });

  // =========================================================================
  // REAL-TIME WEBHOOK ALERTING (ntfy, Gotify, Discord, Teams, Slack, Generic)
  // =========================================================================

  app.get('/api/alerts/webhooks', (_req, res) => {
    res.status(200).json({ ok: true, ...webhookManager.listPublicState() });
  });

  app.post('/api/alerts/webhooks', (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ ok: false, error: 'Ungültige Webhook-Konfiguration.' });
      return;
    }
    const result = webhookManager.upsertTarget({
      id: typeof body.id === 'string' ? body.id : undefined,
      name: typeof body.name === 'string' ? body.name : '',
      provider: body.provider as WebhookProvider,
      url: typeof body.url === 'string' ? body.url : '',
      secretToken: typeof body.secretToken === 'string' ? body.secretToken : undefined,
      keepExistingSecret: body.keepExistingSecret !== false,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
      events: Array.isArray(body.events) ? (body.events as AlertEventType[]) : undefined,
      tempThresholdC:
        typeof body.tempThresholdC === 'number' ? body.tempThresholdC : undefined,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.status(200).json({
      ok: true,
      target: result.target,
      ...webhookManager.listPublicState(),
    });
  });

  app.delete('/api/alerts/webhooks/:id', (req, res) => {
    const deleted = webhookManager.deleteTarget(req.params.id);
    if (!deleted) {
      res.status(404).json({ ok: false, error: 'Webhook-Ziel nicht gefunden.' });
      return;
    }
    res.status(200).json({ ok: true, ...webhookManager.listPublicState() });
  });

  app.post('/api/alerts/webhooks/:id/test', async (req, res) => {
    const outcome = await webhookManager.sendTestAlert(req.params.id);
    if (!outcome.ok) {
      res.status(404).json({ ok: false, error: outcome.error });
      return;
    }
    res.status(outcome.delivery.ok ? 200 : 502).json({
      ok: outcome.delivery.ok,
      delivery: outcome.delivery,
      ...webhookManager.listPublicState(),
    });
  });

  app.post('/api/hardware/switches/:id/reboot', async (req, res) => {
    const { sw: bodySw, apiConfig } = (req.body ?? {}) as {
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
    };
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      await rebootSwitchHardware(ctx.target);
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Neustart fehlgeschlagen.',
      });
    }
  });

  app.post('/api/hardware/switches/:id/upgrade', async (req, res) => {
    const { sw: bodySw, apiConfig, withPreRebootBackup } = (req.body ?? {}) as {
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
      withPreRebootBackup?: boolean;
    };
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      const outcome = await upgradeSwitchHardware(ctx.target, {
        withPreRebootBackup: Boolean(withPreRebootBackup),
        backupName: `stratafi-pre-upgrade-${ctx.sw.name.toLowerCase()}`,
      });
      res.status(200).json({ ok: true, ...outcome });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Firmware-Update fehlgeschlagen.',
      });
    }
  });

  app.post('/api/hardware/switches/:id/storm-control', async (req, res) => {
    const { portName, sw: bodySw, apiConfig } = (req.body ?? {}) as {
      portName?: string;
      sw?: MikroTikSwitch;
      apiConfig?: RestApiConfig;
    };
    if (!portName) {
      res.status(400).json({ error: 'portName ist erforderlich.' });
      return;
    }
    const ctx = resolveRegisteredSwitch(req.params.id, bodySw, apiConfig);
    if (!ctx) {
      res.status(404).json({ error: 'Switch nicht gefunden.' });
      return;
    }
    try {
      await mitigateBroadcastStormHardware(ctx.target, portName);
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Storm-Control fehlgeschlagen.',
      });
    }
  });

  // Serve Vite middleware in development or static dist in production
  const distDir = path.resolve(APP_ROOT, 'dist');
  const distIndex = path.resolve(distDir, 'index.html');

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir) && fs.existsSync(distIndex)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(distIndex);
    });
  } else {
    app.get('*', (_req, res) => {
      res
        .status(503)
        .send(
          'StrataFi Web-Oberfläche ist noch nicht gebaut. Bitte zuerst "npm run build" ausführen.'
        );
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    const urls = getLocalLanUrls(PORT);
    console.log('');
    console.log('======================================================');
    console.log('  StrataFi Controller — Self-Hosted MikroTik Cluster');
    console.log('======================================================');
    urls.forEach((u) => console.log(`  Lokal erreichbar: ${u}`));
    console.log(`  Speicherpfad:     ${DATA_DIR}`);
    console.log(`  Container-Modus:  ${IS_CONTAINERIZED ? 'Docker' : 'Host'}`);
    console.log('  Hintergrund-Daemon: Aktiv (REST + SNMPv3 + Scheduler)');
    console.log('======================================================');
    console.log('');
  });

  // Graceful shutdown for Docker SIGTERM / Ctrl+C SIGINT
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[StrataFi] Beende Controller geordnet (${signal})...`);
    daemon.stop();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('StrataFi Controller konnte nicht gestartet werden:', err);
  process.exit(1);
});
