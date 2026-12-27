import React, { useState } from 'react';
import {
  CalendarClock,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Download,
} from 'lucide-react';
import {
  MaintenanceScope,
  MaintenanceWindow,
  MikroTikSwitch,
} from '../types/cluster';

interface MaintenanceSchedulerProps {
  siteId: string;
  switches: MikroTikSwitch[];
  windows: MaintenanceWindow[];
  onAddWindow: (win: Omit<MaintenanceWindow, 'id'>) => void;
  onToggleWindow: (id: string) => void;
  onDeleteWindow: (id: string) => void;
  onRunWindowNow: (id: string) => void;
  onDownloadBackupSnapshot: (win: MaintenanceWindow) => void;
}

const DAYS: MaintenanceWindow['dayOfWeek'][] = [
  'Sonntag',
  'Montag',
  'Dienstag',
  'Mittwoch',
  'Donnerstag',
  'Freitag',
  'Samstag',
  'Täglich',
];

const SCOPE_LABELS: Record<MaintenanceScope, string> = {
  all: 'Alle Cluster-Switche',
  access: 'Nur Access & Edge Switche',
  core: 'Nur Core & Distribution',
  selected: 'Ausgewählte Switche',
};

export function resolveMaintenanceTargets(
  win: Pick<MaintenanceWindow, 'targetScope' | 'targetSwitchIds'>,
  switches: MikroTikSwitch[]
): MikroTikSwitch[] {
  const eligible = switches.filter((s) => s.status !== 'pending');
  switch (win.targetScope) {
    case 'access':
      return eligible.filter((s) => s.role === 'Access' || s.role === 'Edge');
    case 'core':
      return eligible.filter(
        (s) =>
          s.role === 'Core Master' ||
          s.role === 'Core Backup' ||
          s.role === 'Distribution'
      );
    case 'selected':
      return eligible.filter((s) => win.targetSwitchIds.includes(s.id));
    default:
      return eligible;
  }
}

