using System.Buffers.Binary;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;

namespace StrataFi.Controller.Services;

public sealed record DiscoveredMikroTikDevice(
    string Mac,
    string Ip,
    string Identity,
    string Board,
    string Version,
    string Platform,
    string? InterfaceName,
    uint? UptimeSeconds,
    string DiscoveredAt);

public sealed record MndpDiscoveryResult(
    IReadOnlyList<DiscoveredMikroTikDevice> Devices,
    long ScannedMs,
    int InterfaceCount,
    int PacketCount);

public static class MikroTikDiscoveryService
{
    private const int MndpPort = 5678;

    public static async Task<MndpDiscoveryResult> DiscoverAsync(int timeoutMs = 1800, CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();
        var found = new Dictionary<string, DiscoveredMikroTikDevice>(StringComparer.OrdinalIgnoreCase);
        var packetCount = 0;

        var ifaceCount = NetworkInterface.GetAllNetworkInterfaces()
            .Count(n => n.OperationalStatus == OperationalStatus.Up
                && n.NetworkInterfaceType is not NetworkInterfaceType.Loopback and not NetworkInterfaceType.Tunnel);

        using var udp = new UdpClient(AddressFamily.InterNetwork);
        udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
        udp.EnableBroadcast = true;
        udp.Client.Bind(new IPEndPoint(IPAddress.Any, 0));

        try
        {
            var probe = new byte[] { 0x00, 0x00, 0x00, 0x00 };
            await udp.SendAsync(probe, probe.Length, new IPEndPoint(IPAddress.Broadcast, MndpPort));
        }
        catch
        {
            // Broadcast ggf. durch lokale Windows-Firewall eingeschränkt
        }

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(Math.Clamp(timeoutMs, 400, 4000));

        while (!timeoutCts.IsCancellationRequested)
        {
            try
            {
                var received = await udp.ReceiveAsync(timeoutCts.Token);
                packetCount++;
                var parsed = ParseMndpPacket(received.Buffer, received.RemoteEndPoint.Address.ToString());
                if (parsed is not null)
                {
                    var key = parsed.Mac != "00:00:00:00:00:00" ? parsed.Mac : parsed.Ip;
                    found[key] = parsed;
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                break;
            }
        }

        sw.Stop();
        return new MndpDiscoveryResult(found.Values.ToList(), sw.ElapsedMilliseconds, ifaceCount, packetCount);
    }

    private static DiscoveredMikroTikDevice? ParseMndpPacket(ReadOnlySpan<byte> buffer, string remoteIp)
    {
        if (buffer.Length < 8)
            return null;

        var offset = 4; // 4-Byte MNDP Header überspringen
        var mac = string.Empty;
        var identity = string.Empty;
        var version = string.Empty;
        var platform = string.Empty;
        var board = string.Empty;
        string? interfaceName = null;
        var ip = remoteIp;
        uint? uptimeSeconds = null;

        while (offset + 4 <= buffer.Length)
        {
            var tlvType = BinaryPrimitives.ReadUInt16BigEndian(buffer.Slice(offset, 2));
            var tlvLen = BinaryPrimitives.ReadUInt16BigEndian(buffer.Slice(offset + 2, 2));
            offset += 4;
            if (offset + tlvLen > buffer.Length)
                break;

            var value = buffer.Slice(offset, tlvLen);
            offset += tlvLen;

            switch (tlvType)
            {
                case 0x0001 when value.Length == 6:
                    mac = string.Join(':', value.ToArray().Select(b => b.ToString("X2")));
                    break;
                case 0x0005:
                    identity = Encoding.UTF8.GetString(value).Trim('\0', ' ');
                    break;
                case 0x0007:
                    version = Encoding.UTF8.GetString(value).Trim('\0', ' ');
                    break;
                case 0x0008:
                    platform = Encoding.UTF8.GetString(value).Trim('\0', ' ');
                    break;
                case 0x000A when value.Length == 4:
                    uptimeSeconds = BinaryPrimitives.ReadUInt32LittleEndian(value);
                    break;
                case 0x000C:
                    board = Encoding.UTF8.GetString(value).Trim('\0', ' ');
                    break;
                case 0x0010:
                    interfaceName = Encoding.UTF8.GetString(value).Trim('\0', ' ');
                    break;
                case 0x0011 when value.Length == 4:
                    ip = $"{value[0]}.{value[1]}.{value[2]}.{value[3]}";
                    break;
            }
        }

        if (string.IsNullOrWhiteSpace(mac) && string.IsNullOrWhiteSpace(identity) && string.IsNullOrWhiteSpace(board))
            return null;

        return new DiscoveredMikroTikDevice(
            Mac: string.IsNullOrWhiteSpace(mac) ? "00:00:00:00:00:00" : mac,
            Ip: ip,
            Identity: string.IsNullOrWhiteSpace(identity) ? (string.IsNullOrWhiteSpace(board) ? ip : board) : identity,
            Board: string.IsNullOrWhiteSpace(board) ? "MikroTik" : board,
            Version: string.IsNullOrWhiteSpace(version) ? "RouterOS" : version,
            Platform: string.IsNullOrWhiteSpace(platform) ? "MikroTik" : platform,
            InterfaceName: interfaceName,
            UptimeSeconds: uptimeSeconds,
            DiscoveredAt: DateTime.UtcNow.ToString("O"));
    }
}
