import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// Dynamically import the TS audit engine when run via tsx or fall back to direct checks
// For zero-dependency Node execution inside Docker builder / CI, we run the exact same 3-level checks natively.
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
const SKIP_FILES = new Set(['auditEngine.ts', 'audit-3level.mjs', 'auditedExport.ts']);

const FORBIDDEN = [
  { code: 'L1_MOCK_INITIAL_SWITCHES', re: /\bINITIAL_SWITCHES\b/ },
  { code: 'L1_MOCK_INITIAL_EVENTS', re: /\bINITIAL_EVENTS\b/ },
  { code: 'L1_MOCK_INITIAL_THROUGHPUT', re: /\bINITIAL_THROUGHPUT\b/ },
  { code: 'L1_MOCK_MODELS', re: /\bMIKROTIK_MODELS\b/ },
  { code: 'L1_DEMO_CLUSTER', re: /['"]demo-cluster['"]/ },
  { code: 'L1_SIMULATE_STORM', re: /\bsimulateStorm\b/ },
  { code: 'L1_NOT_IMPLEMENTED', re: /\bNotImplementedException\b|throw new Error\(['"]Not implemented/i },
  { code: 'L1_TODO_STUB', re: /TODO:\s*implement|FIXME:\s*mock/i },
];

const versionDoc = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'version.json'), 'utf-8'));
const pkgDoc = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'package.json'), 'utf-8'));

const failures = [];

// LEVEL 1: Anti-Stub & Anti-Mockup Scan
const files = [];
const walk = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.resolve(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (
      ['.ts', '.tsx', '.cs', '.mjs'].includes(path.extname(entry.name)) &&
      !SKIP_FILES.has(entry.name)
    ) {
      files.push(full);
    }
  }
};
walk(path.resolve(ROOT, 'src'));
walk(path.resolve(ROOT, 'server'));
walk(path.resolve(ROOT, 'vs2026'));
if (fs.existsSync(path.resolve(ROOT, 'server.ts'))) files.push(path.resolve(ROOT, 'server.ts'));

for (const f of files) {
  const txt = fs.readFileSync(f, 'utf-8');
  const rel = path.relative(ROOT, f);
  for (const pat of FORBIDDEN) {
    if (pat.re.test(txt)) {
      failures.push(`[L1] ${pat.code} in ${rel}`);
    }
  }
}

// LEVEL 2: Anti-Regression & Version Monotonicity
if (pkgDoc.version !== versionDoc.version) {
  failures.push(`[L2] package.json (${pkgDoc.version}) != version.json (${versionDoc.version})`);
}
if (
  !Array.isArray(versionDoc.history) ||
  versionDoc.history.length !== versionDoc.iteration ||
  versionDoc.history.some((h, i) => h.iteration !== i + 1)
) {
  failures.push('[L2] version.json Iterationsfolge ist nicht streng fortlaufend');
}

const requiredSnippets = [
  ['server/mikrotikHardware.ts', 'discoverMndpDevices', 'MNDP UDP 5678 Discovery'],
  ['server/mikrotikHardware.ts', '/rest/system/resource', 'RouterOS v7 REST Polling'],
  ['server/snmpV3Client.ts', 'createV3Session', 'SNMPv3 UDP 161 Engine'],
  ['server/controllerDaemon.ts', 'evaluateScheduledMaintenanceWindows', 'Wartungs-Scheduler'],
  ['server.ts', '/api/health', 'Healthcheck API'],
  ['server.ts', '/api/hardware/stream', 'SSE Telemetrie Stream'],
  ['server.ts', '/api/audit/verify-export', '3-Level Export Audit API'],
  ['Dockerfile', 'USER node', 'Docker Non-Root User'],
  ['Dockerfile', 'HEALTHCHECK', 'Docker HEALTHCHECK'],
  ['portainer-stack.yml', 'stratafi_data', 'Portainer Named Volume'],
  ['portainer-stack.yml', 'no-new-privileges:true', 'Portainer Hardening'],
  ['src/components/PortManagerView.tsx', 'PortDetailPanel', 'Port-Manager Detailansicht'],
  ['src/components/PortDetailPanel.tsx', 'poeHistory', 'Port Detail PoE Historie'],
  ['src/components/FirstRunSetupWizard.tsx', '/api/controller/setup', 'First-Run Setup Wizard'],
  ['server/pqcCrypto.ts', 'ml_kem1024', 'Hybrid PQC ML-KEM-1024'],
  ['server/pqcCrypto.ts', 'ml_dsa87', 'Hybrid PQC ML-DSA-87'],
  ['server.ts', '/api/backup/encrypt', 'PQC Backup Encrypt API'],
  ['CHANGELOG.md', '1.0.0', 'Vollständiges CHANGELOG.md'],
  ['THIRD_PARTY_NOTICES.md', '@noble/post-quantum', 'Third-Party Notices'],
  ['.github/workflows/controller-docker.yml', 'audit:3level', 'GitHub Action Controller Docker'],
  ['.github/workflows/controller-windows.yml', 'Windows-x64-SingleFile', 'GitHub Action Controller Windows x64'],
];

