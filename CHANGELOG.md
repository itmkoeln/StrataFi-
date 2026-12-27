# Changelog — StrataFi Controller

Alle nennenswerten Änderungen am **StrataFi Controller** werden fortlaufend in diesem Dokument gepflegt. Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/) und folgt streng der fortlaufenden Versions- und Iterationszählung in [`version.json`](./version.json).

---

## [1.11.0] — Iteration #12 (2026-12-27)

### Sicherheit (Post-Quantum Cryptography & Moderne Cipher)
- **Hybride PQC-Backup-Verschlüsselung (`server/pqcCrypto.ts`):** Neue Ende-zu-Ende-Verschlüsselung und -Signierung für Controller-Backups (`.stratafi.pqc.json`) mit **ML-KEM-1024 (NIST FIPS 203)** + **X25519 (RFC 7748)** über **HKDF-SHA-512**, wählbaren AEAD-Ciphern (**AES-256-GCM** oder **ChaCha20-Poly1305**), optionaler portabler Recovery-Passphrase via **scrypt (`N=32768, r=8, p=1`)** sowie **ML-DSA-87 (NIST FIPS 204)** Post-Quantum-Signatur.
- **PQC-gehärteter Login & Sitzungen:** Gehärtetes Passwort-Hashing (`scrypt` mit `N=32768`, 32-Byte Salt, `crypto.timingSafeEqual`), **ML-DSA-87** signierte Sitzungstoken (`stratafi-pqc1.*`), Brute-Force-Rate-Limiting auf `/api/auth/login` sowie neuer Sperr-/Anmeldedialog (`LoginModal`).
- **Serverseitiger PQC-Schlüsseltresor:** Automatische Generierung und Speicherung der hybriden Identitätsschlüssel in `data/stratafi-pqc-keys.json` mit Dateirechten `0600`.

### Hinzugefügt
- **Vollständiges `CHANGELOG.md`** mit sämtlichen Iterationen seit Projektbeginn (`v1.0.0` bis `v1.11.0`).
- **Vollständige `THIRD_PARTY_NOTICES.md`** mit allen real installierten npm-, .NET-10-, Node.js- und Alpine-Drittanbieter-Komponenten inkl. Versionen und Lizenzen.
- **GitHub-Repository-Verknüpfung & CI/CD-Build-Planung:**
  - `.github/workflows/controller-docker.yml` — Build Action für **Controller Docker & Portainer** (3-Level Audit Gate + Multi-Arch `linux/amd64` & `linux/arm64` nach GHCR + Portainer-Stack-Artefakt).
  - `.github/workflows/controller-windows.yml` — Build Action für **Controller Windows x64** (3-Level Audit Gate + React/Vite Build + .NET 10 Single-File `win-x64` `.exe` + SHA-256 Prüfsummen + ZIP-Release inkl. Changelog & Third-Party Notices).
  - Interaktive Repository-Verknüpfung, Workflow-Vorschau, Changelog- und Third-Party-Ansicht im Controller-Bereich.

---

## [1.10.0] — Iteration #11

### Hinzugefügt
- **3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit Gate** (`server/auditEngine.ts`, `scripts/audit-3level.mjs`, `src/utils/auditedExport.ts`):
  - **Level 1:** Prüft Codebasis und Export-Nutzdaten auf Stubs, Mockups, Simulationen und fehlerhafte Serialisierungen.
  - **Level 2:** Prüft Kern-Invarianten (MNDP, RouterOS REST, SNMPv3, Wartungs-Scheduler, Portainer Stack, Non-Root Docker, VS 2026 x64, Port-Detailansicht) sowie die monotone Versionszählung.
  - **Level 3:** Prüft IP-Validierung, Pfad-Eingrenzung, Dateirechte (`0600`), Container-Härtung, TypeScript-Typprüfung und blockiert geleakte Zugangsdaten in Exporten.
- **Zentrale Versionsverwaltung (`version.json`) & `npm run version:bump`:** Rückwirkende Erfassung aller Iterationen seit `v1.0.0` mit automatischer Synchronisierung nach `package.json`, `.csproj`, Sidebar und Export-Metadaten.

---

## [1.9.0] — Iteration #10

### Hinzugefügt
- **Docker-Portainer Stack (`portainer-stack.yml`):** Produktionsfertiger Stack mit persistentem Named Volume (`stratafi_data:/app/data`), automatischer JSON-Log-Rotation, Non-Root-Härtung (`cap_drop: ALL`, `no-new-privileges`) und `/api/health`-Healthcheck.
- **Portainer Stack Generator in der Web-Oberfläche:** Umschaltbar zwischen Web-Editor (GHCR/Image) und Git-Repository sowie Host- und Bridge-Netzwerkmodus.
- **Multi-Arch GHCR-Build-Workflow** für automatische Container-Images.

---

## [1.8.0] — Iteration #9

