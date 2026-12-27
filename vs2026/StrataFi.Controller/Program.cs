using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.Json;
using StrataFi.Controller.Services;

namespace StrataFi.Controller;

internal static class Program
{
    private const long MaxBodyBytes = 2 * 1024 * 1024; // 2 MB Limit

    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();

        var builder = WebApplication.CreateBuilder(args);

        var port = ResolvePort(builder.Configuration);
        var bindHost = ResolveBindHost(builder.Configuration);
        var autoOpenBrowser = builder.Configuration.GetValue("StrataFi:AutoOpenBrowser", true);
        var dataDirSetting = builder.Configuration.GetValue<string>("StrataFi:DataDirectory") ?? "data";

        // Single-Instance-Schutz: Wenn StrataFi bereits läuft, nur die lokale Web-Oberfläche öffnen
        using var singleInstanceMutex = new Mutex(true, @"Local\StrataFiControllerMutex", out var isFirstInstance);
        if (!isFirstInstance)
        {
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = $"http://localhost:{port}",
                    UseShellExecute = true,
                });
            }
            catch
            {
                // Ignorieren
            }
            return;
        }

        var startedAtUtc = DateTimeOffset.UtcNow;
        var baseDir = AppContext.BaseDirectory;
        var stateStore = new ClusterStateStore(baseDir, dataDirSetting);
        var authService = new LocalAuthService(stateStore);
        var hardwareService = new MikroTikHardwareService(stateStore);
        var webhookService = new WebhookAlertService(stateStore.DataDirectory);

        builder.WebHost.ConfigureKestrel(kestrel =>
        {
            kestrel.AddServerHeader = false;
            kestrel.Limits.MaxRequestBodySize = MaxBodyBytes;

            if (string.Equals(bindHost, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(bindHost, "localhost", StringComparison.OrdinalIgnoreCase))
            {
                kestrel.ListenLocalhost(port);
            }
            else
            {
                kestrel.ListenAnyIP(port);
            }
        });

        builder.Services.Configure<JsonOptions>(o =>
        {
            o.SerializerOptions.PropertyNameCaseInsensitive = true;
        });

        var app = builder.Build();

        // Strenge Backend-API-Zugriffskontrolle (Bearer-Token auf allen schreibenden & Hardware-/Alert-Endpunkten)
        app.Use(async (ctx, next) =>
        {
            var reqPath = ctx.Request.Path.Value ?? string.Empty;
            if (!reqPath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase) || !authService.IsAdminConfigured)
            {
                await next();
                return;
            }

            if (reqPath is "/api/auth/login" or "/api/auth/logout" or "/api/auth/status"
                or "/api/health" or "/api/security/pqc-status" or "/api/controller/info" or "/api/controller/version")
            {
                await next();
                return;
            }

            var isMutating = HttpMethods.IsPost(ctx.Request.Method) || HttpMethods.IsPut(ctx.Request.Method)
                || HttpMethods.IsPatch(ctx.Request.Method) || HttpMethods.IsDelete(ctx.Request.Method);
            var isProtected = reqPath.StartsWith("/api/hardware/", StringComparison.OrdinalIgnoreCase)
                || reqPath.StartsWith("/api/alerts/", StringComparison.OrdinalIgnoreCase)
                || reqPath.StartsWith("/api/backup/", StringComparison.OrdinalIgnoreCase);

            if (!isMutating && !isProtected)
            {
                await next();
                return;
            }

            var authHeader = ctx.Request.Headers.Authorization.ToString();
            var token = authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
                ? authHeader[7..].Trim()
                : string.Empty;
            var verified = authService.VerifySessionToken(token);
            if (!verified.Valid)
            {
                ctx.Response.StatusCode = 401;
                await ctx.Response.WriteAsJsonAsync(new
                {
                    ok = false,
                    authRequired = true,
                    error = "Zugriff verweigert: Gültiges Administrator-Token im Authorization-Header erforderlich."
                });
                return;
            }

            await next();
        });

        // 0. Authentifizierung (PBKDF2-SHA512 + HMAC-SHA512 Bearer-Token + Brute-Force-Rate-Limit)
        app.MapGet("/api/auth/status", (HttpContext ctx) =>
        {
            var configured = authService.IsAdminConfigured;
            var authHeader = ctx.Request.Headers.Authorization.ToString();
            var token = authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? authHeader[7..].Trim() : string.Empty;
            var verified = authService.VerifySessionToken(token);
            return Results.Ok(new
            {
                authConfigured = configured,
                authenticated = !configured || verified.Valid,
                username = verified.Username,
                signatureAlgorithm = "HMAC-SHA512",
                expiresAt = verified.ExpiresAt,
            });
        });

        app.MapPost("/api/auth/login", (HttpContext ctx, LoginRequest? req) =>
        {
            if (req is null) return Results.BadRequest(new { error = "Ungültige Anmeldeanfrage." });
            var ip = ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            var res = authService.Authenticate(req.Username ?? string.Empty, req.Password ?? string.Empty, ip);
            if (!res.Ok)
                return Results.Json(new { error = res.Error, retryAfterSec = res.RetryAfterSec }, statusCode: res.StatusCode);

            return Results.Ok(new
            {
                ok = true,
                token = res.Token,
                username = res.Username,
                algorithm = "HMAC-SHA512",
                expiresAt = res.ExpiresAt,
            });
        });

        app.MapPost("/api/auth/logout", (HttpContext ctx) =>
        {
            var authHeader = ctx.Request.Headers.Authorization.ToString();
            var token = authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? authHeader[7..].Trim() : string.Empty;
            authService.RevokeSessionToken(token);
            return Results.Ok(new { ok = true });
        });

        // 1. Laufzeit- & Host-Informationen für das StrataFi Frontend
        app.MapGet("/api/controller/info", async (CancellationToken ct) =>
        {
            var (bytes, lastSavedAt) = stateStore.GetStorageStats();
            return Results.Ok(new
            {
                brand = "StrataFi Controller",
                version = "1.12.0",
                iteration = 13,
                platform = "win32",
                arch = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(),
                hostname = Environment.MachineName,
                nodeVersion = $".NET {Environment.Version}",
                bindHost,
                port,
                mode = app.Environment.IsProduction() ? "production" : "development",
                uptimeSeconds = (long)(DateTimeOffset.UtcNow - startedAtUtc).TotalSeconds,
                localUrls = LanDiscoveryService.GetLocalLanUrls(port),
                dataFile = "data/stratafi-cluster.json",
                storageBytes = bytes,
                lastSavedAt,
                adminConfigured = authService.IsAdminConfigured,
                authEnforced = authService.IsAdminConfigured,
                hardwareCredsConfigured = await hardwareService.HasDefaultCredentialsAsync(ct),
            });
        });

        // 2. First-Run-Setup: Lokales Admin-Konto mit PBKDF2-SHA512 auf dem Server sichern
        app.MapPost("/api/controller/setup", async (SetupRequest? req, CancellationToken ct) =>
        {
            if (req is null)
                return Results.BadRequest(new { error = "Ungültige Setup-Anfrage." });

            var result = await authService.CompleteInitialSetupAsync(req, ct);
            if (!result.Ok)
                return Results.BadRequest(new { error = result.Error });

            return Results.Ok(new
            {
                ok = true,
                adminConfigured = result.AdminConfigured,
                controllerName = result.ControllerName,
                adminUsername = result.AdminUsername,
            });
        });

        // 3. Persistierten Cluster-Zustand laden / speichern / zurücksetzen
        app.MapGet("/api/cluster/state", async (CancellationToken ct) =>
        {
            try
            {
                var (exists, state) = await stateStore.ReadAsync(ct);
                return Results.Ok(new { exists, state });
            }
            catch
            {
                return Results.Problem("Cluster-Speicher konnte nicht gelesen werden.", statusCode: 500);
            }
        });

        app.MapPut("/api/cluster/state", async (JsonObject? payload, CancellationToken ct) =>
        {
            if (payload is null)
                return Results.BadRequest(new { error = "Ungültiges Cluster-Konfigurationsformat." });

            try
            {
                var (ok, bytes, savedAt) = await stateStore.WriteFilteredAsync(payload, ct);
                if (!ok)
                    return Results.BadRequest(new { error = "Keine zulässigen Konfigurationsfelder enthalten." });

                return Results.Ok(new { ok = true, savedAt, bytes });
            }
            catch
            {
                return Results.Problem("Cluster-Speicher konnte nicht geschrieben werden.", statusCode: 500);
            }
        });

        app.MapDelete("/api/cluster/state", async (CancellationToken ct) =>
        {
            try
            {
                await stateStore.ResetAsync(ct);
                return Results.Ok(new { ok = true });
            }
            catch
            {
                return Results.Problem("Cluster-Speicher konnte nicht zurückgesetzt werden.", statusCode: 500);
            }
        });

        // 4. Echte MikroTik Hardware-Schnittstellen (MNDP UDP 5678 + RouterOS v7 REST API)
        app.MapGet("/api/hardware/credentials", async (CancellationToken ct) =>
            Results.Ok(await hardwareService.GetCredentialsSummaryAsync(ct)));

        app.MapPost("/api/hardware/credentials", async (JsonObject? body, CancellationToken ct) =>
        {
            if (body is null) return Results.BadRequest(new { error = "Ungültige Zugangsdaten-Anfrage." });
            await hardwareService.SaveCredentialsAsync(
                switchId: body["switchId"]?.GetValue<string>(),
                username: body["username"]?.GetValue<string>(),
                password: body["password"]?.GetValue<string>(),
                protocol: body["protocol"]?.GetValue<string>(),
                port: body["port"] is JsonValue pv && pv.TryGetValue<int>(out var p) ? p : null,
                verifyTls: body["verifyTls"] is JsonValue tv && tv.TryGetValue<bool>(out var vt) ? vt : null,
                ct: ct);
            return Results.Ok(new { ok = true, summary = await hardwareService.GetCredentialsSummaryAsync(ct) });
        });

        app.MapPost("/api/hardware/discover", async (CancellationToken ct) =>
            Results.Ok(await MikroTikDiscoveryService.DiscoverAsync(1800, ct)));

        app.MapPost("/api/hardware/probe", async (JsonObject? body, CancellationToken ct) =>
        {
            if (body is null) return Results.BadRequest(new { error = "Ungültige Probe-Anfrage." });
            var ip = body["ip"]?.GetValue<string>()?.Trim() ?? string.Empty;
            var (validIp, ipErr) = MikroTikHardwareService.ValidateSwitchIp(ip);
            if (!validIp) return Results.BadRequest(new { error = ipErr });

            var (_, stored) = await stateStore.ReadAsync(ct);
            var storedApi = stored?["apiConfig"] as JsonObject;
            var storedSnmp = stored?["snmpConfig"] as JsonObject;

            var protocol = body["protocol"]?.GetValue<string>() is "http" ? "http" : "https";
            var apiPort = body["port"] is JsonValue pVal && pVal.TryGetValue<int>(out var parsedP) && parsedP is >= 1 and <= 65535
                ? parsedP : (protocol == "https" ? 443 : 80);
            var username = body["username"]?.GetValue<string>()?.Trim();
            var password = body["password"]?.GetValue<string>() ?? string.Empty;
            var verifyTls = body["verifyTls"] is JsonValue vVal && vVal.TryGetValue<bool>(out var vt) && vt;

            var tempSw = new JsonObject
            {
                ["id"] = "__probe__",
                ["ip"] = ip,
                ["apiProtocol"] = protocol,
                ["apiPort"] = apiPort,
                ["apiUsername"] = username,
            };
            var resolved = await hardwareService.ResolveTargetAsync(tempSw, storedApi, ct);
            var target = !string.IsNullOrEmpty(password)
                ? new SwitchConnectionTarget(ip, protocol, apiPort, string.IsNullOrWhiteSpace(username) ? resolved.Username : username, password, verifyTls)
                : resolved with { Ip = ip, Protocol = protocol, Port = apiPort, VerifyTls = verifyTls };

            try
            {
                var (swObj, snmpObj, pollMs) = await hardwareService.ProbeAndPollAsync(
                    target,
                    existingSwitch: null,
                    siteId: body["siteId"]?.GetValue<string>() ?? "site-primary",
                    role: body["role"]?.GetValue<string>(),
                    locationRack: body["locationRack"]?.GetValue<string>(),
                    uplinkSwitchId: body["uplinkSwitchId"]?.GetValue<string>(),
                    snmpConfig: storedSnmp,
                    ct: ct);

                if (!string.IsNullOrEmpty(password))
                {
                    await hardwareService.SaveCredentialsAsync(
                        swObj["id"]?.GetValue<string>(),
                        target.Username,
                        password,
                        protocol,
                        apiPort,
                        verifyTls,
                        ct);
                }

                return Results.Ok(new { ok = true, sw = swObj, snmpMetrics = snmpObj, pollDurationMs = pollMs });
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502);
            }
        });

        app.MapPost("/api/hardware/poll", async (JsonObject? body, CancellationToken ct) =>
        {
            var (_, stored) = await stateStore.ReadAsync(ct);
            var switchesArr = (body?["switches"] as JsonArray) ?? (stored?["switches"] as JsonArray) ?? new JsonArray();
            var apiCfg = (body?["apiConfig"] as JsonObject) ?? (stored?["apiConfig"] as JsonObject);
            var snmpCfg = (body?["snmpConfig"] as JsonObject) ?? (stored?["snmpConfig"] as JsonObject);

            var tasks = switchesArr.OfType<JsonObject>().Select(async swObj =>
            {
                var swId = swObj["id"]?.GetValue<string>() ?? string.Empty;
                try
                {
                    var target = await hardwareService.ResolveTargetAsync(swObj, apiCfg, ct);
                    var (updatedSw, snmpObj, pollMs) = await hardwareService.ProbeAndPollAsync(
                        target, swObj, swObj["siteId"]?.GetValue<string>() ?? "site-primary",
                        null, null, null, snmpCfg, ct);
                    return (object)new { switchId = swId, ok = true, sw = updatedSw, snmpMetrics = snmpObj, pollDurationMs = pollMs };
                }
                catch (Exception ex)
                {
                    return (object)new { switchId = swId, ok = false, error = ex.Message };
                }
            });

            var results = await Task.WhenAll(tasks);
            return Results.Ok(new { polledAt = DateTime.UtcNow.ToString("O"), results });
        });

        async Task<(JsonObject? Sw, SwitchConnectionTarget? Target, JsonObject? Stored, JsonObject? ApiCfg)> ResolveSwitchAsync(
            string id, JsonObject? body, CancellationToken ct)
        {
            var (_, stored) = await stateStore.ReadAsync(ct);
            var swObj = (body?["sw"] as JsonObject)
                ?? (stored?["switches"] as JsonArray)?.OfType<JsonObject>()
                    .FirstOrDefault(s => string.Equals(s["id"]?.GetValue<string>(), id, StringComparison.Ordinal));
            if (swObj is null) return (null, null, stored, null);
            var apiCfg = (body?["apiConfig"] as JsonObject) ?? (stored?["apiConfig"] as JsonObject);
            var target = await hardwareService.ResolveTargetAsync(swObj, apiCfg, ct);
            return (swObj, target, stored, apiCfg);
        }

        app.MapPost("/api/hardware/switches/{id}/port", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var portName = body?["portName"]?.GetValue<string>();
            var patch = body?["patch"] as JsonObject;
            if (string.IsNullOrWhiteSpace(portName) || patch is null)
                return Results.BadRequest(new { error = "portName und patch sind erforderlich." });
            var (swObj, target, _, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                await hardwareService.ApplyPortPatchAsync(target, portName, patch, ct);
                return Results.Ok(new { ok = true });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapPost("/api/hardware/switches/{id}/poe-cycle", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var portName = body?["portName"]?.GetValue<string>();
            if (string.IsNullOrWhiteSpace(portName)) return Results.BadRequest(new { error = "portName ist erforderlich." });
            var (swObj, target, _, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                await hardwareService.PowerCyclePoeAsync(target, portName, ct);
                return Results.Ok(new { ok = true });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapPost("/api/hardware/switches/{id}/reset-counters", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var portName = body?["portName"]?.GetValue<string>();
            if (string.IsNullOrWhiteSpace(portName)) return Results.BadRequest(new { error = "portName ist erforderlich." });
            var (swObj, target, _, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                await hardwareService.ResetPortCountersAsync(target, portName, ct);
                return Results.Ok(new { ok = true });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapPost("/api/hardware/switches/{id}/sync", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var (swObj, target, stored, apiCfg) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                var vlans = (body?["vlans"] as JsonArray) ?? (stored?["vlans"] as JsonArray) ?? new JsonArray();
                var autoBackup = apiCfg?["autoBackupBeforePush"] is JsonValue bv && bv.TryGetValue<bool>(out var ab) && ab;
                var prevSw = (stored?["switches"] as JsonArray)?.OfType<JsonObject>()
                    .FirstOrDefault(s => string.Equals(s["id"]?.GetValue<string>(), id, StringComparison.Ordinal)) ?? swObj;
                var snapshot = hardwareService.SaveRollbackSnapshot(prevSw, (stored?["vlans"] as JsonArray) ?? vlans, "Pre-Sync Snapshot");
                var (backupCreated, appliedVlans) = await hardwareService.SyncClusterConfigAsync(target, swObj, vlans, autoBackup, ct);
                return Results.Ok(new { ok = true, backupCreated, appliedVlans, snapshot });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapPost("/api/hardware/switches/{id}/diff", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var (swObj, target, stored, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                var vlans = (body?["vlans"] as JsonArray) ?? (stored?["vlans"] as JsonArray) ?? new JsonArray();
                var diff = await hardwareService.ComputeLiveDiffAsync(target, swObj, vlans, ct);
                return Results.Ok(new { ok = true, diff });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapGet("/api/hardware/switches/{id}/snapshots", (string id) =>
            Results.Ok(new { ok = true, switchId = id, snapshots = hardwareService.ListRollbackSnapshots(id) }));

        app.MapPost("/api/hardware/switches/{id}/rollback", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var snapshotId = body?["snapshotId"]?.GetValue<string>();
            if (string.IsNullOrWhiteSpace(snapshotId)) return Results.BadRequest(new { ok = false, error = "snapshotId ist erforderlich." });
            var snapDoc = hardwareService.LoadRollbackSnapshot(id, snapshotId);
            if (snapDoc is null) return Results.NotFound(new { ok = false, error = "Rollback-Snapshot nicht gefunden." });
            var (swObj, target, stored, _) = await ResolveSwitchAsync(id, body, ct);
            if (target is null) return Results.NotFound(new { ok = false, error = "Switch nicht gefunden." });
            try
            {
                if (swObj is not null)
                    hardwareService.SaveRollbackSnapshot(swObj, (stored?["vlans"] as JsonArray) ?? new JsonArray(), "Vor 1-Klick-Rollback");
                var outcome = await hardwareService.RollbackSwitchAsync(target, snapDoc, ct);
                return Results.Ok(outcome);
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        // 5. Konfigurierbare Echtzeit-Webhooks (ntfy, Gotify, Discord, Teams, Slack, Generic)
        app.MapGet("/api/alerts/webhooks", () =>
        {
            var (targets, deliveryHistory) = webhookService.ListPublicState();
            return Results.Ok(new { ok = true, targets, deliveryHistory });
        });

        app.MapPost("/api/alerts/webhooks", (WebhookUpsertRequest? req) =>
        {
            if (req is null) return Results.BadRequest(new { ok = false, error = "Ungültige Webhook-Konfiguration." });
            var res = webhookService.UpsertTarget(req);
            if (!res.Ok) return Results.BadRequest(new { ok = false, error = res.Error });
            var (targets, deliveryHistory) = webhookService.ListPublicState();
            return Results.Ok(new { ok = true, target = res.Target, targets, deliveryHistory });
        });

        app.MapDelete("/api/alerts/webhooks/{id}", (string id) =>
        {
            if (!webhookService.DeleteTarget(id))
                return Results.NotFound(new { ok = false, error = "Webhook-Ziel nicht gefunden." });
            var (targets, deliveryHistory) = webhookService.ListPublicState();
            return Results.Ok(new { ok = true, targets, deliveryHistory });
        });

        app.MapPost("/api/alerts/webhooks/{id}/test", async (string id, CancellationToken ct) =>
        {
            var res = await webhookService.SendTestAlertAsync(id, ct);
            if (!res.Ok || res.Delivery is null)
                return Results.NotFound(new { ok = false, error = res.Error });
            var (targets, deliveryHistory) = webhookService.ListPublicState();
            return Results.Json(new { ok = res.Delivery.Ok, delivery = res.Delivery, targets, deliveryHistory },
                statusCode: res.Delivery.Ok ? 200 : 502);
        });

        app.MapPost("/api/hardware/switches/{id}/reboot", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var (swObj, target, _, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                await hardwareService.RebootAsync(target, ct);
                return Results.Ok(new { ok = true });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapPost("/api/hardware/switches/{id}/upgrade", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var (swObj, target, _, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                var withBackup = body?["withPreRebootBackup"] is JsonValue bv && bv.TryGetValue<bool>(out var wb) && wb;
                var backupCreated = await hardwareService.UpgradeAsync(target, withBackup, swObj["name"]?.GetValue<string>() ?? "switch", ct);
                return Results.Ok(new { ok = true, backupCreated, message = "RouterOS Update auf Hardware angestoßen." });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        app.MapPost("/api/hardware/switches/{id}/storm-control", async (string id, JsonObject? body, CancellationToken ct) =>
        {
            var portName = body?["portName"]?.GetValue<string>();
            if (string.IsNullOrWhiteSpace(portName)) return Results.BadRequest(new { error = "portName ist erforderlich." });
            var (swObj, target, _, _) = await ResolveSwitchAsync(id, body, ct);
            if (swObj is null || target is null) return Results.NotFound(new { error = "Switch nicht gefunden." });
            try
            {
                await hardwareService.MitigateStormAsync(target, portName, ct);
                return Results.Ok(new { ok = true });
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 502); }
        });

        // Statische React/Vite-Web-Oberfläche aus wwwroot/ ausliefern (SPA-Fallback)
        app.UseDefaultFiles();
        app.UseStaticFiles();
        app.MapFallbackToFile("index.html");

        // Kestrel im Hintergrund starten, während das Windows System-Tray auf dem STA-Thread läuft
        try
        {
            app.StartAsync().GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"StrataFi Controller konnte Port {port} nicht binden.\n\nDetail: {ex.Message}",
                "StrataFi Controller (Windows x64)",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return;
        }

        var localUrls = LanDiscoveryService.GetLocalLanUrls(port);
        using var trayContext = new TrayApplicationContext(
            port,
            stateStore.DataDirectory,
            localUrls,
            autoOpenBrowser,
            async () => await app.StopAsync());

        Application.Run(trayContext);
    }

    private static int ResolvePort(IConfiguration config)
    {
        var envPort = Environment.GetEnvironmentVariable("STRATAFI_PORT")
            ?? Environment.GetEnvironmentVariable("PORT");
        if (int.TryParse(envPort, out var parsedEnv) && parsedEnv is >= 1024 and <= 65535)
            return parsedEnv;

        var cfgPort = config.GetValue("StrataFi:Port", 3000);
        return cfgPort is >= 1024 and <= 65535 ? cfgPort : 3000;
    }

    private static string ResolveBindHost(IConfiguration config)
    {
        var raw = Environment.GetEnvironmentVariable("STRATAFI_HOST")
            ?? config.GetValue<string>("StrataFi:BindHost")
            ?? "0.0.0.0";

        return string.Equals(raw.Trim(), "127.0.0.1", StringComparison.OrdinalIgnoreCase)
            ? "127.0.0.1"
            : "0.0.0.0";
    }
}
