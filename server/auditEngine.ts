import fs from 'node:fs';
import path from 'node:path';

export interface VersionIterationEntry {
  iteration: number;
  version: string;
  summary: string;
}

export interface StrataFiVersionManifest {
  brand: string;
  version: string;
  iteration: number;
  auditStandard: string;
  updatedAt: string;
  history: VersionIterationEntry[];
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

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-server',
  'data',
  '.git',
  'bin',
  'obj',
  'wwwroot',
  'coverage',
]);

const SKIP_FILES_FOR_PATTERN_SCAN = new Set([
  'auditEngine.ts',
  'audit-3level.mjs',
  'auditedExport.ts',
]);

const FORBIDDEN_CODE_PATTERNS: Array<{ code: string; regex: RegExp; desc: string }> = [
  {
    code: 'L1_MOCK_INITIAL_SWITCHES',
    regex: /\bINITIAL_SWITCHES\b/,
    desc: 'Verbotener Mockup-Bezeichner INITIAL_SWITCHES gefunden',
  },
  {
    code: 'L1_MOCK_INITIAL_EVENTS',
    regex: /\bINITIAL_EVENTS\b/,
    desc: 'Verbotener Mockup-Bezeichner INITIAL_EVENTS gefunden',
  },
  {
    code: 'L1_MOCK_INITIAL_THROUGHPUT',
    regex: /\bINITIAL_THROUGHPUT\b/,
    desc: 'Verbotener Mockup-Bezeichner INITIAL_THROUGHPUT gefunden',
  },
  {
    code: 'L1_MOCK_MODELS',
    regex: /\bMIKROTIK_MODELS\b/,
    desc: 'Verbotener Mockup-Katalog MIKROTIK_MODELS gefunden',
  },
  {
    code: 'L1_DEMO_CLUSTER',
    regex: /['"]demo-cluster['"]/,
    desc: 'Verbotener Demo-Modus demo-cluster gefunden',
  },
  {
    code: 'L1_SIMULATE_STORM',
    regex: /\bsimulateStorm\b/,
    desc: 'Verbotene Storm-Simulation simulateStorm gefunden',
  },
  {
    code: 'L1_NOT_IMPLEMENTED_STUB',
    regex: /\bNotImplementedException\b|throw new Error\(['"]Not implemented/i,
    desc: 'Nicht implementierter Stub gefunden',
  },
  {
    code: 'L1_TODO_STUB',
    regex: /TODO:\s*implement|FIXME:\s*mock/i,
    desc: 'Offener Stub/Mock-Platzhalter gefunden',
  },
];

const FORBIDDEN_EXPORT_PATTERNS: Array<{ code: string; regex: RegExp; desc: string }> = [
  {
    code: 'L1_EXPORT_MOCK_MARKER',
    regex: /\b(demo-cluster|simulateStorm|MOCK_DATA|FAKE_SWITCH|TODO:\s*implement)\b/i,
    desc: 'Export enthält Mockup- oder Stub-Marker',
  },
  {
    code: 'L1_EXPORT_CORRUPT_OBJECT',
    regex: /\[object Object\]/,
    desc: 'Export enthält fehlerhaft serialisiertes [object Object]',
  },
  {
    code: 'L1_EXPORT_DOC_TEST_IP',
    regex: /\b(198\.51\.100\.\d+|203\.0\.113\.\d+)\b/,
    desc: 'Export enthält reservierte Dokumentations-/Dummy-IP',
  },
];

const FORBIDDEN_SECRET_LEAKS: Array<{ code: string; regex: RegExp; desc: string }> = [
  {
    code: 'L3_SECRET_PRIVATE_KEY',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    desc: 'Export enthält einen privaten Schlüssel',
  },
  {
    code: 'L3_SECRET_AUTH_HASH',
    regex: /"passwordHash"\s*:\s*"[0-9a-f]{32,}"/i,
    desc: 'Export enthält einen lokalen Passwort-Hash',
  },
  {
    code: 'L3_SECRET_HW_CREDS',
    regex: /"defaultPassword"\s*:\s*"[^"]+"|"authKey"\s*:\s*"[^"]+"|"privKey"\s*:\s*"[^"]+"/,
    desc: 'Export enthält Klartext-Hardware- oder SNMPv3-Zugangsdaten',
  },
  {
    code: 'L3_SECRET_PQC_PRIVATE_KEY',
    regex: /"mlKem1024SecretKeyB64"\s*:\s*"[^"]+"|"mlDsa87SecretKeyB64"\s*:\s*"[^"]+"|"x25519PrivateKeyDerB64"\s*:\s*"[^"]+"/,
    desc: 'Export enthält private PQC- oder X25519-Tresorschlüssel',
  },
];

export function readVersionManifest(appRoot: string): StrataFiVersionManifest {
  const versionPath = path.resolve(appRoot, 'version.json');
  try {
    const raw = fs.readFileSync(versionPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StrataFiVersionManifest>;
    return {
      brand: typeof parsed.brand === 'string' ? parsed.brand : 'StrataFi Controller',
      version: typeof parsed.version === 'string' ? parsed.version : '1.11.0',
      iteration: typeof parsed.iteration === 'number' ? parsed.iteration : 12,
      auditStandard:
        typeof parsed.auditStandard === 'string'
          ? parsed.auditStandard
          : '3-Level Anti-Regression, Anti-Stub & Anti-Mockup Gate',
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : new Date().toISOString(),
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return {
      brand: 'StrataFi Controller',
      version: '1.11.0',
      iteration: 12,
      auditStandard: '3-Level Anti-Regression, Anti-Stub & Anti-Mockup Gate',
      updatedAt: new Date().toISOString(),
      history: [],
    };
  }
}

function walkSourceFiles(rootDir: string, relDirs: string[]): string[] {
  const collected: string[] = [];
  const validExt = new Set(['.ts', '.tsx', '.cs', '.mjs']);

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.resolve(dir, entry.name);
      if (!full.startsWith(rootDir + path.sep)) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        if (validExt.has(ext) && !SKIP_FILES_FOR_PATTERN_SCAN.has(entry.name)) {
          collected.push(full);
        }
      }
    }
  };

  for (const rel of relDirs) {
    const target = path.resolve(rootDir, rel);
    if (!target.startsWith(rootDir + path.sep) && target !== rootDir) continue;
    if (fs.existsSync(target)) {
      const stat = fs.statSync(target);
      if (stat.isFile()) collected.push(target);
      else walk(target);
    }
  }
  return collected;
}

