#Requires -Version 5.1
<#
  StrataFi Controller — Windows System-Tray Launcher
  Startet den lokalen StrataFi Web-Controller im Hintergrund (aehnlich UniFi / Omada Controller)
  und stellt ein Tray-Icon mit Schnellmenue neben der Windows-Uhr bereit.
#>

param(
    [int]$Port = 3000,
    [string]$BindHost = "0.0.0.0",
    [switch]$NoBrowser
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LocalUrl = "http://localhost:$Port"

# Ermittle primaere LAN-IP fuer Zugriff im lokalen Netzwerk
$LanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.InterfaceAlias -notmatch "Loopback|vEthernet" -and $_.IPAddress -notlike "169.254.*" } |
    Select-Object -First 1 -ExpandProperty IPAddress)
$LanUrl = if ($LanIp) { "http://${LanIp}:$Port" } else { $LocalUrl }

# Build sicherstellen
if (-not (Test-Path (Join-Path $ProjectRoot "node_modules"))) {
    Start-Process -FilePath "npm.cmd" -ArgumentList "install" -WorkingDirectory $ProjectRoot -Wait
}
if (-not (Test-Path (Join-Path $ProjectRoot "dist\index.html"))) {
    Start-Process -FilePath "npm.cmd" -ArgumentList "run build" -WorkingDirectory $ProjectRoot -Wait
}

$script:ServerProcess = $null

function Start-StrataFiServer {
    if ($script:ServerProcess -and -not $script:ServerProcess.HasExited) {
        return
    }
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
        try {
            taskkill /PID $script:ServerProcess.Id /T /F | Out-Null
        } catch {}
    }
    $script:ServerProcess = $null
}

Start-StrataFiServer

if (-not $NoBrowser) {
    Start-Sleep -Seconds 2
    Start-Process $LocalUrl
}

# Tray-Icon im StrataFi-Blau erzeugen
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

$itemOpen = $menu.Items.Add("Web-Oberflaeche oeffnen ($LocalUrl)")
$itemOpen.Add_Click({ Start-Process $LocalUrl })

$itemCopyLan = $menu.Items.Add("LAN-Adresse kopieren ($LanUrl)")
$itemCopyLan.Add_Click({
    [System.Windows.Forms.Clipboard]::SetText($LanUrl)
    $notifyIcon.ShowBalloonTip(2000, "StrataFi Controller", "LAN-Adresse kopiert: $LanUrl", [System.Windows.Forms.ToolTipIcon]::Info)
})

$itemData = $menu.Items.Add("Datenordner oeffnen (data)")
$itemData.Add_Click({
    $dataDir = Join-Path $ProjectRoot "data"
    if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir | Out-Null }
    Start-Process explorer.exe $dataDir
})

$menu.Items.Add("-") | Out-Null

$itemRestart = $menu.Items.Add("Controller neu starten")
$itemRestart.Add_Click({
    Stop-StrataFiServer
    Start-StrataFiServer
    $notifyIcon.ShowBalloonTip(2500, "StrataFi Controller", "Lokaler Controller wurde neu gestartet.", [System.Drawing.ToolTipIcon]::Info)
})

$itemExit = $menu.Items.Add("Beenden")
$itemExit.Add_Click({
    Stop-StrataFiServer
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

$notifyIcon.ContextMenuStrip = $menu
$notifyIcon.Add_DoubleClick({ Start-Process $LocalUrl })

$notifyIcon.ShowBalloonTip(
    3500,
    "StrataFi Controller aktiv",
    "Lokale Webapp erreichbar unter $LocalUrl (LAN: $LanUrl)",
    [System.Windows.Forms.ToolTipIcon]::Info
)

[System.Windows.Forms.Application]::Run()