if (fs.existsSync(path.resolve(ROOT, 'vs2026'))) {
  requiredSnippets.push([
    'vs2026/StrataFi.Controller/StrataFi.Controller.csproj',
    '<RuntimeIdentifier>win-x64</RuntimeIdentifier>',
    'VS 2026 Windows x64',
  ]);
}

for (const [rel, needle, label] of requiredSnippets) {
  const full = path.resolve(ROOT, rel);
  if (!fs.existsSync(full) || !fs.readFileSync(full, 'utf-8').includes(needle)) {
    failures.push(`[L2] Regression: ${label} fehlt in ${rel}`);
  }
}

// LEVEL 3: Security & TypeScript Strict Compile Gate
const secSnippets = [
  ['server/mikrotikHardware.ts', 'a === 127 || (a === 169 && b === 254)', 'IP-Validierung'],
  ['server/mikrotikHardware.ts', 'mode: 0o600', 'Secret-Dateirechte 0600'],
  ['server/controllerDaemon.ts', 'startsWith(this.backupDir + path.sep)', 'Backup-Pfad-Eingrenzung'],
  ['server/pqcCrypto.ts', 'chacha20-poly1305', 'AEAD ChaCha20-Poly1305 Cipher'],
  ['server/pqcCrypto.ts', 'mode: 0o600', 'PQC-Tresor Dateirechte 0600'],
  ['server.ts', 'LOGIN_MAX_ATTEMPTS', 'Login Brute-Force Rate-Limit'],
];
for (const [rel, needle, label] of secSnippets) {
  const full = path.resolve(ROOT, rel);
  if (!fs.existsSync(full) || !fs.readFileSync(full, 'utf-8').includes(needle)) {
    failures.push(`[L3] Sicherheits-Gate verletzt: ${label} fehlt in ${rel}`);
  }
}

if (!process.argv.includes('--skip-tsc')) {
  try {
    execFileSync('npx', ['tsc', '--noEmit'], { cwd: ROOT, stdio: 'pipe' });
  } catch (err) {
    failures.push(`[L3] TypeScript Check fehlgeschlagen: ${err.stdout?.toString() || err.message}`);
  }
}

console.log('');
console.log('==================================================================');
console.log(`  StrataFi 3-Level Audit Gate · v${versionDoc.version} (Iteration #${versionDoc.iteration})`);
console.log('==================================================================');
console.log(`  Geprüfte Quelldateien: ${files.length}`);
console.log(`  Level 1 (Anti-Stub / Anti-Mockup):     ${failures.some((f) => f.startsWith('[L1]')) ? 'FAIL' : 'PASS'}`);
console.log(`  Level 2 (Anti-Regression / Version):   ${failures.some((f) => f.startsWith('[L2]')) ? 'FAIL' : 'PASS'}`);
console.log(`  Level 3 (Sicherheit / TypeScript):     ${failures.some((f) => f.startsWith('[L3]')) ? 'FAIL' : 'PASS'}`);
console.log('==================================================================');

if (failures.length > 0) {
  console.error('\nAudit fehlgeschlagen:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log('  Ergebnis: ALLE 3 AUDIT-LEVEL BESTANDEN (EXPORT FREIGEGEBEN)');
console.log('');
