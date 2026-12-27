export interface WindowsControllerOptions {
  port: number;
  bindHost: '0.0.0.0' | '127.0.0.1';
  autoOpenBrowser: boolean;
  openFirewall: boolean;
}

export function sanitizeWindowsPort(port: number): number {
  const n = Math.floor(Number(port));
  if (!Number.isFinite(n) || n < 1024 || n > 65535) return 3000;
  return n;
}

export function buildWindowsBatchLauncher(opts: WindowsControllerOptions): string {
  const port = sanitizeWindowsPort(opts.port);
  const host = opts.bindHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
  const browserLine = opts.autoOpenBrowser
    ? `start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:${port}"`
    : 'rem Browser-Autostart deaktiviert';

  return `@echo off
setlocal enabledelayedexpansion
title StrataFi Controller — Self-Hosted MikroTik Cluster

cd /d "%~dp0"
if exist "windows\\StrataFi-Start.bat" cd /d "%~dp0"
if not exist "package.json" if exist "..\\package.json" cd /d "%~dp0\\.."

set STRATAFI_PORT=${port}
set STRATAFI_HOST=${host}
set NODE_ENV=production

echo ============================================================
echo   StrataFi Controller fuer Windows
echo   Lokale Web-Oberflaeche: http://localhost:${port}
echo   Netzwerk-Bindung:       ${host}
echo ============================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [FEHLER] Node.js 22+ wurde nicht gefunden.
    echo Bitte installieren Sie Node.js LTS von https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [1/3] Installiere Abhaengigkeiten...
    call npm install
)

if not exist "dist\\index.html" (
    echo [2/3] Erstelle Produktions-Build der Web-Oberflaeche...
    call npm run build
)

echo [3/3] Starte lokalen StrataFi Controller auf Port ${port}...
${browserLine}
npx tsx server.ts
pause
`;
}

export function buildWindowsTrayScript(opts: WindowsControllerOptions): string {
  const port = sanitizeWindowsPort(opts.port);
  const host = opts.bindHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
  const noBrowserFlag = opts.autoOpenBrowser ? '$false' : '$true';

  return `#Requires -Version 5.1
# StrataFi Controller — Windows System-Tray Launcher (Port ${port}, Bind ${host})
param(
    [int]$Port = ${port},
    [string]$BindHost = "${host}",
    [bool]$SkipBrowser = ${noBrowserFlag}
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ProjectRoot = if (Test-Path (Join-Path $PSScriptRoot "package.json")) { $PSScriptRoot } else { Split-Path -Parent $PSScriptRoot }
$LocalUrl = "http://localhost:$Port"

$LanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.InterfaceAlias -notmatch "Loopback|vEthernet" -and $_.IPAddress -notlike "169.254.*" } |
    Select-Object -First 1 -ExpandProperty IPAddress)
$LanUrl = if ($LanIp -and $BindHost -eq "0.0.0.0") { "http://\${LanIp}:$Port" } else { $LocalUrl }

if (-not (Test-Path (Join-Path $ProjectRoot "node_modules"))) {
    Start-Process -FilePath "npm.cmd" -ArgumentList "install" -WorkingDirectory $ProjectRoot -Wait
}
if (-not (Test-Path (Join-Path $ProjectRoot "dist\\index.html"))) {
    Start-Process -FilePath "npm.cmd" -ArgumentList "run build" -WorkingDirectory $ProjectRoot -Wait
}

$script:ServerProcess = $null

function Start-StrataFiServer {
    if ($script:ServerProcess -and -not $script:ServerProcess.HasExited) { return }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "npx.cmd"
    $psi.Arguments = "tsx server.ts"
    $psi.WorkingDirectory = $ProjectRoot
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.EnvironmentVariables["NODE_ENV"] = "production"
    $psi.EnvironmentVariables["STRATAFI_PORT"] = "$Port"
    $psi.EnvironmentVariables["STRATAFI_HOST"] = "$BindHost"
    $script:ServerProcess = [System.Diagnostics.Process]::Start($psi)
}

function Stop-StrataFiServer {
    if ($script:ServerProcess -and -not $script:ServerProcess.HasExited) {
        try { taskkill /PID $script:ServerProcess.Id /T /F | Out-Null } catch {}
    }
    $script:ServerProcess = $null
}

Start-StrataFiServer
if (-not $SkipBrowser) {
    Start-Sleep -Seconds 2
    Start-Process $LocalUrl
}

$bmp = New-Object System.Drawing.Bitmap 32, 32
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(0, 111, 255))
$g.FillEllipse($brush, 2, 2, 28, 28)
$font = New-Object System.Drawing.Font("Segoe UI", 14, [System.Drawing.FontStyle]::Bold)
$g.DrawString("S", $font, [System.Drawing.Brushes]::White, 7, 3)
$g.Dispose()
$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())

$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = $icon
$notifyIcon.Text = "StrataFi Controller ($LocalUrl)"
$notifyIcon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add("Web-Oberflaeche oeffnen ($LocalUrl)").Add_Click({ Start-Process $LocalUrl })
$menu.Items.Add("LAN-Adresse kopieren ($LanUrl)").Add_Click({
    [System.Windows.Forms.Clipboard]::SetText($LanUrl)
    $notifyIcon.ShowBalloonTip(2000, "StrataFi Controller", "Kopiert: $LanUrl", [System.Windows.Forms.ToolTipIcon]::Info)
})
$menu.Items.Add("-") | Out-Null
$menu.Items.Add("Controller neu starten").Add_Click({
    Stop-StrataFiServer
    Start-StrataFiServer
})
$menu.Items.Add("Beenden").Add_Click({
    Stop-StrataFiServer
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

$notifyIcon.ContextMenuStrip = $menu
$notifyIcon.Add_DoubleClick({ Start-Process $LocalUrl })
$notifyIcon.ShowBalloonTip(3000, "StrataFi Controller aktiv", "Erreichbar unter $LocalUrl", [System.Windows.Forms.ToolTipIcon]::Info)
[System.Windows.Forms.Application]::Run()
`;
}

export function buildWindowsAutostartScript(opts: WindowsControllerOptions): string {
  const port = sanitizeWindowsPort(opts.port);
  const host = opts.bindHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
  const firewallBlock =
    opts.openFirewall && host === '0.0.0.0'
      ? `New-NetFirewallRule -DisplayName "StrataFi Controller Web UI (TCP ${port})" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow -Profile Private,Domain -ErrorAction SilentlyContinue | Out-Null
Write-Host "[OK] Firewall-Regel fuer TCP Port ${port} (Privat/Domaene) aktiv." -ForegroundColor Green`
      : `# Keine Firewall-Freigabe erforderlich (Bind: ${host})`;

  return `#Requires -Version 5.1
# StrataFi Controller — Windows Autostart Installer
$TaskName = "StrataFi-MikroTik-Controller"
$ProjectRoot = if (Test-Path (Join-Path $PSScriptRoot "package.json")) { $PSScriptRoot } else { Split-Path -Parent $PSScriptRoot }
$TrayScript = Join-Path $ProjectRoot "windows\\StrataFi-Tray.ps1"

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-WindowStyle Hidden -ExecutionPolicy Bypass -File \`"$TrayScript\`" -Port ${port} -BindHost ${host} -SkipBrowser:\$true" -WorkingDirectory $ProjectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "StrataFi Self-Hosted MikroTik Controller" -Force | Out-Null
${firewallBlock}
Start-ScheduledTask -TaskName $TaskName
Write-Host "[OK] StrataFi Controller laeuft auf http://localhost:${port}" -ForegroundColor Green
`;
}