function readIfExists(appRoot: string, relPath: string): string | null {
  const full = path.resolve(appRoot, relPath);
  if (!full.startsWith(appRoot + path.sep)) return null;
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, 'utf-8');
}

/**
 * Executes the hardwired 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit
 * against the live workspace and (optionally) an export payload before download.
 */
export function runThreeLevelAudit(params: {
  appRoot: string;
  exportPayload?: {
    filename: string;
    content: string;
    exportType?: string;
  };
}): ThreeLevelAuditReport {
  const startedAt = Date.now();
  const appRoot = path.resolve(params.appRoot);
  const versionInfo = readVersionManifest(appRoot);

  // =========================================================================
  // LEVEL 1: Anti-Stub & Anti-Mockup Gate (Codebase + Export Payload)
  // =========================================================================
  const l1Findings: AuditFinding[] = [];
  let l1Checks = 0;

  const sourceFiles = walkSourceFiles(appRoot, ['src', 'server', 'server.ts', 'vs2026']);
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const rel = path.relative(appRoot, filePath);
    l1Checks += 1;

    for (const pat of FORBIDDEN_CODE_PATTERNS) {
      if (pat.regex.test(content)) {
        l1Findings.push({
          level: 1,
          code: pat.code,
          severity: 'error',
          target: rel,
          message: pat.desc,
        });
      }
    }

    // Disallow Math.random() inside hardware/telemetry logic (except temp file uniqueness)
    if (
      (rel.startsWith(`server${path.sep}mikrotikHardware`) ||
        rel.startsWith(`server${path.sep}snmpV3Client`) ||
        rel.includes('DashboardView') ||
        rel.includes('SnmpPollingPanel')) &&
      /\bMath\.random\s*\(/.test(content)
    ) {
      l1Findings.push({
        level: 1,
        code: 'L1_RANDOM_TELEMETRY',
        severity: 'error',
        target: rel,
        message: 'Math.random() in Hardware- oder Telemetrie-Modul unzulässig',
      });
    }
  }

  if (params.exportPayload) {
    const { filename, content } = params.exportPayload;
    l1Checks += 4;

    if (!filename || !filename.trim()) {
      l1Findings.push({
        level: 1,
        code: 'L1_EXPORT_FILENAME_EMPTY',
        severity: 'error',
        target: 'export',
        message: 'Export-Dateiname fehlt.',
      });
    }
    if (typeof content !== 'string' || content.trim().length === 0) {
      l1Findings.push({
        level: 1,
        code: 'L1_EXPORT_EMPTY',
        severity: 'error',
        target: filename || 'export',
        message: 'Export-Inhalt ist leer.',
      });
    } else {
      for (const pat of FORBIDDEN_EXPORT_PATTERNS) {
        if (pat.regex.test(content)) {
          l1Findings.push({
            level: 1,
            code: pat.code,
            severity: 'error',
            target: filename,
            message: pat.desc,
          });
        }
      }

      const lowerName = filename.toLowerCase();
      if (lowerName.endsWith('.json')) {
        try {
          JSON.parse(content);
        } catch {
          l1Findings.push({
            level: 1,
            code: 'L1_EXPORT_INVALID_JSON',
            severity: 'error',
            target: filename,
            message: 'JSON-Export ist syntaktisch ungültig.',
          });
        }
      }
      if (lowerName.endsWith('.yml') || lowerName.endsWith('.yaml')) {
        if (/^\t/m.test(content)) {
          l1Findings.push({
            level: 1,
            code: 'L1_EXPORT_YAML_TABS',
            severity: 'error',
            target: filename,
            message: 'YAML-Export enthält unzulässige Tabulator-Einrückung.',
          });
        }
      }
    }
  }

  // =========================================================================
  // LEVEL 2: Anti-Regression & Structural Invariants Gate
  // =========================================================================
  const l2Findings: AuditFinding[] = [];
  let l2Checks = 0;

  const assertContains = (
    relPath: string,
    needle: string | RegExp,
    code: string,
    description: string
  ) => {
    l2Checks += 1;
    const text = readIfExists(appRoot, relPath);
    if (text === null) {
      // Inside minimal Docker runtime image, source files under src/ or vs2026/ are intentionally absent
      if (
        (process.env.STRATAFI_DOCKER === '1' || fs.existsSync('/.dockerenv')) &&
        (relPath.startsWith('src/') || relPath.startsWith('server/') || relPath.startsWith('vs2026/') || relPath === 'server.ts')
      ) {
        return;
      }
      l2Findings.push({
        level: 2,
        code,
        severity: 'error',
        target: relPath,
        message: `Pflichtdatei fehlt: ${description}`,
      });
      return;
    }
    const ok = typeof needle === 'string' ? text.includes(needle) : needle.test(text);
    if (!ok) {
      l2Findings.push({
        level: 2,
        code,
        severity: 'error',
        target: relPath,
        message: `Regression erkannt: ${description}`,
      });
    }
  };

  // Version & monotonic iteration history check
  l2Checks += 2;
  const pkgRaw = readIfExists(appRoot, 'package.json');
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as { version?: string };
      if (pkg.version !== versionInfo.version) {
        l2Findings.push({
          level: 2,
          code: 'L2_VERSION_MISMATCH',
          severity: 'error',
          target: 'package.json',
          message: `Versions-Abweichung: package.json (${pkg.version}) != version.json (${versionInfo.version})`,
        });
      }
    } catch {
      l2Findings.push({
        level: 2,
        code: 'L2_PACKAGE_JSON_INVALID',
        severity: 'error',
        target: 'package.json',
        message: 'package.json konnte nicht geparst werden.',
      });
    }
  }

  if (
    versionInfo.history.length !== versionInfo.iteration ||
    versionInfo.history.some((entry, idx) => entry.iteration !== idx + 1)
  ) {
    l2Findings.push({
      level: 2,
      code: 'L2_ITERATION_SEQUENCE',
      severity: 'error',
      target: 'version.json',
      message: 'Iterationszählung in version.json ist nicht streng fortlaufend.',
    });
  }

  // Hardwired backend & hardware capabilities
  assertContains(
    'server/mikrotikHardware.ts',
    'discoverMndpDevices',
    'L2_REG_MNDP',
    'MNDP UDP 5678 Discovery fehlt'
  );
  assertContains(
    'server/mikrotikHardware.ts',
    '/rest/system/resource',
    'L2_REG_ROUTEROS_REST',
    'RouterOS v7 REST Hardware-Abfrage fehlt'
  );
  assertContains(
    'server/snmpV3Client.ts',
    'createV3Session',
    'L2_REG_SNMPV3',
    'SNMPv3 net-snmp UDP 161 Engine fehlt'
  );
  assertContains(
    'server/controllerDaemon.ts',
    'evaluateScheduledMaintenanceWindows',
    'L2_REG_MAINT_SCHEDULER',
    'Serverseitiger Wartungs-Scheduler fehlt'
  );
  assertContains(
    'server.ts',
    '/api/health',
    'L2_REG_HEALTH_ENDPOINT',
    'Docker /api/health Endpunkt fehlt'
  );
  assertContains(
    'server.ts',
    '/api/hardware/stream',
    'L2_REG_SSE_STREAM',
    'Live SSE Telemetrie-Stream fehlt'
  );
  assertContains(
    'server.ts',
    '/api/audit/verify-export',
    'L2_REG_AUDIT_ENDPOINT',
    '3-Level Export-Audit Endpunkt fehlt'
  );

  // Container & Portainer deployment invariants
  assertContains('Dockerfile', 'USER node', 'L2_REG_DOCKER_NONROOT', 'Dockerfile Non-Root USER node fehlt');
  assertContains('Dockerfile', 'HEALTHCHECK', 'L2_REG_DOCKER_HEALTH', 'Dockerfile HEALTHCHECK fehlt');
  assertContains(
    'portainer-stack.yml',
    'stratafi_data',
    'L2_REG_PORTAINER_VOLUME',
    'Portainer Named Volume stratafi_data fehlt'
  );
  assertContains(
    'docker-compose.yml',
    'healthcheck:',
    'L2_REG_COMPOSE_HEALTH',
    'docker-compose.yml Healthcheck fehlt'
  );

  // Core UI & VS2026 x64 invariants
  assertContains(
    'src/components/PortManagerView.tsx',
    'PortDetailPanel',
    'L2_REG_PORT_DETAIL_WIRE',
    'Port-Manager Detailansicht-Verknüpfung fehlt'
  );
  assertContains(
    'src/components/PortDetailPanel.tsx',
    'poeHistory',
    'L2_REG_PORT_DETAIL_POE',
    'Port-Detailansicht (PoE-Historie) fehlt'
  );
  assertContains(
    'src/components/FirstRunSetupWizard.tsx',
    '/api/controller/setup',
    'L2_REG_FIRST_RUN',
    'First-Run Setup Wizard fehlt'
  );
  assertContains(
    'src/components/DockerContainerPanel.tsx',
    'portainer-stack.yml',
    'L2_REG_PORTAINER_UI',
    'Portainer Stack UI fehlt'
  );
  assertContains(
    'vs2026/StrataFi.Controller/StrataFi.Controller.csproj',
    '<RuntimeIdentifier>win-x64</RuntimeIdentifier>',
    'L2_REG_VS2026_X64',
    'Visual Studio 2026 Windows x64 Target fehlt'
  );

  // Hybrid PQC, Changelog, Third-Party Notices & GitHub Build Actions invariants
  assertContains(
    'server/pqcCrypto.ts',
    'ml_kem1024',
    'L2_REG_PQC_ML_KEM',
    'NIST FIPS 203 ML-KEM-1024 Verschlüsselung fehlt'
  );
  assertContains(
    'server/pqcCrypto.ts',
    'ml_dsa87',
    'L2_REG_PQC_ML_DSA',
    'NIST FIPS 204 ML-DSA-87 Signatur-Engine fehlt'
  );
  assertContains(
    'server.ts',
    '/api/backup/encrypt',
    'L2_REG_PQC_BACKUP_API',
    'PQC-Backup-Verschlüsselungs-API fehlt'
  );
  assertContains(
    'CHANGELOG.md',
    '1.0.0',
    'L2_REG_CHANGELOG',
    'Vollständiges CHANGELOG.md seit v1.0.0 fehlt'
  );
  assertContains(
    'THIRD_PARTY_NOTICES.md',
    '@noble/post-quantum',
    'L2_REG_THIRD_PARTY',
    'THIRD_PARTY_NOTICES.md fehlt oder unvollständig'
  );
  assertContains(
    '.github/workflows/controller-docker.yml',
    'audit:3level',
    'L2_REG_ACTION_DOCKER',
    'GitHub Build Action Controller Docker fehlt'
  );
  assertContains(
    '.github/workflows/controller-windows.yml',
    'Windows-x64-SingleFile',
    'L2_REG_ACTION_WINDOWS',
    'GitHub Build Action Controller Windows x64 fehlt'
  );

  // =========================================================================
  // LEVEL 3: Hardware Security, Secret-Leak & Hardening Gate
  // =========================================================================
  const l3Findings: AuditFinding[] = [];
  let l3Checks = 0;

  const assertSecurity = (
    relPath: string,
    needle: string | RegExp,
    code: string,
    description: string
  ) => {
    l3Checks += 1;
    const text = readIfExists(appRoot, relPath);
    if (text === null) {
      if (
        (process.env.STRATAFI_DOCKER === '1' || fs.existsSync('/.dockerenv')) &&
        (relPath.startsWith('server/') || relPath === 'server.ts')
      ) {
        return;
      }
      l3Findings.push({
        level: 3,
        code,
        severity: 'error',
        target: relPath,
        message: `Sicherheits-Prüfdatei fehlt: ${description}`,
      });
      return;
    }
    const ok = typeof needle === 'string' ? text.includes(needle) : needle.test(text);
    if (!ok) {
      l3Findings.push({
        level: 3,
        code,
        severity: 'error',
        target: relPath,
        message: `Sicherheits-Gate verletzt: ${description}`,
      });
    }
  };

  assertSecurity(
    'server/mikrotikHardware.ts',
    'a === 127 || (a === 169 && b === 254)',
    'L3_SEC_IP_VALIDATION',
    'Switch-IP-Validierung gegen Loopback/Link-Local fehlt'
  );
  assertSecurity(
    'server/mikrotikHardware.ts',
    'mode: 0o600',
    'L3_SEC_CREDS_PERMS',
    'Geschützte Dateirechte 0600 für Hardware-Zugangsdaten fehlen'
  );
  assertSecurity(
    'server/controllerDaemon.ts',
    'startsWith(this.backupDir + path.sep)',
    'L3_SEC_BACKUP_CONFINEMENT',
    'Pfad-Eingrenzung für Backup-Verzeichnis fehlt'
  );
  assertSecurity(
    'portainer-stack.yml',
    'no-new-privileges:true',
    'L3_SEC_PORTAINER_HARDENING',
    'Container-Härtung no-new-privileges im Portainer Stack fehlt'
  );
  assertSecurity(
    'portainer-stack.yml',
    'cap_drop:',
    'L3_SEC_PORTAINER_CAP_DROP',
    'Capability-Entzug cap_drop im Portainer Stack fehlt'
  );
  assertSecurity(
    'server/pqcCrypto.ts',
    'chacha20-poly1305',
    'L3_SEC_PQC_AEAD_CHACHA',
    'Moderne AEAD-Cipher-Unterstützung (ChaCha20-Poly1305) fehlt'
  );
  assertSecurity(
    'server/pqcCrypto.ts',
    'mode: 0o600',
    'L3_SEC_PQC_VAULT_PERMS',
    'Geschützte Dateirechte 0600 für PQC-Schlüsseltresor fehlen'
  );
  assertSecurity(
    'server.ts',
    'LOGIN_MAX_ATTEMPTS',
    'L3_SEC_LOGIN_RATELIMIT',
    'Login Brute-Force Rate-Limiting fehlt'
  );

  if (params.exportPayload && typeof params.exportPayload.content === 'string') {
    l3Checks += FORBIDDEN_SECRET_LEAKS.length;
    for (const pat of FORBIDDEN_SECRET_LEAKS) {
      if (pat.regex.test(params.exportPayload.content)) {
        l3Findings.push({
          level: 3,
          code: pat.code,
          severity: 'error',
          target: params.exportPayload.filename,
          message: pat.desc,
        });
      }
    }
  }

  const level1: AuditLevelSummary = {
    level: 1,
    name: 'Level 1 — Anti-Stub & Anti-Mockup Gate',
    passed: l1Findings.length === 0,
    checksRun: l1Checks,
    findings: l1Findings,
  };
  const level2: AuditLevelSummary = {
    level: 2,
    name: 'Level 2 — Anti-Regression & Invarianten Gate',
    passed: l2Findings.length === 0,
    checksRun: l2Checks,
    findings: l2Findings,
  };
  const level3: AuditLevelSummary = {
    level: 3,
    name: 'Level 3 — Hardware-Sicherheit & Secret-Leak Gate',
    passed: l3Findings.length === 0,
    checksRun: l3Checks,
    findings: l3Findings,
  };

  return {
    passed: level1.passed && level2.passed && level3.passed,
    auditedAt: new Date().toISOString(),
    durationMs: Math.max(1, Date.now() - startedAt),
    version: versionInfo.version,
    iteration: versionInfo.iteration,
    exportFilename: params.exportPayload?.filename,
    levels: [level1, level2, level3],
  };
}

