using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace StrataFi.Controller.Services;

public sealed record SetupRequest(
    string? ControllerName,
    string? AdminUsername,
    string? AdminPassword);

public sealed record LoginRequest(
    string? Username,
    string? Password);

public sealed record SessionTokenResult(
    bool Valid,
    string? Username = null,
    string? ExpiresAt = null);

public sealed class LocalAuthService
{
    private const int Iterations = 210_000;
    private const int SaltBytes = 16;
    private const int KeyBytes = 64;
    private const int MaxLoginAttempts = 5;
    private static readonly TimeSpan LoginWindow = TimeSpan.FromMinutes(10);

    private readonly ClusterStateStore _store;
    private readonly SemaphoreSlim _authLock = new(1, 1);
    private readonly string _authFilePath;
    private readonly string _signingKeyPath;
    private readonly byte[] _signingKey;
    private readonly ConcurrentDictionary<string, DateTimeOffset> _revokedTokens = new();
    private readonly ConcurrentDictionary<string, (int Count, DateTimeOffset ResetAt)> _loginAttempts = new();

    public LocalAuthService(ClusterStateStore store)
    {
        _store = store;
        _authFilePath = _store.EnsureConfinedPath("stratafi-auth.json");
        _signingKeyPath = _store.EnsureConfinedPath("stratafi-session-key.bin");
        _signingKey = LoadOrCreateSigningKey();
    }

    public bool IsAdminConfigured => File.Exists(_authFilePath);

    private byte[] LoadOrCreateSigningKey()
    {
        try
        {
            Directory.CreateDirectory(_store.DataDirectory);
            if (File.Exists(_signingKeyPath))
            {
                var existing = File.ReadAllBytes(_signingKeyPath);
                if (existing.Length >= 64) return existing;
            }
            var created = RandomNumberGenerator.GetBytes(64);
            File.WriteAllBytes(_signingKeyPath, created);
            return created;
        }
        catch
        {
            return RandomNumberGenerator.GetBytes(64);
        }
    }

    public async Task<(bool Ok, string? Error, bool AdminConfigured, string ControllerName, string AdminUsername)>
        CompleteInitialSetupAsync(SetupRequest request, CancellationToken ct = default)
    {
        var username = (request.AdminUsername ?? string.Empty).Trim();
        var password = request.AdminPassword ?? string.Empty;
        var controllerName = (request.ControllerName ?? "StrataFi Controller").Trim();
        if (controllerName.Length > 80)
            controllerName = controllerName[..80];
        if (string.IsNullOrWhiteSpace(controllerName))
            controllerName = "StrataFi Controller";

        if (username.Length < 2 || username.Length > 48)
        {
            return (false, "Benutzername muss zwischen 2 und 48 Zeichen lang sein.", IsAdminConfigured, controllerName, username);
        }

        if (password.Length > 0 && (password.Length < 8 || password.Length > 128))
        {
            return (false, "Passwort muss zwischen 8 und 128 Zeichen lang sein.", IsAdminConfigured, controllerName, username);
        }

        await _authLock.WaitAsync(ct);
        try
        {
            if (password.Length > 0 && File.Exists(_authFilePath))
            {
                return (true, null, true, controllerName, username);
            }

            if (password.Length >= 8)
            {
                Directory.CreateDirectory(_store.DataDirectory);
                var salt = RandomNumberGenerator.GetBytes(SaltBytes);
                var hash = Rfc2898DeriveBytes.Pbkdf2(
                    Encoding.UTF8.GetBytes(password),
                    salt,
                    Iterations,
                    HashAlgorithmName.SHA512,
                    KeyBytes);

                var record = new AuthRecord(
                    ControllerName: controllerName,
                    AdminUsername: username,
                    Algorithm: "PBKDF2-SHA512",
                    Iterations: Iterations,
                    SaltHex: Convert.ToHexString(salt).ToLowerInvariant(),
                    PasswordHashHex: Convert.ToHexString(hash).ToLowerInvariant(),
                    CreatedAtUtc: DateTime.UtcNow.ToString("O"));

                var json = JsonSerializer.Serialize(record, new JsonSerializerOptions { WriteIndented = true });
                var tmpPath = _store.EnsureConfinedPath($"stratafi-auth.{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}.tmp");
                await File.WriteAllTextAsync(tmpPath, json, Encoding.UTF8, ct);
                File.Move(tmpPath, _authFilePath, overwrite: true);
            }

            return (true, null, File.Exists(_authFilePath), controllerName, username);
        }
        finally
        {
            _authLock.Release();
        }
    }

