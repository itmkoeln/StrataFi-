using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace StrataFi.Controller.Services;

public sealed record WebhookTargetRecord
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string Provider { get; init; } // ntfy | gotify | discord | teams | slack | generic
    public required string Url { get; init; }
    public string? SecretToken { get; init; }
    public bool Enabled { get; init; } = true;
    public List<string> Events { get; init; } =
    [
        "switchOffline",
        "switchRecovered",
        "broadcastStorm",
        "highTemp",
        "maintenanceFailed"
    ];
    public int TempThresholdC { get; init; } = 65;
    public required string CreatedAt { get; init; }
    public required string UpdatedAt { get; init; }
    public string? LastStatus { get; set; }
    public string? LastSentAt { get; set; }
    public string? LastError { get; set; }
}

public sealed record PublicWebhookTargetDto(
    string Id,
    string Name,
    string Provider,
    string Url,
    bool HasSecretToken,
    bool Enabled,
    List<string> Events,
    int TempThresholdC,
    string CreatedAt,
    string UpdatedAt,
    string? LastStatus,
    string? LastSentAt,
    string? LastError);

public sealed record WebhookDeliveryDto(
    string Id,
    string TargetId,
    string TargetName,
    string Provider,
    string EventType,
    string Severity,
    string DeviceName,
    string Title,
    bool Ok,
    int? HttpStatus,
    long LatencyMs,
    string? Error,
    string SentAt);

public sealed record WebhookUpsertRequest(
    string? Id,
    string Name,
    string Provider,
    string Url,
    string? SecretToken,
    bool? KeepExistingSecret,
    bool? Enabled,
    List<string>? Events,
    int? TempThresholdC);

public sealed record AlertDispatchRequest(
    string Type,
    string Severity,
    string Title,
    string Message,
    string DeviceName,
    Dictionary<string, string>? Details = null,
    double? TemperatureC = null);

/// <summary>
/// Hardwired outbound Webhook Alerting Service for Windows x64 (.NET 10) StrataFi Controller.
/// Supports ntfy, Gotify, Discord, Microsoft Teams, Slack, and Generic JSON webhooks with
/// SSRF-safe URL validation, masked secret persistence, cooldowns, and delivery history.
/// </summary>
public sealed class WebhookAlertService
{
    private static readonly HashSet<string> ValidProviders =
        new(StringComparer.OrdinalIgnoreCase) { "ntfy", "gotify", "discord", "teams", "slack", "generic" };

    private static readonly HashSet<string> ValidEvents =
        new(StringComparer.Ordinal) { "switchOffline", "switchRecovered", "broadcastStorm", "highTemp", "maintenanceFailed" };

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly string _filePath;
    private readonly Lock _lock = new();
    private readonly HttpClient _httpClient;
    private readonly ConcurrentDictionary<string, DateTimeOffset> _cooldowns = new();
    private readonly List<WebhookTargetRecord> _targets = [];
    private readonly List<WebhookDeliveryDto> _history = [];

    private static readonly TimeSpan Cooldown = TimeSpan.FromMinutes(5);
    private const int MaxTargets = 24;
    private const int MaxHistory = 40;