/**
 * Stamps verified version & 3-Level Audit pass metadata into exported files
 * in a format-safe manner (never breaking JSON, YAML, RSC, PS1, BAT, or CSV syntax).
 */
export function stampAuditedExportContent(
  filename: string,
  content: string,
  report: ThreeLevelAuditReport
): string {
  const lower = filename.toLowerCase();
  const stampLine = `StrataFi Controller v${report.version} (Iteration #${report.iteration}) | 3-Level Audit: PASS (L1/L2/L3) | ${report.auditedAt}`;

  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const stamped = {
          _stratafiExport: {
            brand: 'StrataFi Controller',
            version: report.version,
            iteration: report.iteration,
            auditStatus: 'PASS',
            auditLevels: ['L1:Anti-Stub/Mockup', 'L2:Anti-Regression', 'L3:Security/No-Secret-Leak'],
            auditedAt: report.auditedAt,
          },
          ...(parsed as Record<string, unknown>),
        };
        return JSON.stringify(stamped, null, 2);
      }
    } catch {
      return content;
    }
    return content;
  }

  if (
    lower.endsWith('.rsc') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.yaml')
  ) {
    if (content.startsWith('# StrataFi Controller v')) {
      return content;
    }
    return `# ${stampLine}\n${content}`;
  }

  if (lower.endsWith('.ps1')) {
    if (content.includes('#Requires')) {
      return content.replace(/(#Requires[^\r\n]*\r?\n)/, `$1# ${stampLine}\r\n`);
    }
    return `# ${stampLine}\r\n${content}`;
  }

  if (lower.endsWith('.bat')) {
    return `@echo off\r\n:: ${stampLine}\r\n${content.replace(/^@echo off\r?\n/i, '')}`;
  }

  return content;
}