    public (int StatusCode, bool Ok, string? Token, string? Username, string? ExpiresAt, string? Error, int? RetryAfterSec)
        Authenticate(string username, string password, string clientIp)
    {
        if (!File.Exists(_authFilePath))
        {
            return (400, false, null, null, null, "Kein lokales Admin-Passwort konfiguriert.", null);
        }

        var now = DateTimeOffset.UtcNow;
        if (_loginAttempts.TryGetValue(clientIp, out var attempt) && attempt.ResetAt > now && attempt.Count >= MaxLoginAttempts)
        {
            var retrySec = (int)Math.Ceiling((attempt.ResetAt - now).TotalSeconds);
            return (429, false, null, null, null,
                $"Zu viele fehlgeschlagene Anmeldeversuche. Bitte in {retrySec} Sekunden erneut versuchen.", retrySec);
        }

        try
        {
            var raw = File.ReadAllText(_authFilePath, Encoding.UTF8);
            var record = JsonSerializer.Deserialize<AuthRecord>(raw);
            if (record is null)
                return (500, false, null, null, null, "Ungültige Admin-Konfiguration.", null);

            var userOk = string.Equals(username.Trim(), record.AdminUsername, StringComparison.OrdinalIgnoreCase);
            var passOk = VerifyPasswordAgainstRecord(password, record);

            if (!userOk || !passOk)
            {
                var nextCount = attempt.ResetAt > now ? attempt.Count + 1 : 1;
                var resetAt = attempt.ResetAt > now ? attempt.ResetAt : now.Add(LoginWindow);
                _loginAttempts[clientIp] = (nextCount, resetAt);
                return (401, false, null, null, null, "Ungültiger Benutzername oder Passwort.", null);
            }

            _loginAttempts.TryRemove(clientIp, out _);
            var (token, expiresAt) = IssueSessionToken(record.AdminUsername, TimeSpan.FromHours(24));
            return (200, true, token, record.AdminUsername, expiresAt, null, null);
        }
        catch
        {
            return (500, false, null, null, null, "Anmeldung fehlgeschlagen.", null);
        }
    }

    public (string Token, string ExpiresAt) IssueSessionToken(string username, TimeSpan ttl)
    {
        var exp = DateTimeOffset.UtcNow.Add(ttl);
        var payloadObj = new SessionPayload(
            Sub: username,
            Exp: exp.ToUnixTimeSeconds(),
            Jti: Convert.ToHexString(RandomNumberGenerator.GetBytes(12)).ToLowerInvariant());
        var payloadB64 = Base64UrlEncode(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payloadObj)));
        using var hmac = new HMACSHA512(_signingKey);
        var sigBytes = hmac.ComputeHash(Encoding.UTF8.GetBytes(payloadB64));
        var sigB64 = Base64UrlEncode(sigBytes);
        return ($"sfi1.{payloadB64}.{sigB64}", exp.ToString("O"));
    }

    public SessionTokenResult VerifySessionToken(string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return new SessionTokenResult(false);
        var parts = token.Split('.');
        if (parts.Length != 3 || parts[0] != "sfi1") return new SessionTokenResult(false);

        try
        {
            using var hmac = new HMACSHA512(_signingKey);
            var expectedSig = hmac.ComputeHash(Encoding.UTF8.GetBytes(parts[1]));
            var actualSig = Base64UrlDecode(parts[2]);
            if (actualSig.Length != expectedSig.Length || !CryptographicOperations.FixedTimeEquals(actualSig, expectedSig))
                return new SessionTokenResult(false);

            var payloadJson = Encoding.UTF8.GetString(Base64UrlDecode(parts[1]));
            var payload = JsonSerializer.Deserialize<SessionPayload>(payloadJson);
            if (payload is null || string.IsNullOrWhiteSpace(payload.Sub))
                return new SessionTokenResult(false);

            if (_revokedTokens.ContainsKey(payload.Jti))
                return new SessionTokenResult(false);

            var exp = DateTimeOffset.FromUnixTimeSeconds(payload.Exp);
            if (exp <= DateTimeOffset.UtcNow)
                return new SessionTokenResult(false);

            return new SessionTokenResult(true, payload.Sub, exp.ToString("O"));
        }
        catch
        {
            return new SessionTokenResult(false);
        }
    }

    public void RevokeSessionToken(string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return;
        var parts = token.Split('.');
        if (parts.Length != 3 || parts[0] != "sfi1") return;
        try
        {
            var payloadJson = Encoding.UTF8.GetString(Base64UrlDecode(parts[1]));
            var payload = JsonSerializer.Deserialize<SessionPayload>(payloadJson);
            if (payload is not null && !string.IsNullOrWhiteSpace(payload.Jti))
            {
                _revokedTokens[payload.Jti] = DateTimeOffset.FromUnixTimeSeconds(payload.Exp);
            }
        }
        catch
        {
            // ignore
        }
    }

    public bool VerifyPassword(string candidatePassword)
    {
        if (!File.Exists(_authFilePath) || string.IsNullOrEmpty(candidatePassword))
            return false;

        try
        {
            var raw = File.ReadAllText(_authFilePath, Encoding.UTF8);
            var record = JsonSerializer.Deserialize<AuthRecord>(raw);
            return record is not null && VerifyPasswordAgainstRecord(candidatePassword, record);
        }
        catch
        {
            return false;
        }
    }

    private static bool VerifyPasswordAgainstRecord(string candidatePassword, AuthRecord record)
    {
        if (string.IsNullOrEmpty(candidatePassword)) return false;
        var salt = Convert.FromHexString(record.SaltHex);
        var expected = Convert.FromHexString(record.PasswordHashHex);
        var actual = Rfc2898DeriveBytes.Pbkdf2(
            Encoding.UTF8.GetBytes(candidatePassword),
            salt,
            record.Iterations,
            HashAlgorithmName.SHA512,
            expected.Length);
        return CryptographicOperations.FixedTimeEquals(actual, expected);
    }

    private static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] Base64UrlDecode(string input)
    {
        var padded = input.Replace('-', '+').Replace('_', '/');
        switch (padded.Length % 4)
        {
            case 2: padded += "=="; break;
            case 3: padded += "="; break;
        }
        return Convert.FromBase64String(padded);
    }

    private sealed record SessionPayload(string Sub, long Exp, string Jti);

    private sealed record AuthRecord(
        string ControllerName,
        string AdminUsername,
        string Algorithm,
        int Iterations,
        string SaltHex,
        string PasswordHashHex,
        string CreatedAtUtc);
}