    public WebhookAlertService(string dataDirectory)
    {
        Directory.CreateDirectory(dataDirectory);
        _filePath = Path.GetFullPath(Path.Combine(dataDirectory, "stratafi-webhooks.json"));
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(5)
        };
        _httpClient = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(8)
        };
        Load();
    }

    public static (bool Ok, string NormalizedUrl, string? Error) ValidateWebhookUrl(string rawUrl, string provider)
    {
        var trimmed = (rawUrl ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(trimmed) || trimmed.Length > 2048)
        {
            return (false, string.Empty, "Webhook-URL fehlt oder ist zu lang (max. 2048 Zeichen).");
        }

        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri))
        {
            return (false, string.Empty, "Ungültiges URL-Format.");
        }

        if (uri.Scheme is not ("https" or "http"))
        {
            return (false, string.Empty, "Nur HTTP- oder HTTPS-URLs sind zulässig.");
        }

        if (!string.IsNullOrEmpty(uri.UserInfo))
        {
            return (false, string.Empty, "Bitte Zugangsdaten über das Token-Feld statt in der URL angeben.");
        }

        var host = uri.Host.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(host) ||
            host is "localhost" or "0.0.0.0" or "::" or "::1" or "metadata.google.internal" ||
            host.EndsWith(".localhost", StringComparison.Ordinal))
        {
            return (false, string.Empty, "Loopback- oder lokale Host-Adressen sind blockiert.");
        }

        if (IPAddress.TryParse(host, out var ip))
        {
            if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any))
            {
                return (false, string.Empty, "Loopback-Adressen sind nicht zulässig.");
            }
            var bytes = ip.GetAddressBytes();
            if (bytes.Length == 4 && (bytes[0] == 127 || bytes[0] == 0 || (bytes[0] == 169 && bytes[1] == 254)))
            {
                return (false, string.Empty, "Link-Local- oder Cloud-Metadata-Adressen sind blockiert.");
            }
            if (ip.IsIPv6LinkLocal)
            {
                return (false, string.Empty, "IPv6 Link-Local-Adressen sind blockiert.");
            }
        }

        var normProvider = provider.Trim().ToLowerInvariant();
        if (normProvider == "discord")
        {
            if (uri.Scheme != "https") return (false, string.Empty, "Discord-Webhooks erfordern HTTPS.");
            var okHost = host is "discord.com" or "discordapp.com" || host.EndsWith(".discord.com", StringComparison.Ordinal);
            if (!okHost || !uri.AbsolutePath.Contains("/api/webhooks/", StringComparison.Ordinal))
                return (false, string.Empty, "Ungültige Discord-Webhook-URL.");
        }
        else if (normProvider == "slack")
        {
            if (uri.Scheme != "https") return (false, string.Empty, "Slack-Webhooks erfordern HTTPS.");
            if (host is not ("hooks.slack.com" or "hooks.slack-gov.com"))
                return (false, string.Empty, "Ungültige Slack-Webhook-URL.");
        }
        else if (normProvider == "teams")
        {
            if (uri.Scheme != "https") return (false, string.Empty, "Teams-Webhooks erfordern HTTPS.");
            var okHost = host.EndsWith(".webhook.office.com", StringComparison.Ordinal) ||
                         host.EndsWith(".logic.azure.com", StringComparison.Ordinal) ||
                         host.EndsWith(".powerplatform.com", StringComparison.Ordinal);
            if (!okHost) return (false, string.Empty, "Ungültige Microsoft-Teams-Webhook-URL.");
        }

        return (true, uri.ToString(), null);
    }

    public (List<PublicWebhookTargetDto> Targets, List<WebhookDeliveryDto> DeliveryHistory) ListPublicState()
    {
        lock (_lock)
        {
            return (
                _targets.Select(ToPublic).ToList(),
                _history.ToList()
            );
        }
    }

    public (bool Ok, PublicWebhookTargetDto? Target, string? Error) UpsertTarget(WebhookUpsertRequest req)
    {
        var name = (req.Name ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(name)) return (false, null, "Bitte einen Namen für das Webhook-Ziel angeben.");
        if (name.Length > 80) name = name[..80];

        var provider = (req.Provider ?? string.Empty).Trim().ToLowerInvariant();
        if (!ValidProviders.Contains(provider)) return (false, null, "Unbekannter Webhook-Provider.");

        var urlCheck = ValidateWebhookUrl(req.Url, provider);
        if (!urlCheck.Ok) return (false, null, urlCheck.Error);

        var events = (req.Events ?? ValidEvents.ToList())
            .Where(e => ValidEvents.Contains(e))
            .Distinct()
            .ToList();
        if (events.Count == 0) return (false, null, "Mindestens ein Alarm-Ereignis muss aktiviert sein.");

        var tempThreshold = Math.Clamp(req.TempThresholdC ?? 65, 35, 95);
        var now = DateTimeOffset.UtcNow.ToString("O");

        lock (_lock)
        {
            var idx = !string.IsNullOrWhiteSpace(req.Id)
                ? _targets.FindIndex(t => t.Id == req.Id)
                : -1;

            if (idx >= 0)
            {
                var prev = _targets[idx];
                var secret = !string.IsNullOrWhiteSpace(req.SecretToken)
                    ? req.SecretToken.Trim()
                    : (req.KeepExistingSecret ?? true) ? prev.SecretToken : null;

                var updated = prev with
                {
                    Name = name,
                    Provider = provider,
                    Url = urlCheck.NormalizedUrl,
                    SecretToken = secret,
                    Enabled = req.Enabled ?? prev.Enabled,
                    Events = events,
                    TempThresholdC = tempThreshold,
                    UpdatedAt = now
                };
                _targets[idx] = updated;
                PersistLocked();
                return (true, ToPublic(updated), null);
            }

            if (_targets.Count >= MaxTargets)
                return (false, null, $"Maximal {MaxTargets} Webhook-Ziele erlaubt.");

            var created = new WebhookTargetRecord
            {
                Id = $"wh-{Convert.ToHexString(RandomNumberGenerator.GetBytes(6)).ToLowerInvariant()}",
                Name = name,
                Provider = provider,
                Url = urlCheck.NormalizedUrl,
                SecretToken = string.IsNullOrWhiteSpace(req.SecretToken) ? null : req.SecretToken.Trim(),
                Enabled = req.Enabled ?? true,
                Events = events,
                TempThresholdC = tempThreshold,
                CreatedAt = now,
                UpdatedAt = now
            };
            _targets.Add(created);
            PersistLocked();
            return (true, ToPublic(created), null);
        }
    }

    public bool DeleteTarget(string id)
    {
        lock (_lock)
        {
            var removed = _targets.RemoveAll(t => t.Id == id) > 0;
            if (removed) PersistLocked();
            return removed;
        }
    }

    public async Task<(bool Ok, WebhookDeliveryDto? Delivery, string? Error)> SendTestAlertAsync(
        string targetId,
        CancellationToken ct = default)
    {
        WebhookTargetRecord? target;
        lock (_lock)
        {
            target = _targets.FirstOrDefault(t => t.Id == targetId);
        }
        if (target is null) return (false, null, "Webhook-Ziel nicht gefunden.");

        var delivery = await DeliverAsync(target, new AlertDispatchRequest(
            Type: "test",
            Severity: "info",
            Title: "Test-Alarm erfolgreich ausgelöst",
            Message: $"Live-Verbindungstest für \"{target.Name}\" ({target.Provider}) vom StrataFi Windows Controller (.NET 10).",
            DeviceName: "StrataFi Windows Controller",
            Details: new Dictionary<string, string>
            {
                ["Provider"] = target.Provider,
                ["Temperaturschwelle"] = $"{target.TempThresholdC}°C",
                ["Runtime"] = ".NET 10 Windows x64"
            }), ct);

        return (true, delivery, null);
    }

    public async Task<List<WebhookDeliveryDto>> DispatchAlertAsync(
        AlertDispatchRequest payload,
        CancellationToken ct = default)
    {
        List<WebhookTargetRecord> matching;
        var now = DateTimeOffset.UtcNow;
        lock (_lock)
        {
            matching = _targets.Where(t =>
            {
                if (!t.Enabled) return false;
                if (payload.Type != "test" && !t.Events.Contains(payload.Type)) return false;
                if (payload.Type == "highTemp" && payload.TemperatureC.HasValue && payload.TemperatureC.Value < t.TempThresholdC)
                    return false;
                var key = $"{t.Id}:{payload.DeviceName}:{payload.Type}";
                if (_cooldowns.TryGetValue(key, out var last) && now - last < Cooldown)
                    return false;
                _cooldowns[key] = now;
                return true;
            }).ToList();
        }

        if (matching.Count == 0) return [];
        var tasks = matching.Select(t => DeliverAsync(t, payload, ct));
        return (await Task.WhenAll(tasks)).ToList();
    }

    private async Task<WebhookDeliveryDto> DeliverAsync(
        WebhookTargetRecord target,
        AlertDispatchRequest payload,
        CancellationToken ct)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var sentAt = DateTimeOffset.UtcNow.ToString("O");
        var check = ValidateWebhookUrl(target.Url, target.Provider);
        if (!check.Ok)
        {
            var blocked = new WebhookDeliveryDto(
                $"dlv-{Convert.ToHexString(RandomNumberGenerator.GetBytes(5)).ToLowerInvariant()}",
                target.Id, target.Name, target.Provider, payload.Type, payload.Severity,
                payload.DeviceName, payload.Title, false, null, sw.ElapsedMilliseconds, check.Error, sentAt);
            RecordDelivery(target.Id, blocked);
            return blocked;
        }

        try
        {
            using var req = BuildHttpRequest(target, payload);
            using var resp = await _httpClient.SendAsync(req, ct);
            sw.Stop();
            var ok = resp.IsSuccessStatusCode;
            string? err = null;
            if (!ok)
            {
                var snippet = await resp.Content.ReadAsStringAsync(ct);
                err = $"HTTP {(int)resp.StatusCode}{(string.IsNullOrWhiteSpace(snippet) ? "" : $": {snippet[..Math.Min(140, snippet.Length)]}")}";
            }
            var rec = new WebhookDeliveryDto(
                $"dlv-{Convert.ToHexString(RandomNumberGenerator.GetBytes(5)).ToLowerInvariant()}",
                target.Id, target.Name, target.Provider, payload.Type, payload.Severity,
                payload.DeviceName, payload.Title, ok, (int)resp.StatusCode, sw.ElapsedMilliseconds, err, sentAt);
            RecordDelivery(target.Id, rec);
            return rec;
        }
        catch (Exception ex)
        {
            sw.Stop();
            var rec = new WebhookDeliveryDto(
                $"dlv-{Convert.ToHexString(RandomNumberGenerator.GetBytes(5)).ToLowerInvariant()}",
                target.Id, target.Name, target.Provider, payload.Type, payload.Severity,
                payload.DeviceName, payload.Title, false, null, sw.ElapsedMilliseconds, ex.Message, sentAt);
            RecordDelivery(target.Id, rec);
            return rec;
        }
    }

    private static HttpRequestMessage BuildHttpRequest(WebhookTargetRecord target, AlertDispatchRequest payload)
    {
        var req = new HttpRequestMessage(HttpMethod.Post, target.Url);
        var detailsLine = payload.Details is { Count: > 0 }
            ? string.Join(" | ", payload.Details.Select(kv => $"{kv.Key}: {kv.Value}"))
            : string.Empty;
        var fullMsg = string.IsNullOrEmpty(detailsLine) ? payload.Message : $"{payload.Message}\n{detailsLine}";
        var isoNow = DateTimeOffset.UtcNow.ToString("O");

        switch (target.Provider)
        {
            case "ntfy":
                req.Headers.TryAddWithoutValidation("Title", $"[StrataFi] {payload.Title}");
                req.Headers.TryAddWithoutValidation("Priority", payload.Severity == "error" ? "5" : payload.Severity == "warning" ? "4" : "3");
                if (!string.IsNullOrWhiteSpace(target.SecretToken))
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", target.SecretToken.Replace("Bearer ", "", StringComparison.OrdinalIgnoreCase));
                }
                req.Content = new StringContent($"{payload.DeviceName}: {fullMsg}", Encoding.UTF8, "text/plain");
                break;

            case "gotify":
                if (!string.IsNullOrWhiteSpace(target.SecretToken))
                {
                    req.Headers.TryAddWithoutValidation("X-Gotify-Key", target.SecretToken);
                }
                req.Content = new StringContent(JsonSerializer.Serialize(new
                {
                    title = $"[StrataFi] {payload.Title}",
                    message = $"{payload.DeviceName} — {fullMsg}",
                    priority = payload.Severity == "error" ? 8 : payload.Severity == "warning" ? 6 : 3
                }), Encoding.UTF8, "application/json");
                break;

            case "discord":
                req.Content = new StringContent(JsonSerializer.Serialize(new
                {
                    username = "StrataFi Controller",
                    embeds = new[]
                    {
                        new
                        {
                            title = payload.Title,
                            description = payload.Message,
                            color = payload.Severity == "error" ? 0xD92D20 : payload.Severity == "warning" ? 0xF79009 : 0x12B76A,
                            timestamp = isoNow
                        }
                    }
                }), Encoding.UTF8, "application/json");
                break;

            case "slack":
                req.Content = new StringContent(JsonSerializer.Serialize(new
                {
                    text = $"[StrataFi] {payload.Title} ({payload.DeviceName})\n{fullMsg}"
                }), Encoding.UTF8, "application/json");
                break;

            case "teams":
                req.Content = new StringContent(JsonSerializer.Serialize(new
                {
                    summary = $"[StrataFi] {payload.Title}",
                    themeColor = payload.Severity == "error" ? "D92D20" : payload.Severity == "warning" ? "F79009" : "12B76A",
                    sections = new[]
                    {
                        new
                        {
                            activityTitle = $"[StrataFi] {payload.Title}",
                            activitySubtitle = $"{payload.DeviceName} • {isoNow}",
                            text = fullMsg
                        }
                    }
                }), Encoding.UTF8, "application/json");
                break;

            default:
                if (!string.IsNullOrWhiteSpace(target.SecretToken))
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", target.SecretToken.Replace("Bearer ", "", StringComparison.OrdinalIgnoreCase));
                }
                req.Content = new StringContent(JsonSerializer.Serialize(new
                {
                    source = "StrataFi Controller (.NET 10)",
                    @event = payload.Type,
                    severity = payload.Severity,
                    deviceName = payload.DeviceName,
                    title = payload.Title,
                    message = payload.Message,
                    details = payload.Details ?? new Dictionary<string, string>(),
                    timestamp = isoNow
                }), Encoding.UTF8, "application/json");
                break;
        }

        return req;
    }

    private void RecordDelivery(string targetId, WebhookDeliveryDto delivery)
    {
        lock (_lock)
        {
            var t = _targets.FirstOrDefault(x => x.Id == targetId);
            if (t is not null)
            {
                t.LastStatus = delivery.Ok ? "ok" : "error";
                t.LastSentAt = delivery.SentAt;
                t.LastError = delivery.Error;
            }
            _history.Insert(0, delivery);
            if (_history.Count > MaxHistory)
                _history.RemoveRange(MaxHistory, _history.Count - MaxHistory);
            PersistLocked();
        }
    }

    private static PublicWebhookTargetDto ToPublic(WebhookTargetRecord t) => new(
        t.Id, t.Name, t.Provider, t.Url,
        !string.IsNullOrEmpty(t.SecretToken),
        t.Enabled, t.Events, t.TempThresholdC,
        t.CreatedAt, t.UpdatedAt, t.LastStatus, t.LastSentAt, t.LastError);

    private void Load()
    {
        try
        {
            if (!File.Exists(_filePath)) return;
            var doc = JsonSerializer.Deserialize<PersistedWebhooks>(File.ReadAllText(_filePath), JsonOpts);
            if (doc?.Targets is not null) _targets.AddRange(doc.Targets);
            if (doc?.DeliveryHistory is not null) _history.AddRange(doc.DeliveryHistory.Take(MaxHistory));
        }
        catch
        {
            // ignore corrupted config
        }
    }

    private void PersistLocked()
    {
        var tmp = _filePath + ".tmp";
        var doc = new PersistedWebhooks(1, DateTimeOffset.UtcNow.ToString("O"), _targets, _history);
        File.WriteAllText(tmp, JsonSerializer.Serialize(doc, JsonOpts), Encoding.UTF8);
        File.Move(tmp, _filePath, overwrite: true);
    }

    private sealed record PersistedWebhooks(
        int Version,
        string UpdatedAt,
        List<WebhookTargetRecord> Targets,
        List<WebhookDeliveryDto> DeliveryHistory);
}
