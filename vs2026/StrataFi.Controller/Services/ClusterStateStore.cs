using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace StrataFi.Controller.Services;

public sealed class ClusterStateStore
{
    private static readonly HashSet<string> AllowedStateKeys = new(StringComparer.Ordinal)
    {
        "sites",
        "switches",
        "vlans",
        "profiles",
        "events",
        "maintenanceWindows",
        "apiConfig",
        "snmpConfig",
        "setupProfile",
        "darkMode",
    };

    private static readonly JsonSerializerOptions WriteOptions = new()
    {
        WriteIndented = true,
    };

    private readonly SemaphoreSlim _ioLock = new(1, 1);
    public string DataDirectory { get; }
    public string StateFilePath { get; }

    public ClusterStateStore(string baseDirectory, string relativeDataDir = "data")
    {
        var normalizedBase = Path.GetFullPath(baseDirectory);
        var resolvedDir = Path.GetFullPath(Path.Combine(normalizedBase, relativeDataDir));
        var baseBoundary = normalizedBase.EndsWith(Path.DirectorySeparatorChar)
            ? normalizedBase
            : normalizedBase + Path.DirectorySeparatorChar;

        if (!resolvedDir.StartsWith(baseBoundary, StringComparison.OrdinalIgnoreCase)
            && !string.Equals(resolvedDir, normalizedBase, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Ungültiges Controller-Datenverzeichnis.");
        }

        DataDirectory = resolvedDir;
        StateFilePath = EnsureConfinedPath("stratafi-cluster.json");
    }

    public string EnsureConfinedPath(string fileName)
    {
        var fullPath = Path.GetFullPath(Path.Combine(DataDirectory, fileName));
        var dirBoundary = DataDirectory.EndsWith(Path.DirectorySeparatorChar)
            ? DataDirectory
            : DataDirectory + Path.DirectorySeparatorChar;

        if (!fullPath.StartsWith(dirBoundary, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Pfad liegt außerhalb des Controller-Datenverzeichnisses.");
        }

        return fullPath;
    }

    public (long Bytes, string? LastSavedAt) GetStorageStats()
    {
        if (!File.Exists(StateFilePath))
            return (0, null);

        var info = new FileInfo(StateFilePath);
        return (info.Length, info.LastWriteTimeUtc.ToString("O"));
    }

    public async Task<(bool Exists, JsonObject? State)> ReadAsync(CancellationToken ct = default)
    {
        await _ioLock.WaitAsync(ct);
        try
        {
            if (!File.Exists(StateFilePath))
                return (false, null);

            var raw = await File.ReadAllTextAsync(StateFilePath, Encoding.UTF8, ct);
            var parsed = JsonNode.Parse(raw) as JsonObject;
            return parsed is not null ? (true, parsed) : (false, null);
        }
        finally
        {
            _ioLock.Release();
        }
    }

    public async Task<(bool Ok, int Bytes, string? SavedAt)> WriteFilteredAsync(
        JsonObject incoming,
        CancellationToken ct = default)
    {
        var cleaned = new JsonObject();
        foreach (var kv in incoming)
        {
            if (AllowedStateKeys.Contains(kv.Key))
            {
                cleaned[kv.Key] = kv.Value?.DeepClone();
            }
        }

        if (cleaned.Count == 0)
            return (false, 0, null);

        var serialized = cleaned.ToJsonString(WriteOptions);
        var byteCount = Encoding.UTF8.GetByteCount(serialized);

        await _ioLock.WaitAsync(ct);
        try
        {
            Directory.CreateDirectory(DataDirectory);
            var tmpPath = EnsureConfinedPath($"stratafi-cluster.{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}.tmp");
            await File.WriteAllTextAsync(tmpPath, serialized, Encoding.UTF8, ct);
            File.Move(tmpPath, StateFilePath, overwrite: true);
            return (true, byteCount, DateTime.UtcNow.ToString("O"));
        }
        finally
        {
            _ioLock.Release();
        }
    }

    public async Task ResetAsync(CancellationToken ct = default)
    {
        await _ioLock.WaitAsync(ct);
        try
        {
            if (File.Exists(StateFilePath))
            {
                File.Delete(StateFilePath);
            }
        }
        finally
        {
            _ioLock.Release();
        }
    }
}