### Hinzugefügt
- **Hardwired Docker Container (`Dockerfile`, `docker-compose.yml`, `.dockerignore`):** Multi-Stage-Build auf `node:22-alpine` mit esbuild-Server-Bundle (`dist-server/server.mjs`), Non-Root `USER node`, `VOLUME /app/data`, `HEALTHCHECK` und sauberem `SIGTERM`/`SIGINT`-Shutdown.
- **Echte SNMPv3 UDP 161 Engine (`server/snmpV3Client.ts`):** Live-Abfrage von IF-MIB 64-Bit HC-Zählern via `net-snmp` (`authPriv`, SHA256/SHA512 + AES128/AES256) mit serverseitiger Schlüsselablage (`0600`).
- **Hardwired Hintergrund-Daemon (`server/controllerDaemon.ts`):** Serverseitiges Dauer-Polling, Live-Streaming per Server-Sent Events (`/api/hardware/stream`) und 30-Sekunden-Wartungsfenster-Scheduler mit automatischen Pre-Reboot-Backups in `data/backups/`.

---

## [1.7.0] — Iteration #8

### Hinzugefügt
- **GitHub-Bereitstellung:** Vollständige `.gitignore` (schließt `data/`, `.env*`, `bin/`, `obj/`, `*.backup`, `*.rsc` aus), `.gitattributes` (LF/CRLF-Normalisierung für Linux & Windows) sowie ausführliche Projektdokumentation (`README.md`, `vs2026/README.md`).

---

## [1.6.0] — Iteration #7

### Geändert & Entfernt
- **Vollständige Entfernung sämtlicher Mockups, Demo-Daten und Simulationen:** `INITIAL_SWITCHES`, `INITIAL_EVENTS`, `INITIAL_THROUGHPUT`, `MIKROTIK_MODELS`, `demo-cluster` und `simulateStorm` restlos entfernt.
- **100 % direkte Hardware-Anbindung:** Live-Scan per **MNDP (UDP 5678)** und vollständige Steuerung/Telemetrie per **RouterOS v7 REST API** (`server/mikrotikHardware.ts` und C# `MikroTikHardwareService.cs` / `MikroTikDiscoveryService.cs`) inkl. strenger IPv4-Validierung gegen Loopback- und Link-Local-Adressen.

---

## [1.5.0] — Iteration #6

### Hinzugefügt
- **Dedizierte Windows x64 Unterstützung:** Explizite `win-x64` RuntimeIdentifier-, `x64` PlatformTarget-Konfiguration und `Windows-x64-SingleFile.pubxml` Publish-Profil für eine eigenständige 64-Bit Windows-`.exe`.

---

## [1.4.0] — Iteration #5

### Hinzugefügt
- **Natives Visual Studio 2026 Projekt (`/vs2026/`):** `.NET 10` / `C# 14` Lösung (`StrataFi.Controller.slnx` & `.sln`) mit nativem Windows System-Tray (`TrayApplicationContext.cs`), eingebettetem Kestrel-Webserver (`Program.cs`), atomarem Cluster-Speicher und lokalem Auth-Service.

---

## [1.3.0] — Iteration #4

### Hinzugefügt
- **First-Run Setup Wizard (`FirstRunSetupWizard.tsx`):** Geführte 5-Schritte-Ersteinrichtung für Controller-Identität, lokales Administrator-Konto (serverseitiger `scrypt`-Hash in `data/stratafi-auth.json`), Standort-Parameter, RouterOS-Zugangsdaten und erste Switch-Erkennung.

---

## [1.2.0] — Iteration #3

### Hinzugefügt
- **Branding „StrataFi Controller“ & Self-Hosted Windows Controller:** Eigenständiges Express-Backend (`server.ts`) mit atomarer JSON-Persistenz (`data/stratafi-cluster.json`), LAN-URL-Erkennung sowie Windows-Starter-Skripten (`StrataFi-Tray.ps1`, `StrataFi-Start.bat`, `Install-StrataFi-Autostart.ps1`).

---

## [1.1.0] — Iteration #2

### Hinzugefügt
- **Port-Manager Detailansicht (`PortDetailPanel.tsx`):** Klickbare Port-Detailansicht mit erweiterten Rx/Tx-Paketstatistiken (kpps, Broadcast/Multicast, FCS/Drops), PoE-Verbrauchshistorie (Watt, Spannung, Strom) sowie direkter Port-Steuerung.

---

## [1.0.0] — Iteration #1

### Hinzugefügt
- **Basis-Release StrataFi MikroTik Switch-Cluster-Controller:** Dashboard mit Backbone-Durchsatz-Telemetrie, Topologie-Ansicht, MikroTik Switch-Inventar, Port-Manager mit interaktiven Rack-Frontplatten, VLANs & Port-Profile, RouterOS-v7-Konfigurationsgenerator (`.rsc`), Wartungsfenster-Planer, SNMPv3-Übersicht und Ereignisprotokoll.
