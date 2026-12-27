using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace StrataFi.Controller.Services;

public sealed record SwitchConnectionTarget(
    string Ip,
    string Protocol,
    int Port,
    string Username,
    string Password,
    bool VerifyTls);

public sealed class MikroTikHardwareService
{
    private static readonly Regex UptimePartRegex = new(@"(\d+)([wdhms])", RegexOptions.Compiled);

    private readonly ClusterStateStore _store;
    private readonly string _credsFilePath;
    private readonly SemaphoreSlim _credsLock = new(1, 1);
    private readonly ConcurrentDictionary<string, CounterSnapshot> _counterSnapshots = new(StringComparer.Ordinal);

    public MikroTikHardwareService(ClusterStateStore store)
    {
        _store = store;
        _credsFilePath = _store.EnsureConfinedPath("stratafi-hardware-creds.json");
    }

    public static (bool Ok, string? Error) ValidateSwitchIp(string? ip)
    {
        if (string.IsNullOrWhiteSpace(ip) || !IPAddress.TryParse(ip.Trim(), out var parsed)
            || parsed.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork)
        {
            return (false, "Ungültige IPv4-Adresse für MikroTik Switch.");
        }

        var b = parsed.GetAddressBytes();
        if (b[0] == 0 || b[0] == 127 || (b[0] == 169 && b[1] == 254) || b[0] >= 224)
        {
            return (false, "Loopback-, Link-Local- oder reservierte Zieladressen sind nicht zulässig.");
        }

        return (true, null);
    }

    public async Task<object> GetCredentialsSummaryAsync(CancellationToken ct = default)
    {
        var creds = await ReadCredentialsAsync(ct);
        return new
        {
            defaultConfigured = !string.IsNullOrEmpty(creds.DefaultPassword),
            defaultUsername = creds.DefaultUsername,
            switchIdsWithOverrides = creds.PerSwitch.Keys.ToArray(),
        };
    }

    public async Task<bool> HasDefaultCredentialsAsync(CancellationToken ct = default)
    {
        var creds = await ReadCredentialsAsync(ct);
        return !string.IsNullOrEmpty(creds.DefaultPassword);
    }

    public async Task SaveCredentialsAsync(
        string? switchId,
        string? username,
        string? password,
        string? protocol,
        int? port,
        bool? verifyTls,
        CancellationToken ct = default)
    {
        await _credsLock.WaitAsync(ct);
        try
        {
            var creds = ReadCredentialsUnlocked();
            if (!string.IsNullOrWhiteSpace(switchId))
            {
                creds.PerSwitch.TryGetValue(switchId, out var existing);
                creds.PerSwitch[switchId] = new StoredSwitchCreds(
                    Username: !string.IsNullOrWhiteSpace(username) ? username.Trim() : existing?.Username,
                    Password: !string.IsNullOrEmpty(password) ? password : existing?.Password,
                    Protocol: protocol is "http" or "https" ? protocol : existing?.Protocol,
                    Port: port is >= 1 and <= 65535 ? port : existing?.Port,
                    VerifyTls: verifyTls ?? existing?.VerifyTls);
            }
            else
            {
                if (!string.IsNullOrWhiteSpace(username))
                    creds.DefaultUsername = username.Trim();
                if (!string.IsNullOrEmpty(password))
                    creds.DefaultPassword = password;
            }

            WriteCredentialsUnlocked(creds);
        }
        finally
        {
            _credsLock.Release();
        }
    }

    public async Task<SwitchConnectionTarget> ResolveTargetAsync(
        JsonObject sw,
        JsonObject? apiConfig,
        CancellationToken ct = default)
    {
        var creds = await ReadCredentialsAsync(ct);
        var switchId = sw["id"]?.GetValue<string>() ?? string.Empty;
        creds.PerSwitch.TryGetValue(switchId, out var ov);

        var ip = sw["ip"]?.GetValue<string>() ?? string.Empty;
        var protocol = ov?.Protocol
            ?? sw["apiProtocol"]?.GetValue<string>()
            ?? apiConfig?["protocol"]?.GetValue<string>()
            ?? "https";
        var port = ov?.Port
            ?? GetInt(sw["apiPort"], 0);
        if (port <= 0)
            port = GetInt(apiConfig?["port"], protocol == "https" ? 443 : 80);

        var username = ov?.Username
            ?? sw["apiUsername"]?.GetValue<string>()
            ?? apiConfig?["username"]?.GetValue<string>()
            ?? creds.DefaultUsername;
        var password = ov?.Password ?? creds.DefaultPassword;
        var verifyTls = ov?.VerifyTls ?? GetBool(apiConfig?["verifyTls"], false);

        return new SwitchConnectionTarget(ip, protocol == "http" ? "http" : "https", port, username, password, verifyTls);
    }

    public async Task<JsonNode?> RestRequestAsync(
        SwitchConnectionTarget target,
        HttpMethod method,
        string restPath,
        object? payload = null,
        int timeoutMs = 5000,
        CancellationToken ct = default)
    {
        var (ok, err) = ValidateSwitchIp(target.Ip);
        if (!ok)
            throw new InvalidOperationException(err);
        if (!restPath.StartsWith("/rest/", StringComparison.Ordinal))
            throw new InvalidOperationException("Ungültiger RouterOS REST-Pfad.");
        if (target.Port is < 1 or > 65535)
            throw new InvalidOperationException("Ungültiger RouterOS API-Port.");

        using var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromMilliseconds(timeoutMs),
            SslOptions = new System.Net.Security.SslClientAuthenticationOptions
            {
                RemoteCertificateValidationCallback = (_, _, _, sslErrors) =>
                    !target.VerifyTls || sslErrors == System.Net.Security.SslPolicyErrors.None,
            },
        };

