using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace StrataFi.Controller;

public sealed class TrayApplicationContext : ApplicationContext
{
    private const string RegistryRunPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RegistryValueName = "StrataFiController";

    private readonly NotifyIcon _trayIcon;
    private readonly Icon _customIcon;
    private readonly IntPtr _iconHandle;
    private readonly int _port;
    private readonly string _dataDirectory;
    private readonly IReadOnlyList<string> _localUrls;
    private readonly Func<Task> _shutdownServerAsync;
    private readonly ToolStripMenuItem _autostartItem;

    public TrayApplicationContext(
        int port,
        string dataDirectory,
        IReadOnlyList<string> localUrls,
        bool autoOpenBrowser,
        Func<Task> shutdownServerAsync)
    {
        _port = port;
        _dataDirectory = dataDirectory;
        _localUrls = localUrls;
        _shutdownServerAsync = shutdownServerAsync;

        (_customIcon, _iconHandle) = CreateStrataFiIcon();

        var primaryUrl = $"http://localhost:{_port}";
        var lanUrl = _localUrls.FirstOrDefault(u => !u.Contains("localhost", StringComparison.OrdinalIgnoreCase)) ?? primaryUrl;

        var menu = new ContextMenuStrip();

        var headerItem = new ToolStripMenuItem($"StrataFi Controller (x64) — Port {_port}")
        {
            Enabled = false,
            Font = new Font("Segoe UI", 9f, FontStyle.Bold),
        };
        menu.Items.Add(headerItem);
        menu.Items.Add(new ToolStripSeparator());

        var openUiItem = new ToolStripMenuItem("StrataFi Web-Oberfläche öffnen");
        openUiItem.Click += (_, _) => OpenLocalUrl(primaryUrl);
        menu.Items.Add(openUiItem);

        var copyUrlItem = new ToolStripMenuItem($"LAN-Adresse kopieren ({lanUrl})");
        copyUrlItem.Click += (_, _) =>
        {
            try
            {
                Clipboard.SetText(lanUrl);
                _trayIcon.ShowBalloonTip(2000, "StrataFi Controller", $"Adresse kopiert: {lanUrl}", ToolTipIcon.Info);
            }
            catch
            {
                // Zwischenablage ggf. kurzzeitig gesperrt
            }
        };
        menu.Items.Add(copyUrlItem);

        var openDataItem = new ToolStripMenuItem("Datenordner öffnen (data)");
        openDataItem.Click += (_, _) => OpenDataFolder();
        menu.Items.Add(openDataItem);

        menu.Items.Add(new ToolStripSeparator());

        _autostartItem = new ToolStripMenuItem("Mit Windows starten (Autostart)")
        {
            Checked = IsAutostartEnabled(),
            CheckOnClick = true,
        };
        _autostartItem.Click += (_, _) => ToggleAutostart(_autostartItem.Checked);
        menu.Items.Add(_autostartItem);

        menu.Items.Add(new ToolStripSeparator());

        var exitItem = new ToolStripMenuItem("StrataFi Controller beenden");
        exitItem.Click += async (_, _) => await ExitControllerAsync();
        menu.Items.Add(exitItem);

        _trayIcon = new NotifyIcon
        {
            Icon = _customIcon,
            Text = $"StrataFi Controller (x64) — Port {_port}",
            ContextMenuStrip = menu,
            Visible = true,
        };
        _trayIcon.DoubleClick += (_, _) => OpenLocalUrl(primaryUrl);

        _trayIcon.ShowBalloonTip(
            3000,
            "StrataFi Controller aktiv",
            $"Lokal erreichbar unter {primaryUrl}",
            ToolTipIcon.Info);

        if (autoOpenBrowser)
        {
            OpenLocalUrl(primaryUrl);
        }
    }

    private static void OpenLocalUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = uri.ToString(),
                UseShellExecute = true,
            });
        }
        catch
        {
            // Browser konnte nicht gestartet werden
        }
    }

    private void OpenDataFolder()
    {
        try
        {
            Directory.CreateDirectory(_dataDirectory);
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{_dataDirectory}\"",
                UseShellExecute = false,
            });
        }
        catch
        {
            // Explorer-Start fehlgeschlagen
        }
    }

    private static bool IsAutostartEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RegistryRunPath, writable: false);
            return key?.GetValue(RegistryValueName) is string value && !string.IsNullOrWhiteSpace(value);
        }
        catch
        {
            return false;
        }
    }

    private void ToggleAutostart(bool enable)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RegistryRunPath, writable: true)
                ?? Registry.CurrentUser.CreateSubKey(RegistryRunPath);

            if (enable)
            {
                var exePath = Environment.ProcessPath;
                if (!string.IsNullOrWhiteSpace(exePath))
                {
                    key.SetValue(RegistryValueName, $"\"{exePath}\"");
                }
            }
            else
            {
                key.DeleteValue(RegistryValueName, throwOnMissingValue: false);
            }
        }
        catch
        {
            _autostartItem.Checked = IsAutostartEnabled();
        }
    }

    private async Task ExitControllerAsync()
    {
        _trayIcon.Visible = false;
        try
        {
            await _shutdownServerAsync();
        }
        catch
        {
            // Ignorieren beim Beenden
        }
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            _customIcon.Dispose();
            if (_iconHandle != IntPtr.Zero)
            {
                DestroyIcon(_iconHandle);
            }
        }
        base.Dispose(disposing);
    }

    private static (Icon Icon, IntPtr Handle) CreateStrataFiIcon()
    {
        using var bmp = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var bgBrush = new SolidBrush(Color.FromArgb(0, 111, 255));
            g.FillRectangle(bgBrush, 2, 2, 28, 28);

            using var font = new Font("Segoe UI", 17f, FontStyle.Bold, GraphicsUnit.Pixel);
            using var sf = new StringFormat
            {
                Alignment = StringAlignment.Center,
                LineAlignment = StringAlignment.Center,
            };
            g.DrawString("S", font, Brushes.White, new RectangleF(0, 1, 32, 32), sf);
        }

        var hIcon = bmp.GetHicon();
        return (Icon.FromHandle(hIcon), hIcon);
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);
}
