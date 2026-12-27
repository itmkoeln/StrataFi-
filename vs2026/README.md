# StrataFi Controller — Visual Studio 2026 (.NET 10 · Windows x64) Projekt

Dieses Verzeichnis enthält das vollständige **Visual Studio 2026** C#/.NET 10 Projekt für den selbst hostbaren **StrataFi Controller** für **Windows x64 (`win-x64`)**.

Es kombiniert einen eingebetteten **ASP.NET Core Kestrel Webserver** (liefert die StrataFi Web-Oberfläche sowie alle `/api/*`-Endpunkte lokal im LAN aus) mit einer nativen **Windows x64 System-Tray-Anwendung** (WinForms `NotifyIcon` neben der Windows-Uhr — ohne Konsolenfenster, ähnlich Ubiquiti UniFi / TP-Link Omada Controller).

## Voraussetzungen
- **Windows 10 / Windows 11 (x64)** oder **Windows Server 2022/2025 (x64)**
- **Visual Studio 2026** (v18.x) mit Workload **„ASP.NET und Webentwicklung“** + **„.NET-Desktopentwicklung“**
- **.NET 10 SDK (x64)** (`net10.0-windows`, `win-x64`)
- **Node.js 22 LTS (x64)** (einmalig für `npm install && npm run build` der Web-Oberfläche)

## Schnellstart in Visual Studio 2026
1. Einmalig im Projekt-Stammverzeichnis die Web-Abhängigkeiten installieren:
   ```powershell
   npm install
   npm run build
   ```
2. `vs2026\StrataFi.Controller.slnx` (oder `StrataFi.Controller.sln`) in **Visual Studio 2026** öffnen und Plattform **x64** wählen.
3. **F5** drücken (Profil `StrataFi Controller (Tray + Web)`).
4. Das blaue **S**-Symbol erscheint im Windows System-Tray und öffnet automatisch `http://localhost:3000`.

## Eigenständige Windows x64 `StrataFi.Controller.exe` veröffentlichen
In Visual Studio 2026 Rechtsklick auf `StrataFi.Controller` → **Veröffentlichen** → Profil **`Windows-x64-SingleFile.pubxml`** wählen — oder per CLI:
```powershell
dotnet publish vs2026\StrataFi.Controller\StrataFi.Controller.csproj -c Release -p:PublishProfile=Windows-x64-SingleFile
```

## Projektstruktur
- `StrataFi.Controller.slnx` / `.sln` — Visual Studio 2026 Solution
- `StrataFi.Controller/StrataFi.Controller.csproj` — .NET 10 Hybrid-Projekt (ASP.NET Core + WinForms + automatischer `dist/` -> `wwwroot/` Sync)
- `StrataFi.Controller/Program.cs` — Single-Instance-Start, Kestrel-Webserver, REST API (`/api/controller/*`, `/api/cluster/state`, `/api/hardware/*`) & SPA-Auslieferung
- `StrataFi.Controller/TrayApplicationContext.cs` — Natives Windows System-Tray-Icon, Kontextmenü, LAN-URL-Kopieren & Windows-Autostart (HKCU)
- `StrataFi.Controller/Services/ClusterStateStore.cs` — Atomare, verzeichnisgebundene JSON-Speicherung in `data/stratafi-cluster.json`
- `StrataFi.Controller/Services/LocalAuthService.cs` — Lokale PBKDF2-SHA512 Passwort-Sicherung (`data/stratafi-auth.json`)
- `StrataFi.Controller/Services/LanDiscoveryService.cs` — Automatische Ermittlung aller erreichbaren IPv4-LAN-Adressen
- `StrataFi.Controller/Services/MikroTikDiscoveryService.cs` — Echte MNDP Layer-2-Erkennung über UDP 5678
- `StrataFi.Controller/Services/MikroTikHardwareService.cs` — Live RouterOS v7 REST API Client (Polling, Ports, VLANs, PoE, Storm-Control, Reboot & Firmware-Update)