        using var client = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromMilliseconds(timeoutMs),
        };

        var uri = new Uri($"{target.Protocol}://{target.Ip}:{target.Port}{restPath}");
        using var req = new HttpRequestMessage(method, uri);
        var basic = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{target.Username}:{target.Password}"));
        req.Headers.Authorization = new AuthenticationHeaderValue("Basic", basic);
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        if (payload is not null)
        {
            var json = payload is JsonNode node ? node.ToJsonString() : JsonSerializer.Serialize(payload);
            req.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        using var res = await client.SendAsync(req, ct);
        var text = await res.Content.ReadAsStringAsync(ct);

        if ((int)res.StatusCode is >= 300 and < 400)
            throw new InvalidOperationException($"Weiterleitung (HTTP {(int)res.StatusCode}) von {target.Ip} wurde abgelehnt.");
        if (res.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            throw new InvalidOperationException($"Authentifizierung fehlgeschlagen (HTTP {(int)res.StatusCode}) — bitte RouterOS Zugangsdaten prüfen.");
        if (!res.IsSuccessStatusCode)
            throw new InvalidOperationException($"RouterOS REST Fehler (HTTP {(int)res.StatusCode}): {text[..Math.Min(text.Length, 180)]}");

        if (string.IsNullOrWhiteSpace(text))
            return null;

        return JsonNode.Parse(text);
    }

    public async Task<(JsonObject SwitchObj, JsonObject SnmpMetrics, long PollDurationMs)> ProbeAndPollAsync(
        SwitchConnectionTarget target,
        JsonObject? existingSwitch,
        string siteId,
        string? role,
        string? locationRack,
        string? uplinkSwitchId,
        JsonObject? snmpConfig,
        CancellationToken ct = default)
    {
        var swTimer = Stopwatch.StartNew();

        var identityObj = (await RestRequestAsync(target, HttpMethod.Get, "/rest/system/identity", null, 5000, ct)) as JsonObject
            ?? new JsonObject();
        var resourceObj = (await RestRequestAsync(target, HttpMethod.Get, "/rest/system/resource", null, 5000, ct)) as JsonObject
            ?? new JsonObject();

        var routerboardObj = await SafeGetObjectAsync(target, "/rest/system/routerboard", ct);
        var healthArr = await SafeGetArrayAsync(target, "/rest/system/health", ct);
        var ethArr = await SafeGetArrayAsync(target, "/rest/interface/ethernet", ct);
        var ifaceArr = await SafeGetArrayAsync(target, "/rest/interface", ct);
        var poeArr = await SafeGetArrayAsync(target, "/rest/interface/ethernet/poe", ct);
        var bridgeArr = await SafeGetArrayAsync(target, "/rest/interface/bridge", ct);
        var bridgePortArr = await SafeGetArrayAsync(target, "/rest/interface/bridge/port", ct);
        var bridgeVlanArr = await SafeGetArrayAsync(target, "/rest/interface/bridge/vlan", ct);
        var bridgeHostArr = await SafeGetArrayAsync(target, "/rest/interface/bridge/host", ct);
        var updateObj = await SafeGetObjectAsync(target, "/rest/system/package/update", ct);

        swTimer.Stop();
        var pollDurationMs = Math.Max(1, swTimer.ElapsedMilliseconds);
        var timeLabel = DateTime.Now.ToString("HH:mm:ss", CultureInfo.InvariantCulture);

        var identityName = GetStr(identityObj["name"]) ?? GetStr(existingSwitch?["name"]) ?? $"MikroTik-{target.Ip}";
        var model = GetStr(routerboardObj["model"]) ?? GetStr(resourceObj["board-name"]) ?? GetStr(existingSwitch?["model"]) ?? "MikroTik RouterOS";
        var serial = GetStr(routerboardObj["serial-number"]) ?? GetStr(existingSwitch?["serial"]) ?? "—";
        var firmware = (GetStr(resourceObj["version"]) ?? "7.x").Split(' ')[0];
        var latestFirmware = (GetStr(updateObj["latest-version"]) ?? firmware).Split(' ')[0];

        var uptimeSeconds = ParseRouterOsUptime(GetStr(resourceObj["uptime"]));
        var cpuLoad = GetInt(resourceObj["cpu-load"], 0);
        var totalMem = GetLong(resourceObj["total-memory"], 0);
        var freeMem = GetLong(resourceObj["free-memory"], 0);
        var ramUsedPct = totalMem > 0 ? (int)Math.Round((double)(totalMem - freeMem) / totalMem * 100.0) : 0;

        var tempC = 0;
        var fanRpm = 0;
        foreach (var item in healthArr.OfType<JsonObject>())
        {
            var hName = (GetStr(item["name"]) ?? string.Empty).ToLowerInvariant();
            var val = (int)Math.Round(GetDouble(item["value"], 0));
            if (hName.Contains("temp", StringComparison.Ordinal) && val > tempC) tempC = val;
            if (hName.Contains("fan", StringComparison.Ordinal) && hName.Contains("speed", StringComparison.Ordinal) && val > fanRpm) fanRpm = val;
        }

        var primaryBridge = bridgeArr.OfType<JsonObject>().FirstOrDefault();
        var bridgeName = GetStr(primaryBridge?["name"]) ?? "bridge";
        var prioHex = (GetStr(primaryBridge?["priority"]) ?? "0x8000").Replace("0x", "", StringComparison.OrdinalIgnoreCase);
        var rstpPriority = int.TryParse(prioHex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var parsedPrio) ? parsedPrio : 32768;

        var bpByName = bridgePortArr.OfType<JsonObject>()
            .Where(o => GetStr(o["interface"]) is not null)
            .GroupBy(o => GetStr(o["interface"])!)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);

        var ifaceByName = ifaceArr.OfType<JsonObject>()
            .Where(o => GetStr(o["name"]) is not null)
            .GroupBy(o => GetStr(o["name"])!)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);

        var poeByName = poeArr.OfType<JsonObject>()
            .Where(o => GetStr(o["name"]) is not null)
            .GroupBy(o => GetStr(o["name"])!)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);

        var poeMonByName = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        if (poeByName.Count > 0)
        {
            try
            {
                var monRes = await RestRequestAsync(
                    target,
                    HttpMethod.Post,
                    "/rest/interface/ethernet/poe/monitor",
                    new { numbers = string.Join(',', poeByName.Keys), once = true },
                    4000,
                    ct);
                if (monRes is JsonArray monArr)
                {
                    foreach (var m in monArr.OfType<JsonObject>())
                    {
                        var pName = GetStr(m["name"]);
                        if (pName is not null) poeMonByName[pName] = m;
                    }
                }
            }
            catch
            {
                // Optional
            }
        }

        var taggedByIface = new Dictionary<string, HashSet<int>>(StringComparer.Ordinal);
        foreach (var bv in bridgeVlanArr.OfType<JsonObject>())
        {
            var vids = ParseVlanList(GetStr(bv["vlan-ids"]));
            var tagged = (GetStr(bv["tagged"]) ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            foreach (var ifn in tagged)
            {
                if (!taggedByIface.TryGetValue(ifn, out var set))
                {
                    set = new HashSet<int>();
                    taggedByIface[ifn] = set;
                }
                foreach (var v in vids) set.Add(v);
            }
        }

        var clientsByPort = new Dictionary<string, int>(StringComparer.Ordinal);
        var totalLearnedMacs = 0;
        foreach (var host in bridgeHostArr.OfType<JsonObject>())
        {
            if (GetBool(host["local"], false)) continue;
            totalLearnedMacs++;
            var onIf = GetStr(host["on-interface"]);
            if (onIf is not null)
                clientsByPort[onIf] = clientsByPort.GetValueOrDefault(onIf) + 1;
        }

        var switchId = GetStr(existingSwitch?["id"]) ?? $"sw-{target.Ip.Replace('.', '-')}-{DateTimeOffset.UtcNow.ToUnixTimeSeconds() % 10000}";
        _counterSnapshots.TryGetValue(switchId, out var prevSnap);
        var elapsedSec = prevSnap is not null ? Math.Max(0.5, (DateTimeOffset.UtcNow - prevSnap.Timestamp).TotalSeconds) : 0;
        var nextPortsSnap = new Dictionary<string, PortCounters>(StringComparer.Ordinal);

        var primaryMac = GetStr(existingSwitch?["mac"]) ?? "00:00:00:00:00:00";
        double sumRxBps = 0, sumTxBps = 0;
        int sumBcPps = 0, sumMcPps = 0, sumErrMin = 0, sumDiscMin = 0, sumTotalPps = 0;
        string? stormPort = null;
        var maxPortBcPps = 0;

        var existingPorts = (existingSwitch?["ports"] as JsonArray)?.OfType<JsonObject>()
            .Where(p => GetStr(p["name"]) is not null)
            .GroupBy(p => GetStr(p["name"])!)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal)
            ?? new Dictionary<string, JsonObject>(StringComparer.Ordinal);

        var portsArray = new JsonArray();
        var ethIndex = 0;
        foreach (var eth in ethArr.OfType<JsonObject>())
        {
            ethIndex++;
            var name = GetStr(eth["name"]) ?? $"ether{ethIndex}";
            if (ethIndex == 1 && GetStr(eth["mac-address"]) is string macVal) primaryMac = macVal;

            existingPorts.TryGetValue(name, out var prevPort);
            ifaceByName.TryGetValue(name, out var ifc);
            bpByName.TryGetValue(name, out var bp);
            poeByName.TryGetValue(name, out var poe);
            poeMonByName.TryGetValue(name, out var poeMon);

            var media = name.StartsWith("qsfp", StringComparison.OrdinalIgnoreCase)
                ? "qsfp+"
                : name.StartsWith("sfp", StringComparison.OrdinalIgnoreCase) ? "sfp+" : "rj45";
            var maxSpeed = media == "qsfp+" ? "40G" : media == "sfp+" ? "10G" : "1G";
            var enabled = !GetBool(eth["disabled"], false);
            var linkUp = enabled && (GetBool(eth["running"], false) || GetBool(ifc?["running"], false));
            var speed = NormalizeSpeed(GetStr(eth["speed"]), linkUp, maxSpeed);

            var rxBytes = GetLong(eth["rx-bytes"] ?? ifc?["rx-byte"], 0);
            var txBytes = GetLong(eth["tx-bytes"] ?? ifc?["tx-byte"], 0);
            var rxPackets = GetLong(eth["rx-packet"] ?? ifc?["rx-packet"], 0);
            var txPackets = GetLong(eth["tx-packet"] ?? ifc?["tx-packet"], 0);
            var rxBc = GetLong(eth["rx-broadcast"], 0);
            var txBc = GetLong(eth["tx-broadcast"], 0);
            var rxMc = GetLong(eth["rx-multicast"], 0);
            var txMc = GetLong(eth["tx-multicast"], 0);
            var rxFcs = GetLong(eth["rx-fcs-error"] ?? ifc?["rx-error"], 0);
            var rxDrops = GetLong(eth["rx-drop"] ?? ifc?["rx-drop"], 0);
            var txDrops = GetLong(eth["tx-drop"] ?? ifc?["tx-drop"], 0);
            var rxPause = GetLong(eth["rx-pause"], 0);

            nextPortsSnap[name] = new PortCounters(rxBytes, txBytes, rxPackets, txPackets, rxBc, rxMc, rxFcs + rxDrops, txDrops);

            double rxBps = 0, txBps = 0;
            int rxPps = 0, txPps = 0;

            if (prevSnap is not null && elapsedSec > 0 && prevSnap.Ports.TryGetValue(name, out var p0))
            {
                rxBps = Math.Max(0, rxBytes - p0.RxBytes) / elapsedSec;
                txBps = Math.Max(0, txBytes - p0.TxBytes) / elapsedSec;
                rxPps = (int)Math.Round(Math.Max(0, rxPackets - p0.RxPackets) / elapsedSec);
                txPps = (int)Math.Round(Math.Max(0, txPackets - p0.TxPackets) / elapsedSec);
                var bcPps = (int)Math.Round(Math.Max(0, rxBc - p0.RxBroadcast) / elapsedSec);
                var mcPps = (int)Math.Round(Math.Max(0, rxMc - p0.RxMulticast) / elapsedSec);
                var errMin = (int)Math.Round(Math.Max(0, (rxFcs + rxDrops) - p0.RxErrors) / elapsedSec * 60.0);
                var discMin = (int)Math.Round(Math.Max(0, txDrops - p0.TxDrops) / elapsedSec * 60.0);

                if (bcPps > maxPortBcPps)
                {
                    maxPortBcPps = bcPps;
                    stormPort = name;
                }

                sumRxBps += rxBps;
                sumTxBps += txBps;
                sumBcPps += bcPps;
                sumMcPps += mcPps;
                sumErrMin += errMin;
                sumDiscMin += discMin;
                sumTotalPps += rxPps + txPps;
            }

            var poeCapable = poe is not null;
            var rawPoeMode = GetStr(poe?["poe-out"]) ?? "off";
            var poeMode = rawPoeMode is "auto-on" or "forced-on" ? rawPoeMode : "off";
            var poeWatts = poeMon is not null ? Math.Round(GetDouble(poeMon["poe-out-power"], 0), 1) : 0;
            var poeVoltage = poeMon is not null ? Math.Round(GetDouble(poeMon["poe-out-voltage"], 0), 1) : 0;
            var poeCurrentMa = poeMon is not null ? (int)Math.Round(GetDouble(poeMon["poe-out-current"], 0)) : 0;

            var taggedArr = new JsonArray();
            if (taggedByIface.TryGetValue(name, out var tSet))
            {
                foreach (var v in tSet.Order()) taggedArr.Add(v);
            }

            var packetHistory = CloneTrimmedHistory(prevPort?["packetHistory"] as JsonArray, 23);
            packetHistory.Add(new JsonObject
            {
                ["label"] = timeLabel,
                ["rxKpps"] = Math.Round(rxPps / 1000.0, 3),
                ["txKpps"] = Math.Round(txPps / 1000.0, 3),
            });

            var poeHistory = CloneTrimmedHistory(prevPort?["poeHistory"] as JsonArray, 23);
            poeHistory.Add(new JsonObject
            {
                ["label"] = timeLabel,
                ["watts"] = poeWatts,
            });

            var learnedHere = clientsByPort.GetValueOrDefault(name);

            portsArray.Add(new JsonObject
            {
                ["id"] = $"{switchId}-{name}",
                ["index"] = ethIndex,
                ["name"] = name,
                ["label"] = GetStr(eth["comment"]) ?? GetStr(prevPort?["label"]) ?? string.Empty,
                ["media"] = media,
                ["enabled"] = enabled,
                ["linkUp"] = linkUp,
                ["speed"] = speed,
                ["maxSpeed"] = maxSpeed,
                ["poeCapable"] = poeCapable,
                ["poeMode"] = poeMode,
                ["poeWatts"] = poeWatts,
                ["nativeVlan"] = bp is not null ? GetInt(bp["pvid"], 1) : 1,
                ["taggedVlans"] = taggedArr,
                ["stpEdge"] = bp is not null ? string.Equals(GetStr(bp["edge"]), "yes", StringComparison.OrdinalIgnoreCase) : media == "rj45",
                ["isolation"] = bp is not null && !string.IsNullOrWhiteSpace(GetStr(bp["horizon"])) && !string.Equals(GetStr(bp["horizon"]), "none", StringComparison.OrdinalIgnoreCase),
                ["rxMbps"] = Math.Round(rxBps * 8.0 / 1_000_000.0, 2),
                ["txMbps"] = Math.Round(txBps * 8.0 / 1_000_000.0, 2),
                ["connectedDevice"] = learnedHere > 0 ? $"{learnedHere} MAC-Einträge" : GetStr(prevPort?["connectedDevice"]),
                ["rxBytes"] = rxBytes,
                ["txBytes"] = txBytes,
                ["rxPackets"] = rxPackets,
                ["txPackets"] = txPackets,
                ["rxPps"] = rxPps,
                ["txPps"] = txPps,
                ["rxBroadcast"] = rxBc,
                ["txBroadcast"] = txBc,
                ["rxMulticast"] = rxMc,
                ["txMulticast"] = txMc,
                ["rxFcsErrors"] = rxFcs,
                ["rxDrops"] = rxDrops,
                ["txDrops"] = txDrops,
                ["rxPause"] = rxPause,
                ["poeVoltage"] = poeVoltage,
                ["poeCurrentMa"] = poeCurrentMa,
                ["poeStatus"] = GetStr(poeMon?["poe-out-status"]),
                ["packetHistory"] = packetHistory,
                ["poeHistory"] = poeHistory,
            });
        }

        _counterSnapshots[switchId] = new CounterSnapshot(DateTimeOffset.UtcNow, nextPortsSnap);

        var stormLimit = GetInt(snmpConfig?["broadcastStormThresholdPps"], 2500);
        var stormStatus = sumBcPps >= stormLimit ? "storm" : sumBcPps >= stormLimit * 0.72 ? "elevated" : "normal";
        var errorRatePct = sumTotalPps > 0 ? Math.Round((sumErrMin / 60.0) / sumTotalPps * 100.0, 3) : 0;

        var poeCount = portsArray.OfType<JsonObject>().Count(p => GetBool(p["poeCapable"], false));
        var poeBudget = GetInt(existingSwitch?["poeBudgetWatts"], poeCount >= 24 ? 450 : poeCount >= 8 ? 140 : poeCount > 0 ? 120 : 0);

        var series = model.StartsWith("CRS5", StringComparison.OrdinalIgnoreCase) ? "CRS5xx"
            : model.StartsWith("CRS3", StringComparison.OrdinalIgnoreCase) ? "CRS3xx"
            : model.StartsWith("CSS6", StringComparison.OrdinalIgnoreCase) ? "CSS6xx" : "RouterOS";

        var switchObj = new JsonObject
        {
            ["id"] = switchId,
            ["siteId"] = GetStr(existingSwitch?["siteId"]) ?? siteId,
            ["name"] = identityName,
            ["model"] = model,
            ["series"] = series,
            ["role"] = role ?? GetStr(existingSwitch?["role"]) ?? "Access",
            ["status"] = tempC >= 65 || stormStatus == "storm" ? "warning" : "online",
            ["ip"] = target.Ip,
            ["mac"] = primaryMac,
            ["serial"] = serial,
            ["firmware"] = firmware,
            ["latestFirmware"] = latestFirmware,
            ["uptimeSeconds"] = uptimeSeconds,
            ["cpuLoad"] = cpuLoad,
            ["ramUsedPct"] = ramUsedPct,
            ["tempC"] = tempC,
            ["fanRpm"] = fanRpm,
            ["poeBudgetWatts"] = poeBudget,
            ["rstpPriority"] = rstpPriority,
            ["isRootBridge"] = rstpPriority <= 4096,
            ["uplinkSwitchId"] = uplinkSwitchId ?? GetStr(existingSwitch?["uplinkSwitchId"]),
            ["locationRack"] = locationRack ?? GetStr(existingSwitch?["locationRack"]) ?? "Rack 01",
            ["clientsCount"] = totalLearnedMacs,
            ["configDirty"] = GetBool(existingSwitch?["configDirty"], false),
            ["restApiEnabled"] = true,
            ["apiProtocol"] = target.Protocol,
            ["apiPort"] = target.Port,
            ["apiUsername"] = target.Username,
            ["bridgeName"] = bridgeName,
            ["lastPolledAt"] = timeLabel,
            ["ports"] = portsArray,
        };

        var snmpMetrics = new JsonObject
        {
            ["switchId"] = switchId,
            ["rxBytesPerSec"] = (long)Math.Round(sumRxBps),
            ["txBytesPerSec"] = (long)Math.Round(sumTxBps),
            ["inErrorsPerMin"] = sumErrMin,
            ["outDiscardsPerMin"] = sumDiscMin,
            ["errorRatePct"] = errorRatePct,
            ["broadcastPps"] = sumBcPps,
            ["multicastPps"] = sumMcPps,
            ["stormStatus"] = stormStatus,
            ["stormPortName"] = stormStatus != "normal" ? stormPort : null,
            ["lastPollDurationMs"] = pollDurationMs,
            ["lastPolledAt"] = timeLabel,
            ["historyBytesPerSec"] = new JsonArray((long)Math.Round(sumRxBps + sumTxBps)),
        };

        return (switchObj, snmpMetrics, pollDurationMs);
    }

    public async Task ApplyPortPatchAsync(SwitchConnectionTarget target, string portName, JsonObject patch, CancellationToken ct = default)
    {
        var ethPayload = new JsonObject();
        if (patch["enabled"] is JsonValue enVal && enVal.TryGetValue<bool>(out var enabled))
            ethPayload["disabled"] = enabled ? "false" : "true";
        if (patch["label"] is JsonValue lblVal && lblVal.TryGetValue<string>(out var label))
            ethPayload["comment"] = label;

        if (ethPayload.Count > 0)
            await RestRequestAsync(target, HttpMethod.Patch, $"/rest/interface/ethernet/{Uri.EscapeDataString(portName)}", ethPayload, 5000, ct);

        if (GetStr(patch["poeMode"]) is string poeMode)
        {
            try
            {
                await RestRequestAsync(target, HttpMethod.Patch, $"/rest/interface/ethernet/poe/{Uri.EscapeDataString(portName)}",
                    new JsonObject { ["poe-out"] = poeMode }, 5000, ct);
            }
            catch
            {
                // Nicht-PoE Port
            }
        }

        if (patch["nativeVlan"] is not null || patch["stpEdge"] is not null || patch["isolation"] is not null)
        {
            var bps = await SafeGetArrayAsync(target, "/rest/interface/bridge/port", ct);
            var bp = bps.OfType<JsonObject>().FirstOrDefault(o => string.Equals(GetStr(o["interface"]), portName, StringComparison.Ordinal));
            var bpId = GetStr(bp?[".id"]);
            if (bpId is not null)
            {
                var bpPayload = new JsonObject();
                if (patch["nativeVlan"] is not null) bpPayload["pvid"] = GetInt(patch["nativeVlan"], 1).ToString(CultureInfo.InvariantCulture);
                if (patch["stpEdge"] is not null) bpPayload["edge"] = GetBool(patch["stpEdge"], false) ? "yes" : "no";
                if (patch["isolation"] is not null) bpPayload["horizon"] = GetBool(patch["isolation"], false) ? "10" : "none";
                await RestRequestAsync(target, HttpMethod.Patch, $"/rest/interface/bridge/port/{Uri.EscapeDataString(bpId)}", bpPayload, 5000, ct);
            }
        }
    }

    public Task PowerCyclePoeAsync(SwitchConnectionTarget target, string portName, CancellationToken ct = default) =>
        RestRequestAsync(target, HttpMethod.Post, "/rest/interface/ethernet/poe/power-cycle",
            new { numbers = portName, duration = "5s" }, 5000, ct);

    public Task ResetPortCountersAsync(SwitchConnectionTarget target, string portName, CancellationToken ct = default) =>
        RestRequestAsync(target, HttpMethod.Post, "/rest/interface/reset-counters",
            new { numbers = portName }, 5000, ct);

    public Task RebootAsync(SwitchConnectionTarget target, CancellationToken ct = default) =>
        RestRequestAsync(target, HttpMethod.Post, "/rest/system/reboot", new { }, 5000, ct);

    public async Task<bool> UpgradeAsync(SwitchConnectionTarget target, bool withBackup, string switchName, CancellationToken ct = default)
    {
        var backupCreated = false;
        if (withBackup)
        {
            var safe = Regex.Replace($"stratafi-pre-upgrade-{switchName.ToLowerInvariant()}", @"[^a-z0-9._-]", "-");
            await RestRequestAsync(target, HttpMethod.Post, "/rest/system/backup/save",
                new JsonObject { ["name"] = safe[..Math.Min(safe.Length, 60)], ["dont-encrypt"] = "no" }, 8000, ct);
            backupCreated = true;
        }
        await RestRequestAsync(target, HttpMethod.Post, "/rest/system/package/update/check-for-updates", new { }, 10000, ct);
        await RestRequestAsync(target, HttpMethod.Post, "/rest/system/package/update/install", new { }, 10000, ct);
        return backupCreated;
    }

    public async Task<(bool BackupCreated, int AppliedVlans)> SyncClusterConfigAsync(
        SwitchConnectionTarget target,
        JsonObject sw,
        JsonArray vlans,
        bool autoBackup,
        CancellationToken ct = default)
    {
        var backupCreated = false;
        var swName = GetStr(sw["name"]) ?? "switch";
        if (autoBackup)
        {
            var safe = Regex.Replace($"stratafi-sync-{swName.ToLowerInvariant()}", @"[^a-z0-9._-]", "-");
            await RestRequestAsync(target, HttpMethod.Post, "/rest/system/backup/save",
                new JsonObject { ["name"] = safe[..Math.Min(safe.Length, 60)] }, 8000, ct);
            backupCreated = true;
        }

        var bridges = await SafeGetArrayAsync(target, "/rest/interface/bridge", ct);
        var primaryBridge = bridges.OfType<JsonObject>().FirstOrDefault();
        var bridgeName = GetStr(sw["bridgeName"]) ?? GetStr(primaryBridge?["name"]) ?? "bridge";
        if (GetStr(primaryBridge?[".id"]) is string brId)
        {
            var prio = GetInt(sw["rstpPriority"], 32768);
            await RestRequestAsync(target, HttpMethod.Patch, $"/rest/interface/bridge/{Uri.EscapeDataString(brId)}",
                new JsonObject { ["priority"] = $"0x{prio:x4}", ["vlan-filtering"] = "yes" }, 5000, ct);
        }

        var existingVlans = await SafeGetArrayAsync(target, "/rest/interface/bridge/vlan", ct);
        var ports = (sw["ports"] as JsonArray)?.OfType<JsonObject>().ToList() ?? [];
        var applied = 0;

        foreach (var vlan in vlans.OfType<JsonObject>())
        {
            var vid = GetInt(vlan["vlanId"], 0);
            if (vid <= 0) continue;
            var vName = GetStr(vlan["name"]) ?? $"VLAN {vid}";
            var taggedPorts = ports.Where(p => (p["taggedVlans"] as JsonArray)?.Any(x => GetInt(x, 0) == vid) == true)
                .Select(p => GetStr(p["name"])).Where(n => n is not null).ToList();
            var untaggedPorts = ports.Where(p => GetInt(p["nativeVlan"], 0) == vid)
                .Select(p => GetStr(p["name"])).Where(n => n is not null).ToList();

            var taggedField = string.Join(',', new[] { bridgeName }.Concat(taggedPorts!));
            var untaggedField = string.Join(',', untaggedPorts!);

            var existing = existingVlans.OfType<JsonObject>()
                .FirstOrDefault(ev => string.Equals(GetStr(ev["vlan-ids"]), vid.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal));
            if (GetStr(existing?[".id"]) is string evId)
            {
                await RestRequestAsync(target, HttpMethod.Patch, $"/rest/interface/bridge/vlan/{Uri.EscapeDataString(evId)}",
                    new JsonObject { ["tagged"] = taggedField, ["untagged"] = untaggedField, ["comment"] = $"StrataFi: {vName}" }, 5000, ct);
            }
            else
            {
                await RestRequestAsync(target, HttpMethod.Put, "/rest/interface/bridge/vlan",
                    new JsonObject { ["bridge"] = bridgeName, ["vlan-ids"] = vid.ToString(CultureInfo.InvariantCulture), ["tagged"] = taggedField, ["untagged"] = untaggedField, ["comment"] = $"StrataFi: {vName}" }, 5000, ct);
            }
            applied++;
        }

        return (backupCreated, applied);
    }

    public async Task MitigateStormAsync(SwitchConnectionTarget target, string portName, CancellationToken ct = default)
    {
        await ApplyPortPatchAsync(target, portName, new JsonObject { ["isolation"] = true }, ct);
        try
        {
            await RestRequestAsync(target, HttpMethod.Patch, $"/rest/interface/ethernet/{Uri.EscapeDataString(portName)}",
                new JsonObject { ["rx-flow-control"] = "auto", ["tx-flow-control"] = "auto" }, 5000, ct);
        }
        catch
        {
            // Optional
        }
    }

    public async Task<JsonObject> ComputeLiveDiffAsync(
        SwitchConnectionTarget target,
        JsonObject desiredSwitch,
        JsonArray vlans,
        CancellationToken ct = default)
    {
        var swTimer = System.Diagnostics.Stopwatch.StartNew();
        var bridgeName = GetStr(desiredSwitch["bridgeName"]) ?? "bridge";
        var desiredName = GetStr(desiredSwitch["name"]) ?? string.Empty;
        var desiredIp = GetStr(desiredSwitch["ip"]) ?? target.Ip;
        var switchId = GetStr(desiredSwitch["id"]) ?? string.Empty;

        var identityObj = (await RestRequestAsync(target, HttpMethod.Get, "/rest/system/identity", null, 5000, ct)) as JsonObject ?? new JsonObject();
        var bridges = await SafeGetArrayAsync(target, "/rest/interface/bridge", ct);
        var ethernets = await SafeGetArrayAsync(target, "/rest/interface/ethernet", ct);
        var bridgePorts = await SafeGetArrayAsync(target, "/rest/interface/bridge/port", ct);
        var bridgeVlans = await SafeGetArrayAsync(target, "/rest/interface/bridge/vlan", ct);

        var entries = new JsonArray();

        static JsonObject Entry(string section, string item, string field, string liveVal, string desiredVal, string action, string cmd) => new()
        {
            ["section"] = section,
            ["item"] = item,
            ["field"] = field,
            ["liveValue"] = liveVal,
            ["desiredValue"] = desiredVal,
            ["action"] = action,
            ["routerOsCommand"] = cmd,
        };

        var liveIdentity = GetStr(identityObj["name"])?.Trim() ?? string.Empty;
        if (!string.IsNullOrEmpty(liveIdentity) && !string.IsNullOrEmpty(desiredName) && !string.Equals(liveIdentity, desiredName, StringComparison.Ordinal))
        {
            entries.Add(Entry("identity", "system-identity", "name", liveIdentity, desiredName, "change",
                $"/system identity set name=\"{desiredName}\""));
        }

        var liveBridge = bridges.OfType<JsonObject>().FirstOrDefault(b => string.Equals(GetStr(b["name"]), bridgeName, StringComparison.Ordinal))
            ?? bridges.OfType<JsonObject>().FirstOrDefault();
        if (liveBridge is not null)
        {
            var rawPrio = GetStr(liveBridge["priority"])?.Trim() ?? "0x8000";
            var livePrio = rawPrio.StartsWith("0x", StringComparison.OrdinalIgnoreCase)
                ? int.TryParse(rawPrio[2..], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var hp) ? hp : 32768
                : int.TryParse(rawPrio, NumberStyles.Integer, CultureInfo.InvariantCulture, out var dp) ? dp : 32768;
            var desiredPrio = GetInt(desiredSwitch["rstpPriority"], 32768);
            if (livePrio != desiredPrio)
            {
                entries.Add(Entry("bridge", bridgeName, "priority", $"0x{livePrio:x4}", $"0x{desiredPrio:x4}", "change",
                    $"/interface bridge set [find name=\"{bridgeName}\"] priority=0x{desiredPrio:x4}"));
            }

            if (!GetBool(liveBridge["vlan-filtering"], false))
            {
                entries.Add(Entry("bridge", bridgeName, "vlan-filtering", "no", "yes", "change",
                    $"/interface bridge set [find name=\"{bridgeName}\"] vlan-filtering=yes"));
            }
        }

        var ethMap = ethernets.OfType<JsonObject>()
            .Select(e => (Name: GetStr(e["name"]) ?? GetStr(e["default-name"]) ?? string.Empty, Obj: e))
            .Where(x => !string.IsNullOrEmpty(x.Name))
            .GroupBy(x => x.Name)
            .ToDictionary(g => g.Key, g => g.First().Obj, StringComparer.Ordinal);

        var bpMap = bridgePorts.OfType<JsonObject>()
            .Select(bp => (Iface: GetStr(bp["interface"]) ?? string.Empty, Obj: bp))
            .Where(x => !string.IsNullOrEmpty(x.Iface))
            .GroupBy(x => x.Iface)
            .ToDictionary(g => g.Key, g => g.First().Obj, StringComparer.Ordinal);

        var ports = (desiredSwitch["ports"] as JsonArray)?.OfType<JsonObject>().ToList() ?? [];
        foreach (var port in ports)
        {
            var portName = GetStr(port["name"]) ?? string.Empty;
            if (string.IsNullOrEmpty(portName)) continue;

            if (ethMap.TryGetValue(portName, out var liveEth))
            {
                var liveEnabled = !GetBool(liveEth["disabled"], false);
                var desiredEnabled = GetBool(port["enabled"], true);
                if (liveEnabled != desiredEnabled)
                {
                    entries.Add(Entry("port", portName, "enabled", liveEnabled ? "aktiv" : "deaktiviert", desiredEnabled ? "aktiv" : "deaktiviert", "change",
                        $"/interface ethernet set [find default-name=\"{portName}\"] disabled={(desiredEnabled ? "no" : "yes")}"));
                }

                var liveComment = (GetStr(liveEth["comment"]) ?? string.Empty).Trim();
                var desiredComment = (GetStr(port["label"]) ?? string.Empty).Trim();
                if (!string.Equals(liveComment, desiredComment, StringComparison.Ordinal))
                {
                    entries.Add(Entry("port", portName, "comment",
                        string.IsNullOrEmpty(liveComment) ? "(leer)" : liveComment,
                        string.IsNullOrEmpty(desiredComment) ? "(leer)" : desiredComment,
                        "change",
                        $"/interface ethernet set [find default-name=\"{portName}\"] comment=\"{desiredComment.Replace("\"", "'")}\""));
                }
            }

            if (bpMap.TryGetValue(portName, out var liveBp))
            {
                var livePvid = GetInt(liveBp["pvid"], 1);
                var desiredPvid = GetInt(port["nativeVlan"], 1);
                if (livePvid != desiredPvid)
                {
                    entries.Add(Entry("port", portName, "pvid", $"VLAN {livePvid}", $"VLAN {desiredPvid}", "change",
                        $"/interface bridge port set [find interface=\"{portName}\"] pvid={desiredPvid}"));
                }

                var liveEdge = string.Equals(GetStr(liveBp["edge"]), "yes", StringComparison.OrdinalIgnoreCase);
                var desiredEdge = GetBool(port["stpEdge"], false);
                if (liveEdge != desiredEdge)
                {
                    entries.Add(Entry("port", portName, "stp-edge", liveEdge ? "yes" : "no", desiredEdge ? "yes" : "no", "change",
                        $"/interface bridge port set [find interface=\"{portName}\"] edge={(desiredEdge ? "yes" : "no")}"));
                }
            }
        }

        static List<string> SplitCsv(string? raw) =>
            (raw ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .OrderBy(x => x, StringComparer.Ordinal).ToList();

        var liveVlanMap = new Dictionary<int, JsonObject>();
        foreach (var bv in bridgeVlans.OfType<JsonObject>())
        {
            foreach (var vid in ParseVlanList(GetStr(bv["vlan-ids"])))
                liveVlanMap[vid] = bv;
        }

        foreach (var vlan in vlans.OfType<JsonObject>())
        {
            var vid = GetInt(vlan["vlanId"], 0);
            if (vid <= 0) continue;
            var vName = GetStr(vlan["name"]) ?? $"VLAN {vid}";
            var desiredTagged = new[] { bridgeName }
                .Concat(ports.Where(p => (p["taggedVlans"] as JsonArray)?.Any(x => GetInt(x, 0) == vid) == true)
                    .Select(p => GetStr(p["name"])).Where(n => !string.IsNullOrEmpty(n))!)
                .Distinct(StringComparer.Ordinal).OrderBy(x => x, StringComparer.Ordinal).ToList();
            var desiredUntagged = ports.Where(p => GetInt(p["nativeVlan"], 0) == vid)
                .Select(p => GetStr(p["name"])).Where(n => !string.IsNullOrEmpty(n))!
                .OrderBy(x => x, StringComparer.Ordinal).ToList();

            if (!liveVlanMap.TryGetValue(vid, out var liveVlan))
            {
                entries.Add(Entry("vlan", $"VLAN {vid} ({vName})", "bridge-vlan", "(nicht vorhanden)",
                    $"tagged={string.Join(',', desiredTagged)} untagged={(desiredUntagged.Count > 0 ? string.Join(',', desiredUntagged) : "-")}",
                    "add",
                    $"/interface bridge vlan add bridge=\"{bridgeName}\" vlan-ids={vid} tagged=\"{string.Join(',', desiredTagged)}\" untagged=\"{string.Join(',', desiredUntagged)}\" comment=\"StrataFi: {vName}\""));
                continue;
            }

            var liveTagged = SplitCsv(GetStr(liveVlan["tagged"]));
            var liveUntagged = SplitCsv(GetStr(liveVlan["untagged"]));
            if (!liveTagged.SequenceEqual(desiredTagged, StringComparer.Ordinal))
            {
                entries.Add(Entry("vlan", $"VLAN {vid} ({vName})", "tagged",
                    liveTagged.Count > 0 ? string.Join(", ", liveTagged) : "(keine)",
                    desiredTagged.Count > 0 ? string.Join(", ", desiredTagged) : "(keine)",
                    "change",
                    $"/interface bridge vlan set [find vlan-ids={vid}] tagged=\"{string.Join(',', desiredTagged)}\""));
            }
            if (!liveUntagged.SequenceEqual(desiredUntagged, StringComparer.Ordinal))
            {
                entries.Add(Entry("vlan", $"VLAN {vid} ({vName})", "untagged",
                    liveUntagged.Count > 0 ? string.Join(", ", liveUntagged) : "(keine)",
                    desiredUntagged.Count > 0 ? string.Join(", ", desiredUntagged) : "(keine)",
                    "change",
                    $"/interface bridge vlan set [find vlan-ids={vid}] untagged=\"{string.Join(',', desiredUntagged)}\""));
            }
        }

        swTimer.Stop();
        return new JsonObject
        {
            ["switchId"] = switchId,
            ["switchName"] = desiredName,
            ["switchIp"] = desiredIp,
            ["bridgeName"] = bridgeName,
            ["checkedAt"] = DateTime.UtcNow.ToString("O"),
            ["durationMs"] = swTimer.ElapsedMilliseconds,
            ["inSync"] = entries.Count == 0,
            ["totalChanges"] = entries.Count,
            ["entries"] = entries,
        };
    }

    private string SnapshotsDir => Path.GetFullPath(Path.Combine(_store.DataDirectory, "snapshots"));

    private static string SafeSnapshotKey(string raw) =>
        Regex.Replace(raw ?? string.Empty, @"[^a-zA-Z0-9_-]", "_").Trim() is { Length: > 64 } s ? s[..64] : Regex.Replace(raw ?? string.Empty, @"[^a-zA-Z0-9_-]", "_");

    public JsonObject SaveRollbackSnapshot(JsonObject sw, JsonArray vlans, string reason)
    {
        Directory.CreateDirectory(SnapshotsDir);
        var switchId = GetStr(sw["id"]) ?? "switch";
        var safeSwitch = SafeSnapshotKey(switchId);
        var stamp = DateTime.UtcNow.ToString("yyyy-MM-ddTHH-mm-ss-fffZ", CultureInfo.InvariantCulture);
        var rand = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(3)).ToLowerInvariant();
        var snapshotId = $"{safeSwitch}__{stamp}_{rand}";
        var filePath = Path.GetFullPath(Path.Combine(SnapshotsDir, $"{snapshotId}.json"));
        if (!filePath.StartsWith(SnapshotsDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Ungültiger Snapshot-Pfad.");

        var createdAt = DateTime.UtcNow.ToString("O");
        var doc = new JsonObject
        {
            ["snapshotId"] = snapshotId,
            ["switchId"] = switchId,
            ["switchName"] = GetStr(sw["name"]) ?? switchId,
            ["switchIp"] = GetStr(sw["ip"]) ?? string.Empty,
            ["bridgeName"] = GetStr(sw["bridgeName"]) ?? "bridge",
            ["reason"] = reason.Length > 120 ? reason[..120] : reason,
            ["createdAt"] = createdAt,
            ["sw"] = sw.DeepClone(),
            ["vlans"] = vlans.DeepClone(),
        };
        File.WriteAllText(filePath, doc.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);

        // Prune older snapshots beyond 15 per switch
        foreach (var stale in Directory.GetFiles(SnapshotsDir, $"{safeSwitch}__*.json").OrderDescending().Skip(15))
        {
            try { File.Delete(stale); } catch { /* ignore */ }
        }

        return new JsonObject
        {
            ["snapshotId"] = snapshotId,
            ["switchId"] = switchId,
            ["switchName"] = doc["switchName"]?.DeepClone(),
            ["switchIp"] = doc["switchIp"]?.DeepClone(),
            ["bridgeName"] = doc["bridgeName"]?.DeepClone(),
            ["reason"] = doc["reason"]?.DeepClone(),
            ["createdAt"] = createdAt,
            ["portsCount"] = (sw["ports"] as JsonArray)?.Count ?? 0,
            ["vlansCount"] = vlans.Count,
        };
    }

    public JsonArray ListRollbackSnapshots(string switchId)
    {
        var arr = new JsonArray();
        if (!Directory.Exists(SnapshotsDir)) return arr;
        var safeSwitch = SafeSnapshotKey(switchId);
        foreach (var file in Directory.GetFiles(SnapshotsDir, $"{safeSwitch}__*.json").OrderDescending())
        {
            try
            {
                if (JsonNode.Parse(File.ReadAllText(file, Encoding.UTF8)) is not JsonObject doc) continue;
                arr.Add(new JsonObject
                {
                    ["snapshotId"] = doc["snapshotId"]?.DeepClone(),
                    ["switchId"] = doc["switchId"]?.DeepClone(),
                    ["switchName"] = doc["switchName"]?.DeepClone(),
                    ["switchIp"] = doc["switchIp"]?.DeepClone(),
                    ["bridgeName"] = doc["bridgeName"]?.DeepClone(),
                    ["reason"] = doc["reason"]?.DeepClone(),
                    ["createdAt"] = doc["createdAt"]?.DeepClone(),
                    ["portsCount"] = ((doc["sw"] as JsonObject)?["ports"] as JsonArray)?.Count ?? 0,
                    ["vlansCount"] = (doc["vlans"] as JsonArray)?.Count ?? 0,
                });
            }
            catch
            {
                // skip corrupt snapshot
            }
        }
        return arr;
    }

    public JsonObject? LoadRollbackSnapshot(string switchId, string snapshotId)
    {
        if (!Regex.IsMatch(snapshotId ?? string.Empty, @"^[a-zA-Z0-9_-]+$")) return null;
        var safeSwitch = SafeSnapshotKey(switchId);
        if (!snapshotId!.StartsWith($"{safeSwitch}__", StringComparison.Ordinal)) return null;
        var filePath = Path.GetFullPath(Path.Combine(SnapshotsDir, $"{snapshotId}.json"));
        if (!filePath.StartsWith(SnapshotsDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(filePath))
            return null;
        try { return JsonNode.Parse(File.ReadAllText(filePath, Encoding.UTF8)) as JsonObject; }
        catch { return null; }
    }

    public async Task<JsonObject> RollbackSwitchAsync(
        SwitchConnectionTarget target,
        JsonObject snapshotDoc,
        CancellationToken ct = default)
    {
        var snapSw = snapshotDoc["sw"] as JsonObject ?? throw new InvalidOperationException("Snapshot enthält keine Switch-Konfiguration.");
        var snapVlans = snapshotDoc["vlans"] as JsonArray ?? new JsonArray();
        var (_, restoredVlans) = await SyncClusterConfigAsync(target, snapSw, snapVlans, autoBackup: true, ct);
        return new JsonObject
        {
            ["ok"] = true,
            ["snapshotId"] = snapshotDoc["snapshotId"]?.DeepClone(),
            ["restoredPorts"] = (snapSw["ports"] as JsonArray)?.Count ?? 0,
            ["restoredVlans"] = restoredVlans,
            ["restoredAt"] = DateTime.UtcNow.ToString("O"),
            ["restoredSwitch"] = snapSw.DeepClone(),
        };
    }

    private async Task<JsonObject> SafeGetObjectAsync(SwitchConnectionTarget target, string path, CancellationToken ct)
    {
        try { return (await RestRequestAsync(target, HttpMethod.Get, path, null, 4000, ct)) as JsonObject ?? new JsonObject(); }
        catch { return new JsonObject(); }
    }

    private async Task<JsonArray> SafeGetArrayAsync(SwitchConnectionTarget target, string path, CancellationToken ct)
    {
        try { return (await RestRequestAsync(target, HttpMethod.Get, path, null, 4000, ct)) as JsonArray ?? new JsonArray(); }
        catch { return new JsonArray(); }
    }

    private async Task<StoredHardwareCreds> ReadCredentialsAsync(CancellationToken ct)
    {
        await _credsLock.WaitAsync(ct);
        try { return ReadCredentialsUnlocked(); }
        finally { _credsLock.Release(); }
    }

    private StoredHardwareCreds ReadCredentialsUnlocked()
    {
        try
        {
            if (!File.Exists(_credsFilePath))
                return new StoredHardwareCreds();
            var raw = File.ReadAllText(_credsFilePath, Encoding.UTF8);
            return JsonSerializer.Deserialize<StoredHardwareCreds>(raw) ?? new StoredHardwareCreds();
        }
        catch
        {
            return new StoredHardwareCreds();
        }
    }

    private void WriteCredentialsUnlocked(StoredHardwareCreds creds)
    {
        Directory.CreateDirectory(_store.DataDirectory);
        var tmp = _store.EnsureConfinedPath($"stratafi-hw-creds.{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}.tmp");
        var json = JsonSerializer.Serialize(creds, new JsonSerializerOptions { WriteIndented = true });
        File.WriteAllText(tmp, json, Encoding.UTF8);
        File.Move(tmp, _credsFilePath, overwrite: true);
    }

    private static JsonArray CloneTrimmedHistory(JsonArray? prev, int keepMax)
    {
        var arr = new JsonArray();
        if (prev is null) return arr;
        var start = Math.Max(0, prev.Count - keepMax);
        for (var i = start; i < prev.Count; i++)
            arr.Add(prev[i]?.DeepClone());
        return arr;
    }

    private static long ParseRouterOsUptime(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return 0;
        long total = 0;
        foreach (Match m in UptimePartRegex.Matches(raw))
        {
            var val = long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            total += m.Groups[2].Value switch
            {
                "w" => val * 7 * 86400,
                "d" => val * 86400,
                "h" => val * 3600,
                "m" => val * 60,
                "s" => val,
                _ => 0,
            };
        }
        return total;
    }

    private static string NormalizeSpeed(string? raw, bool running, string maxSpeed)
    {
        if (!running) return "down";
        if (string.IsNullOrWhiteSpace(raw)) return maxSpeed;
        var s = raw.ToLowerInvariant();
        if (s.Contains("40g") || s.Contains("100g")) return "40G";
        if (s.Contains("10g") || s.Contains("25g")) return "10G";
        if (s.Contains("2.5g") || s.Contains("5g")) return "2.5G";
        if (s.Contains("1g")) return "1G";
        if (s.Contains("100m")) return "100M";
        return maxSpeed;
    }

    private static List<int> ParseVlanList(string? raw)
    {
        var list = new List<int>();
        if (string.IsNullOrWhiteSpace(raw)) return list;
        foreach (var part in raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (part.Contains('-'))
            {
                var p = part.Split('-');
                if (p.Length == 2 && int.TryParse(p[0], out var a) && int.TryParse(p[1], out var b) && b >= a && b - a <= 256)
                    for (var v = a; v <= b; v++) list.Add(v);
            }
            else if (int.TryParse(part, out var single) && single is >= 1 and <= 4094)
            {
                list.Add(single);
            }
        }
        return list;
    }

    private static string? GetStr(JsonNode? node) => node?.ToString();

    private static bool GetBool(JsonNode? node, bool fallback)
    {
        if (node is null) return fallback;
        var s = node.ToString().Trim().ToLowerInvariant();
        return s is "true" or "yes" or "1";
    }

    private static int GetInt(JsonNode? node, int fallback)
    {
        if (node is null) return fallback;
        var s = Regex.Replace(node.ToString(), @"[^0-9-]", "");
        return int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : fallback;
    }

    private static long GetLong(JsonNode? node, long fallback)
    {
        if (node is null) return fallback;
        var s = Regex.Replace(node.ToString(), @"[^0-9-]", "");
        return long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : fallback;
    }

    private static double GetDouble(JsonNode? node, double fallback)
    {
        if (node is null) return fallback;
        var s = Regex.Replace(node.ToString(), @"[^0-9.-]", "");
        return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var n) ? n : fallback;
    }

    private sealed class StoredHardwareCreds
    {
        public string DefaultUsername { get; set; } = "admin";
        public string DefaultPassword { get; set; } = string.Empty;
        public Dictionary<string, StoredSwitchCreds> PerSwitch { get; set; } = new(StringComparer.Ordinal);
    }

    private sealed record StoredSwitchCreds(string? Username, string? Password, string? Protocol, int? Port, bool? VerifyTls);
    private sealed record PortCounters(long RxBytes, long TxBytes, long RxPackets, long TxPackets, long RxBroadcast, long RxMulticast, long RxErrors, long TxDrops);
    private sealed record CounterSnapshot(DateTimeOffset Timestamp, Dictionary<string, PortCounters> Ports);
}
