# StrataFi Controller

**StrataFi Controller** ist ein selbst hostbarer MikroTik Switch-Cluster-Controller (inspiriert von Ubiquiti UniFi / TP-Link Omada) für **Windows x64** und **Node.js**. Alle Funktionen sind direkt an echte MikroTik-Hardware über die **RouterOS v7 REST API** sowie **MNDP Layer-2-Erkennung (UDP 5678)** angebunden.

## Funktionsumfang

- **Live Hardware-Erkennung & Adoption:** Automatischer MNDP-Broadcast-Scan (UDP 5678) im lokalen LAN sowie direkte IPv4-Adoption per RouterOS v7 REST API (`www-ssl` / `www`).
- **Hardwired Hintergrund-Daemon & SNMPv3 (UDP 161):** Server-seitiges Dauer-Polling per RouterOS v7 REST API und nativem SNMPv3 (`authPriv`, IF-MIB 64-Bit HC-Counter) mit Live-Streaming per Server-Sent Events (`/api/hardware/stream`) – läuft im Container unabhängig von offenen Browser-Tabs.
- **Automatisierter Wartungs-Scheduler:** Server-seitige 30-Sekunden-Zeitsteuerung prüft geplante Wartungsfenster in der konfigurierten Zeitzone, legt echte Pre-Reboot-Backups (`/system/backup/save` + `.rsc` in `data/backups/`) an und führt Rolling- oder Parallel-Upgrades direkt auf der Hardware aus.
- **Port- & VLAN-Manager:** Interaktive Rack-Frontplatten, Port-Detailansicht mit Live-Paketstatistiken und PoE-Verbrauchshistorie, Hardware-Zähler-Reset, PoE Power-Cycle, Massen-Konfiguration und Port-Profile.
- **First-Run Setup Wizard:** Geführte 5-Schritte-Ersteinrichtung inklusive lokalem Administrator-Konto (scrypt/PBKDF2), Standort-Parametern, serverseitiger RouterOS-Zugangsdaten und MNDP-Scan.
- **Drei Laufzeit-Optionen:**
  1. **Docker Container (`Dockerfile` + `docker-compose.yml`)** — gehärteter Multi-Stage-Alpine-Container (Non-Root `node`, `HEALTHCHECK`, persistentes `/app/data`-Volume, `network_mode: host` für MNDP/SNMPv3/REST).
  2. **Node.js + Express (`server.ts`)** inkl. Windows-Tray- und Autostart-Skripten (`/windows/`).
  3. **Visual Studio 2026 (.NET 10 / C# 14 / Windows x64)** native Windows-System-Tray-App mit eingebettetem Kestrel-Webserver (`/vs2026/`).

---

## Schnellstart (Docker Container — Empfohlen für 24/7-Betrieb)

Voraussetzung: **Docker Engine** mit **Docker Compose v2**

```bash
git clone <DEINE-GITHUB-REPO-URL>
cd stratafi-controller
docker compose up -d --build
```

- Web-Oberfläche: **`http://localhost:3000`** bzw. **`http://<Server-IP>:3000`**
- Container-Healthcheck: **`GET /api/health`**
- Persistente Daten (Cluster-Konfiguration, Admin-Hash, RouterOS/SNMPv3-Zugangsdaten und archivierte Pre-Reboot-`.rsc`-Backups): lokal gemountet unter **`./data`** → **`/app/data`**
- Hinweis für **Docker Desktop (Windows / macOS)**: Standardmäßig nutzt `docker-compose.yml` `network_mode: host` für Layer-2 MNDP-Broadcasts (UDP 5678). Falls Docker Desktop ohne Host-Networking betrieben wird, in `docker-compose.yml` einfach `network_mode: host` auskommentieren und `ports: ["3000:3000"]` aktivieren.

### Portainer Stack (Empfohlen für Docker-Hosts mit Portainer)

Im Repository liegt ein fertiger **Portainer Stack** (`portainer-stack.yml`) mit persistentem Named Volume (`stratafi_data:/app/data`), automatischer Log-Rotation, Non-Root-Härtung und Healthcheck:

1. **Per Git-Repository in Portainer (empfohlen):**
   - In Portainer: **Stacks → Add stack → Repository** wählen
   - Repository-URL eintragen und als **Compose path** `portainer-stack.yml` angeben
   - Optional unter **Environment variables** `STRATAFI_PORT` (Standard `3000`) und `TZ` (Standard `Europe/Berlin`) setzen und auf **Deploy the stack** klicken
2. **Per Portainer Web-Editor + GHCR-Image:**
   - Der enthaltene GitHub-Workflow (`.github/workflows/controller-docker.yml`) baut bei jedem Push auf `main` oder Versions-Tag `v*` automatisch Multi-Arch-Images (`linux/amd64`, `linux/arm64`) in die GitHub Container Registry (`ghcr.io/<github-user>/stratafi-controller:latest`) und erzeugt fertige Portainer-Stack-Artifacts.
   - Der zweite GitHub-Workflow (`.github/workflows/controller-windows.yml`) baut auf `windows-latest` die signierbare Windows x64 Single-File `.exe` (.NET 10 / VS 2026) inkl. SHA-256-Prüfsummen und GitHub Release.
   - Im Controller unter **Windows / Docker Controller → GitHub Repository & Build Actions** lässt sich das eigene GitHub-Repository dauerhaft verknüpfen; der Portainer Stack Generator übernimmt das GHCR-Image automatisch.

---

## Voraussetzungen auf den MikroTik Switchen (RouterOS v7)

Auf jedem zu verwaltenden MikroTik Switch muss die RouterOS v7 REST API aktiviert sein:

```rsc
/ip service set www-ssl disabled=no port=443
/user group add name=stratafi policy=read,write,api,rest-api,reboot,policy,test
/user add name=stratafi-admin group=stratafi password="DEIN-SICHERES-PASSWORT"
```

Für echtes SNMPv3-Polling (UDP 161, IF-MIB 64-Bit HC-Counter) und Layer-2-MNDP-Erkennung:

```rsc
/snmp set enabled=yes
/snmp community add name=stratafi-snmpv3-ro security=private authentication-protocol=SHA256 encryption-protocol=AES authentication-password="AUTH-PASSWORT" encryption-password="PRIV-PASSWORT"
/ip neighbor discovery-settings set discover-interface-list=all protocol=cdp,lldp,mndp
```

---

## Schnellstart (Node.js — Windows / Linux / macOS)

Voraussetzung: **Node.js 22 LTS**

```bash
git clone <DEINE-GITHUB-REPO-URL>
cd stratafi-controller
npm install
npm run build
```

Entwicklungsserver starten:

```bash
npm run dev
```

Produktionsbetrieb starten:

```bash
NODE_ENV=production npm start
```

Die Oberfläche ist anschließend lokal unter **`http://localhost:3000`** sowie über die LAN-IP des Hosts erreichbar.

### Windows-Starter (ohne Visual Studio)
Im Ordner `/windows/` liegen fertige Skripte für den Dauerbetrieb auf Windows 10/11 oder Windows Server:
- `windows/StrataFi-Start.bat` — Doppelklick-Starter
- `windows/StrataFi-Tray.ps1` — Lautloser Start im Windows System-Tray
- `windows/Install-StrataFi-Autostart.ps1` — Windows-Autostart & optionale Firewall-Regel

---

## Schnellstart (Visual Studio 2026 · Windows x64 · .NET 10)

Voraussetzungen: **Windows 10/11 oder Windows Server (x64)**, **Visual Studio 2026 (v18)**, **.NET 10 SDK (x64)** und **Node.js 22 LTS**.

1. Web-Oberfläche einmalig bauen:
   ```powershell
   npm install
   npm run build
   ```
2. `vs2026\StrataFi.Controller.slnx` (oder `StrataFi.Controller.sln`) in **Visual Studio 2026** öffnen und Plattform **x64** wählen.
3. Mit **F5** starten — das **StrataFi**-Symbol erscheint im Windows System-Tray und startet den lokalen Webserver auf Port `3000`.

### Eigenständige Windows x64 Single-File `.exe` erstellen
```powershell
dotnet publish vs2026\StrataFi.Controller\StrataFi.Controller.csproj -c Release -p:PublishProfile=Windows-x64-SingleFile
```

Weitere Details zum nativen Windows-Projekt stehen in [`vs2026/README.md`](vs2026/README.md).

---

## 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit & Versionierung

- **Automatisches Export-Audit (Level 1–3):** Jeder Export (`.rsc`, `.json`, `.csv`, `.yml`, `.ps1`, `.bat`, Backups, Docker-Builds und GHCR-Workflows) durchläuft automatisch das 3-Level Audit Gate:
  1. **Level 1 (Anti-Stub & Anti-Mockup):** Blockiert Mockup-Daten, Simulationen, unimplementierte Stubs, korrupte Serialisierungen und ungültiges JSON/YAML.
  2. **Level 2 (Anti-Regression & Version):** Prüft alle Kern-Invarianten (MNDP, RouterOS REST, SNMPv3, Wartungs-Scheduler, Portainer Stack, Non-Root Docker, VS 2026 x64) sowie die fortlaufende Versionszählung in `version.json`.
  3. **Level 3 (Sicherheit & Secret-Leak):** Prüft IP-Validierung, Pfad-Eingrenzung, Dateirechte (`0600`), Container-Härtung, TypeScript-Typprüfung und blockiert geleakte Zugangsdaten in Exporten.
- **Lokal / CI ausführen:** `npm run audit:3level`
- **Version & Iteration hochzählen:** `npm run version:bump -- "Beschreibung der neuen Iteration"` (aktualisiert `version.json`, `package.json` und `StrataFi.Controller.csproj` synchron).

---

## Post-Quantum-Sicherheit (Login & Backups), Changelog & Third-Party Notices

- **Hybrid PQC Backups (`.pqc.json`):** Schlüsselaustausch über **NIST FIPS 203 `ML-KEM-1024`** + **RFC 7748 `X25519`** + **`HKDF-SHA-512`**, wählbarer AEAD-Cipher (**`AES-256-GCM`** oder **`ChaCha20-Poly1305`**), optionaler portabler **`scrypt (N=32768)`** Recovery-Passphrase-Slot sowie Manipulationsschutz über **NIST FIPS 204 `ML-DSA-87`** Signaturen.
- **Gehärteter Administrator-Login:** Passwort-Hashing per **`scrypt (N=32768, r=8, p=1)`** mit 32-Byte-Salt und konstantem Zeitvergleich (`timingSafeEqual`), IP-basiertes Brute-Force-Rate-Limiting (5 Versuche / 10 Min.) sowie **`ML-DSA-87`** Post-Quantum-signierte Sitzungstoken.
- **Dokumentation & Compliance:**
  - Vollständige Änderungshistorie seit `v1.0.0`: [`CHANGELOG.md`](CHANGELOG.md)
  - Sämtliche Open-Source-Lizenzen & Krypto-Standards: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)

---

## Konfiguration & Sicherheit

- Kopiere `.env.example` bei Bedarf nach `.env`, um `STRATAFI_PORT` oder `STRATAFI_HOST` anzupassen.
- Alle Laufzeitdaten (Cluster-Zustand, lokale Admin-Hashes, PQC-Schlüsseltresor `stratafi-pqc-keys.json` im Modus `0600` und RouterOS-Zugangsdaten) werden ausschließlich lokal im Ordner `data/` auf dem Controller-Host gespeichert.
- Der Ordner `data/` sowie `.env*` sind über `.gitignore` vollständig von Git ausgeschlossen, damit niemals lokale Passwörter, PQC-Privatschlüssel oder Switch-Zugangsdaten ins Repository gelangen.