export const MaintenanceScheduler: React.FC<MaintenanceSchedulerProps> = ({
  siteId,
  switches,
  windows,
  onAddWindow,
  onToggleWindow,
  onDeleteWindow,
  onRunWindowNow,
  onDownloadBackupSnapshot,
}) => {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [dayOfWeek, setDayOfWeek] =
    useState<MaintenanceWindow['dayOfWeek']>('Sonntag');
  const [startTime, setStartTime] = useState('02:00');
  const [endTime, setEndTime] = useState('04:00');
  const [targetScope, setTargetScope] = useState<MaintenanceScope>('all');
  const [selectedSwitchIds, setSelectedSwitchIds] = useState<string[]>([]);
  const [targetFirmware, setTargetFirmware] = useState('7.17.1');
  const [createBackupBeforeReboot, setCreateBackupBeforeReboot] = useState(true);
  const [rollingUpdate, setRollingUpdate] = useState(true);

  const toggleTargetSwitch = (id: string) => {
    setSelectedSwitchIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (targetScope === 'selected' && selectedSwitchIds.length === 0) return;

    onAddWindow({
      siteId,
      name: name.trim(),
      dayOfWeek,
      startTime,
      endTime,
      targetScope,
      targetSwitchIds: targetScope === 'selected' ? selectedSwitchIds : [],
      targetFirmware,
      createBackupBeforeReboot,
      rollingUpdate,
      enabled: true,
    });

    setName('');
    setSelectedSwitchIds([]);
    setShowForm(false);
  };

  return (
    <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-[#006FFF]" />
            <span>Automatische Wartungsfenster & RouterOS-Updates</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Planen Sie wiederkehrende Firmware-Rollouts inklusive automatischer Konfigurations-Backups vor dem Neustart.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium whitespace-nowrap transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{showForm ? 'Formular schließen' : 'Wartungsfenster planen'}</span>
        </button>
      </div>

      {/* Inline Creation Form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Bezeichnung des Wartungsfensters
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="z.B. Monatliches RouterOS Sicherheitsupdate"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Wochentag / Rhythmus
              </label>
              <select
                value={dayOfWeek}
                onChange={(e) =>
                  setDayOfWeek(e.target.value as MaintenanceWindow['dayOfWeek'])
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Start
                </label>
                <input
                  type="time"
                  required
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-2 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Ende
                </label>
                <input
                  type="time"
                  required
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-2.5 py-2 text-xs font-mono tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Zielgeräte im Cluster
              </label>
              <select
                value={targetScope}
                onChange={(e) => setTargetScope(e.target.value as MaintenanceScope)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                {(Object.keys(SCOPE_LABELS) as MaintenanceScope[]).map((scope) => (
                  <option key={scope} value={scope}>
                    {SCOPE_LABELS[scope]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                RouterOS Ziel-Version
              </label>
              <select
                value={targetFirmware}
                onChange={(e) => setTargetFirmware(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              >
                <option value="7.17.1">RouterOS 7.17.1 (Stable — Empfohlen)</option>
                <option value="7.16.2">RouterOS 7.16.2 (Long-Term)</option>
              </select>
            </div>
          </div>

          {targetScope === 'selected' && (
            <div>
              <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Switche für dieses Wartungsfenster auswählen
              </span>
              <div className="flex flex-wrap gap-2">
                {switches
                  .filter((s) => s.status !== 'pending')
                  .map((sw) => {
                    const active = selectedSwitchIds.includes(sw.id);
                    return (
                      <button
                        key={sw.id}
                        type="button"
                        onClick={() => toggleTargetSwitch(sw.id)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-mono border transition-colors ${
                          active
                            ? 'border-[#006FFF] bg-[#006FFF]/10 text-[#006FFF] dark:text-[#4DA1FF]'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400'
                        }`}
                      >
                        {sw.name}
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createBackupBeforeReboot}
                  onChange={(e) => setCreateBackupBeforeReboot(e.target.checked)}
                  className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
                />
                <span className="font-medium">
                  Automatisches Backup (.backup / .rsc) vor Neustart erstellen
                </span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rollingUpdate}
                  onChange={(e) => setRollingUpdate(e.target.checked)}
                  className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
                />
                <span>Rolling-Update (MLAG-schonend nacheinander)</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Abbrechen
              </button>
              <button
                type="submit"
                disabled={
                  !name.trim() ||
                  (targetScope === 'selected' && selectedSwitchIds.length === 0)
                }
                className="px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-45 text-white text-xs font-medium transition-colors"
              >
                Wartungsfenster speichern
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Scheduled Windows Table / Rows */}
      <div className="divide-y divide-slate-100 dark:divide-slate-800/80 border-t border-slate-200 dark:border-slate-800">
        {windows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Für diesen Standort sind noch keine automatischen Wartungsfenster geplant.
          </div>
        ) : (
          windows.map((win) => {
            const targets = resolveMaintenanceTargets(win, switches);
            const outdatedCount = targets.filter(
              (s) => s.firmware !== win.targetFirmware
            ).length;
            const anyUpgrading = targets.some((s) => s.status === 'upgrading');

            return (
              <div
                key={win.id}
                className="py-3.5 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {win.name}
                    </span>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span
                      className={`font-medium ${
                        win.enabled
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {win.enabled ? 'Geplant (Aktiv)' : 'Pausiert'}
                    </span>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {win.dayOfWeek}, {win.startTime}–{win.endTime} Uhr
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      {SCOPE_LABELS[win.targetScope]} ({targets.length} Switche
                      {outdatedCount > 0 ? `, ${outdatedCount} veraltet` : ', aktuell'})
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Ziel RouterOS {win.targetFirmware}
                    </span>
                    {win.createBackupBeforeReboot && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="w-3 h-3" />
                          Pre-Reboot Backup aktiv
                        </span>
                      </>
                    )}
                    {win.rollingUpdate && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Rolling-Update</span>
                      </>
                    )}
                    {win.lastRunAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          Letzter Lauf: {win.lastRunAt}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {win.lastBackupFile && (
                    <button
                      type="button"
                      onClick={() => onDownloadBackupSnapshot(win)}
                      title={`Backup ${win.lastBackupFile} herunterladen`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-[#006FFF]" />
                      <span>Backup laden</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={anyUpgrading || targets.length === 0}
                    onClick={() => onRunWindowNow(win.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 text-xs font-medium text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 text-[#006FFF]" />
                    <span>
                      {anyUpgrading ? 'Rollout läuft...' : 'Jetzt ausführen'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleWindow(win.id)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 transition-colors whitespace-nowrap"
                  >
                    {win.enabled ? 'Pausieren' : 'Aktivieren'}
                  </button>

                  <button
                    type="button"
                    onClick={() => onDeleteWindow(win.id)}
                    aria-label={`Wartungsfenster ${win.name} löschen`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
};
