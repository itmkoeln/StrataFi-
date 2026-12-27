import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const VERSION_FILE = path.resolve(ROOT, 'version.json');
const PACKAGE_FILE = path.resolve(ROOT, 'package.json');
const CSPROJ_FILE = path.resolve(
  ROOT,
  'vs2026',
  'StrataFi.Controller',
  'StrataFi.Controller.csproj'
);

const args = process.argv.slice(2);
let bumpType = 'minor';
const summaryParts = [];

for (const arg of args) {
  if (arg === '--major') bumpType = 'major';
  else if (arg === '--minor') bumpType = 'minor';
  else if (arg === '--patch') bumpType = 'patch';
  else summaryParts.push(arg);
}

const summary =
  summaryParts.join(' ').trim() || 'Iterative Weiterentwicklung und Härtung';

const versionDoc = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf-8'));
const [major, minor, patch] = String(versionDoc.version)
  .split('.')
  .map((n) => Number(n) || 0);

let nextVersion = `${major}.${minor + 1}.0`;
if (bumpType === 'major') nextVersion = `${major + 1}.0.0`;
if (bumpType === 'patch') nextVersion = `${major}.${minor}.${patch + 1}`;

const nextIteration = Number(versionDoc.iteration || versionDoc.history?.length || 0) + 1;

versionDoc.version = nextVersion;
versionDoc.iteration = nextIteration;
versionDoc.updatedAt = new Date().toISOString();
if (!Array.isArray(versionDoc.history)) versionDoc.history = [];
versionDoc.history.push({
  iteration: nextIteration,
  version: nextVersion,
  summary,
});

fs.writeFileSync(VERSION_FILE, `${JSON.stringify(versionDoc, null, 2)}\n`, 'utf-8');

const pkg = JSON.parse(fs.readFileSync(PACKAGE_FILE, 'utf-8'));
pkg.version = nextVersion;
fs.writeFileSync(PACKAGE_FILE, `${JSON.stringify(pkg, null, 2)}\n`, 'utf-8');

if (fs.existsSync(CSPROJ_FILE)) {
  const csproj = fs.readFileSync(CSPROJ_FILE, 'utf-8');
  const updatedCsproj = csproj.replace(
    /<Version>[^<]+<\/Version>/,
    `<Version>${nextVersion}</Version>`
  );
  fs.writeFileSync(CSPROJ_FILE, updatedCsproj, 'utf-8');
}

console.log(
  `[StrataFi Version] Hochgezählt auf v${nextVersion} (Iteration #${nextIteration}): ${summary}`
);
