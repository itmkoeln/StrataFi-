import React, { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { ClusterEvent } from '../types/cluster';
import { downloadTextFile } from '../utils/routerosGenerator';
import { AlertWebhookPanel } from './AlertWebhookPanel';

interface EventsViewProps {
  events: ClusterEvent[];
}

export const EventsView: React.FC<EventsViewProps> = ({ events }) => {
  const [query, setQuery] = useState('');
  const [severity, setSeverity] = useState<'all' | ClusterEvent['severity']>('all');

  const filtered = useMemo(() => {
    return events.filter((ev) => {
      if (severity !== 'all' && ev.severity !== severity) return false;
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        ev.deviceName.toLowerCase().includes(q) ||
        ev.message.toLowerCase().includes(q) ||
        ev.category.toLowerCase().includes(q)
      );
    });
  }, [events, severity, query]);

  const handleExportCsv = () => {
    const header = 'Zeitstempel,Schweregrad,Kategorie,Geraet,Meldung';
    const rows = filtered.map(
      (e) =>
        `"${e.timestamp}","${e.severity}","${e.category}","${e.deviceName}","${e.message.replace(/"/g, '""')}"`
    );
    downloadTextFile('stratafi-cluster-events.csv', [header, ...rows].join('\n'));
  };

  const severityLabel = (s: ClusterEvent['severity']) => {
    switch (s) {
      case 'critical':
        return { text: 'Kritisch', cls: 'text-rose-600 dark:text-rose-400' };
      case 'warning':
        return { text: 'Warnung', cls: 'text-amber-600 dark:text-amber-400' };
      case 'success':
        return { text: 'Erfolg', cls: 'text-emerald-600 dark:text-emerald-400' };
      default:
        return { text: 'Info', cls: 'text-slate-600 dark:text-slate-400' };
    }
  };

  return (
    <div className="space-y-6">
      <AlertWebhookPanel />

      <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ereignisse durchsuchen..."
              className="w-64 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
            />
          </div>

          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D]">
            {(
              [
                { id: 'all', label: 'Alle' },
                { id: 'warning', label: 'Warnungen' },
                { id: 'success', label: 'Erfolg' },
                { id: 'info', label: 'Info' },
              ] as { id: 'all' | ClusterEvent['severity']; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSeverity(f.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  severity === f.id
                    ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          <span>CSV exportieren</span>
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171C27] text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <th className="py-2.5 pl-5 pr-3">Zeitstempel</th>
              <th className="py-2.5 px-3">Typ</th>
              <th className="py-2.5 px-3">Kategorie</th>
              <th className="py-2.5 px-3">Switch / Gerät</th>
              <th className="py-2.5 pl-3 pr-5">Ereignismeldung</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-10 text-center text-slate-500">
                  Keine Ereignisse für den aktuellen Filter gefunden.
                </td>
              </tr>
            ) : (
              filtered.map((ev) => {
                const sev = severityLabel(ev.severity);
                return (
                  <tr
                    key={ev.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-2.5 pl-5 pr-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {ev.timestamp}
                    </td>
                    <td className={`py-2.5 px-3 font-medium whitespace-nowrap ${sev.cls}`}>
                      {sev.text}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {ev.category}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-medium text-slate-900 dark:text-white whitespace-nowrap">
                      {ev.deviceName}
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-slate-700 dark:text-slate-300">
                      {ev.message}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
    </div>
  );
};
