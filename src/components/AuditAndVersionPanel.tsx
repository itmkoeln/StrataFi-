import React, { useState } from 'react';
import {
  CheckCircle2,
  GitCommitHorizontal,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  ControllerRuntimeInfo,
  ThreeLevelAuditReport,
} from '../types/cluster';

interface AuditAndVersionPanelProps {
  runtimeInfo: ControllerRuntimeInfo | null;
  onRefreshRuntime: () => void;
}

export const AuditAndVersionPanel: React.FC<AuditAndVersionPanelProps> = ({
  runtimeInfo,
  onRefreshRuntime,
}) => {
  const [liveReport, setLiveReport] = useState<ThreeLevelAuditReport | null>(null);
  const [running, setRunning] = useState(false);

  const report = liveReport ?? runtimeInfo?.lastAuditReport ?? null;
  const history = runtimeInfo?.versionHistory ?? [];
  const reversedHistory = [...history].reverse();

  const handleRunAudit = async () => {
    setRunning(true);
    try {
      const res = await fetch('/api/audit/run');
      const data = (await res.json()) as ThreeLevelAuditReport;
      setLiveReport(data);
      onRefreshRuntime();
    } catch {
      // Ignore network error
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      {/* 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Export Audit Gate */}
      <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              {report?.passed === false ? (
                <ShieldAlert className="w-4 h-4 text-rose-500" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <span>3-Level Anti-Regression, Stub & Mockup Audit Gate</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Läuft automatisch vor jedem Datei-, Backup-, Docker- und CI-Export. Fehler blockieren den Export verbindlich.
            </p>
          </div>

          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunAudit()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#006FFF] ${running ? 'animate-spin' : ''}`} />
            <span>{running ? 'Prüfe...' : 'Audit jetzt ausführen'}</span>
          </button>
        </div>

        <div className="p-5 space-y-3 flex-1">
          {report ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-600 dark:text-slate-300 pb-2 border-b border-slate-100 dark:border-slate-800">
                <span>
                  Status:{' '}
                  <strong
                    className={
                      report.passed
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }
                  >
                    {report.passed ? 'ALLE 3 LEVEL BESTANDEN' : 'BLOCKIERT'}
                  </strong>
                </span>
                <span className="tabular-nums text-slate-500">
                  v{report.version} · Iter. #{report.iteration} · {report.durationMs} ms
                </span>
              </div>

              <div className="space-y-2.5">
                {report.levels.map((lvl) => (
                  <div
                    key={lvl.level}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#171C27] px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                        {lvl.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
                        )}
                        <span>{lvl.name}</span>
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {lvl.checksRun} Prüfungen · {lvl.passed ? 'PASS' : `${lvl.findings.length} Fehler`}
                      </span>
                    </div>

                    {lvl.findings.length > 0 && (
                      <ul className="mt-2 space-y-1 text-[11px] font-mono text-rose-600 dark:text-rose-400">
                        {lvl.findings.map((f, idx) => (
                          <li key={`${f.code}-${idx}`}>
                            [{f.code}] {f.target}: {f.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="text-xs text-slate-500 py-4">
              Audit-Bericht wird geladen...
            </div>
          )}
        </div>
      </div>

      {/* Monotonic Version & Iteration History */}
      <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <GitCommitHorizontal className="w-4 h-4 text-[#006FFF]" />
              <span>Versions- & Iterations-Verlauf</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Fortlaufend gezählt ab Iteration #1 (<span className="font-mono">v1.0.0</span>) — synchron in <span className="font-mono">version.json</span>, <span className="font-mono">package.json</span>, Docker & VS 2026.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-sm font-bold text-[#006FFF] dark:text-[#4DA1FF]">
              v{runtimeInfo?.version ?? '1.10.0'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Iteration #{runtimeInfo?.iteration ?? history.length}
            </div>
          </div>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800/80 max-h-[300px] overflow-y-auto">
          {reversedHistory.map((item) => (
            <div
              key={item.iteration}
              className="px-5 py-2.5 flex items-start gap-3 text-xs hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
            >
              <div className="shrink-0 w-24 font-mono tabular-nums">
                <div className="font-semibold text-slate-900 dark:text-white">
                  v{item.version}
                </div>
                <div className="text-[10.5px] text-slate-500">
                  Iter. #{item.iteration}
                </div>
              </div>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                {item.summary}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
