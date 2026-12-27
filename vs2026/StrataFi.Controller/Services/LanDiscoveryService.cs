using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace StrataFi.Controller.Services;

public static class LanDiscoveryService
{
    public static IReadOnlyList<string> GetLocalLanUrls(int port)
    {
        var urls = new List<string> { $"http://localhost:{port}" };

        try
        {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up)
                    continue;
                if (nic.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel)
                    continue;

                var ipProps = nic.GetIPProperties();
                foreach (var unicast in ipProps.UnicastAddresses)
                {
                    if (unicast.Address.AddressFamily != AddressFamily.InterNetwork)
                        continue;

                    var ipText = unicast.Address.ToString();
                    if (ipText.StartsWith("169.254.", StringComparison.Ordinal))
                        continue;

                    var candidate = $"http://{ipText}:{port}";
                    if (!urls.Contains(candidate, StringComparer.OrdinalIgnoreCase))
                    {
                        urls.Add(candidate);
                    }
                }
            }
        }
        catch
        {
            // Fallback auf localhost bei eingeschränkter Netzwerkabfrage
        }

        return urls;
    }
}
