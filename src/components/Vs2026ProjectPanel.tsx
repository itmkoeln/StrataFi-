import React, { useEffect, useState } from 'react';
import { Check, Code2, Copy, Download, FileCode2, FolderTree } from 'lucide-react';
import { downloadTextFile } from '../utils/routerosGenerator';

interface Vs2026ProjectFile {
  path: string;
  language: string;
  bytes: number;
  content: string;
}

interface Vs2026ProjectManifest {
  ide: string;
  solution: string;
  targetFramework: string;
  runtimeIdentifier: string;
  platformTarget: string;
  languageVersion: string;
  files: Vs2026ProjectFile[];
}

function toUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function buildVs2026ExtractorScript(files: Vs2026ProjectFile[]): string {
  const entries = files
    .map((f) => {
      const winPath = f.path.replace(/\//g, '\\');
      const b64 = toUtf8Base64(f.content);
      return `  @{ Path = '${winPath.replace(/'/g, "''")}'; Base64 = '${b64}' }`;
    })
    .join(',\r\n');

  return [
    '#Requires -Version 5.1',
    '<#',
    '  StrataFi Controller — Visual Studio 2026 (Windows x64 / .NET 10) Projekt-Export',
    '  Erzeugt die vollstaendige Solution unter .\\vs2026\\StrataFi.Controller.slnx',
    '#>',
    'param(',
    '  [string]$TargetRoot = (Join-Path $PSScriptRoot "vs2026")',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    '$files = @(',
    entries,
    ')',
    '',
    'foreach ($item in $files) {',
    '  $dest = Join-Path $TargetRoot $item.Path',
    '  $dir = Split-Path -Parent $dest',
    '  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }',
    '  $raw = [System.Convert]::FromBase64String($item.Base64)',
    '  [System.IO.File]::WriteAllBytes($dest, $raw)',
    '}',
    '',
    'Write-Host ""',
    'Write-Host "StrataFi Visual Studio 2026 (Windows x64) Projekt erstellt unter:" -ForegroundColor Cyan',
    'Write-Host "  $TargetRoot\\StrataFi.Controller.slnx" -ForegroundColor Green',
    'Write-Host "Oeffnen Sie die .slnx Datei in Visual Studio 2026 (Plattform: x64) und druecken Sie F5."',
    '',
  ].join('\r\n');
}

export const Vs2026ProjectPanel: React.FC = () => {
  const [manifest, setManifest] = useState<Vs2026ProjectManifest | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>('StrataFi.Controller.slnx');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/controller/vs2026-project');
        if (!res.ok) throw new Error('HTTP error');
        const data = (await res.json()) as Vs2026ProjectManifest;
        if (!active) return;
        setManifest(data);
        if (data.files.length > 0) {
          setSelectedPath(data.files[0].path);
        }
      } catch {
        if (!active) return;
        setError('Visual Studio 2026 Projektdateien konnten nicht vom lokalen Server geladen werden.');
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const selectedFile =
    manifest?.files.find((f) => f.path === selectedPath) ?? manifest?.files[0] ?? null;

  const publishCmd =
    'dotnet publish vs2026\\StrataFi.Controller\\StrataFi.Controller.csproj -c Release -p:PublishProfile=Windows-x64-SingleFile';

  const handleCopy = (key: string, value: string) => {
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  };

  const handleDownloadBundle = () => {
    if (!manifest || manifest.files.length === 0) return;
    const ps1 = buildVs2026ExtractorScript(manifest.files);
    downloadTextFile('Create-StrataFi-VS2026-x64.ps1', ps1);
  };

  const handleDownloadCurrentFile = () => {
    if (!selectedFile) return;
    const baseName = selectedFile.path.split('/').pop() ?? 'file.txt';
    downloadTextFile(baseName, selectedFile.content);
  };

  return (
    <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Code2 className="w-4 h-4 text-[#006FFF]" />
            <span>Visual Studio 2026 Projekt (Windows x64 · .NET 10)</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Vollständige C# 14 / .NET 10 Solution (<span className="font-mono">vs2026/StrataFi.Controller.slnx</span>) mit eingebettetem ASP.NET Core Kestrel-Webserver, nativem Windows x64 System-Tray und Single-File-EXE Publish-Profil.
          </p>
        </div>

        <button
          type="button"
          disabled={!manifest || manifest.files.length === 0}
          onClick={handleDownloadBundle}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Komplettes VS 2026 x64 Projekt (.ps1) laden</span>
        </button>
      </div>

      {/* Technical Spec Strip */}
      <div className="px-5 py-3 bg-slate-50/70 dark:bg-[#161B26] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300 font-mono tabular-nums">
          <span>{manifest?.ide ?? 'Visual Studio 2026 (v18)'}</span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>{manifest?.targetFramework ?? 'net10.0-windows'}</span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span className="font-semibold text-slate-900 dark:text-white">
            {manifest?.runtimeIdentifier ?? 'win-x64'}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>{manifest?.languageVersion ?? 'C# 14'}</span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>{manifest?.files.length ?? 0} Projektdateien</span>
        </div>

        <button
          type="button"
          onClick={() => handleCopy('publish-cmd', publishCmd)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#006FFF] dark:text-[#4DA1FF] hover:underline whitespace-nowrap"
        >
          {copiedKey === 'publish-cmd' ? (
            <Check className="w-3.5 h-3.5 text-emerald-500" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          <span>
            {copiedKey === 'publish-cmd'
              ? 'Publish-Befehl kopiert'
              : 'dotnet publish (win-x64) kopieren'}
          </span>
        </button>
      </div>

      {/* Project Tree + Code Preview */}
      {loading ? (
        <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
          Lade Visual Studio 2026 Projektstruktur...
        </div>
      ) : error ? (
        <div className="p-6 text-xs text-rose-600 dark:text-rose-400">{error}</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[290px_1fr] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          {/* File Tree */}
          <div className="p-3 space-y-1 bg-slate-50/40 dark:bg-[#10141C]">
            <div className="px-2.5 py-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5" />
              <span>Projektmappen-Explorer (vs2026/)</span>
            </div>
            <div className="space-y-0.5 max-h-[380px] overflow-y-auto">
              {manifest?.files.map((file) => {
                const isSelected = selectedFile?.path === file.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`w-full text-left flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                      isSelected
                        ? 'bg-[#006FFF]/10 dark:bg-[#006FFF]/20 text-[#006FFF] dark:text-[#4DA1FF] font-medium'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
                      <span className="font-mono text-[11px] truncate">{file.path}</span>
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-slate-400 shrink-0">
                      {(file.bytes / 1024).toFixed(1)} KB
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Code Viewer */}
          <div className="p-4 space-y-3 min-w-0">
            {selectedFile && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate">
                    vs2026/{selectedFile.path}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopy(selectedFile.path, selectedFile.content)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap transition-colors"
                    >
                      {copiedKey === selectedFile.path ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedKey === selectedFile.path ? 'Kopiert' : 'Kopieren'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadCurrentFile}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 text-[#006FFF]" />
                      <span>Datei laden</span>
                    </button>
                  </div>
                </div>

                <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11px] leading-relaxed font-mono overflow-x-auto max-h-[340px] overflow-y-auto border border-slate-800">
                  {selectedFile.content}
                </pre>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
