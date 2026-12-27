#Requires -Version 5.1
<#
  StrataFi Controller — Windows Autostart & Firewall Installer
  Registriert den StrataFi Controller als automatische Windows-Aufgabe beim Anmelden
  und gibt optional den konfigurierten TCP-Port in der Windows-Defender-Firewall frei.
#>

param(
    [int]$Port = 3000,
    [string]$BindHost = "0.0.0.0",
    [switch]$OpenFirewall,
    [switch]$Uninstall
)

$TaskName = "StrataFi-MikroTik-Controller"
$RuleName = "StrataFi Controller Web UI (TCP $Port)"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TrayScript = Join-Path $PSScriptRoot "StrataFi-Tray.ps1"

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
    Write-Host "StrataFi Autostart und Firewall-Regel wurden entfernt." -ForegroundColor Yellow
    exit 0
}

Write-Host "Richte StrataFi Controller Autostart ein (Port $Port, Host $BindHost)..." -ForegroundColor Cyan

$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-WindowStyle Hidden -ExecutionPolicy Bypass -File `"$TrayScript`" -Port $Port -BindHost $BindHost -NoBrowser" `
    -WorkingDirectory $ProjectRoot

$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description "StrataFi Self-Hosted MikroTik Switch Cluster Controller" `
    -Force | Out-Null

Write-Host "[OK] Windows-Autostart Aufgabe '$TaskName' eingerichtet." -ForegroundColor Green

if ($OpenFirewall -and $BindHost -eq "0.0.0.0") {
    try {
        New-NetFirewallRule `
            -DisplayName $RuleName `
            -Direction Inbound `
            -Protocol TCP `
            -LocalPort $Port `
            -Action Allow `
            -Profile Private,Domain `
            -ErrorAction Stop | Out-Null
        Write-Host "[OK] Windows-Firewall Regel fuer Port $Port (Privat/Domaene) erstellt." -ForegroundColor Green
    } catch {
        Write-Host "[HINWEIS] Fuer die Firewall-Regel bitte PowerShell als Administrator ausfuehren." -ForegroundColor Yellow
    }
}

Write-Host "Starte StrataFi Controller jetzt im System-Tray..." -ForegroundColor Cyan
Start-ScheduledTask -TaskName $TaskName
