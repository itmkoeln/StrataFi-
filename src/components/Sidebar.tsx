import React from 'react';
import {
  LayoutDashboard,
  Network,
  Server,
  Cable,
  Layers,
  Terminal,
  ScrollText,
  MonitorCog,
  Sun,
  Moon,
  ChevronDown,
  RotateCcw,
} from 'lucide-react';
import { ClusterSite, NavSection } from '../types/cluster';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  sites: ClusterSite[];
  activeSiteId: string;
  onSelectSite: (siteId: string) => void;
  pendingAdoptCount: number;
  dirtyConfigCount: number;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onResetController: () => void;
  version?: string;
  iteration?: number;
}

const NAV_ITEMS: { id: NavSection; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'topology', label: 'Topologie', icon: Network },
  { id: 'devices', label: 'MikroTik Switche', icon: Server },
  { id: 'ports', label: 'Port-Manager', icon: Cable },
  { id: 'vlans', label: 'VLANs & Profile', icon: Layers },
  { id: 'routeros', label: 'RouterOS Sync', icon: Terminal },
  { id: 'events', label: 'Protokolle', icon: ScrollText },
  { id: 'controller', label: 'Windows Controller', icon: MonitorCog },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  sites,
  activeSiteId,
  onSelectSite,
  pendingAdoptCount,
  dirtyConfigCount,
  darkMode,
  onToggleDarkMode,
  onResetController,
  version,
  iteration,
}) => {
  return (
    <aside className="w-[244px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131720] flex flex-col justify-between select-none">
      <div>
        {/* Brand Header */}
        <div className="h-14 px-5 flex items-center border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-[#006FFF] flex items-center justify-center text-white font-display font-bold text-sm tracking-tight">
              S
            </div>
            <span className="font-display font-bold text-[15px] tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              StrataFi
            </span>
          </div>
        </div>

        {/* Site / Cluster Selector */}
        <div className="px-3.5 pt-4 pb-3 border-b border-slate-100 dark:border-slate-800/80">
          <label
            htmlFor="site-select"
            className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5 px-1"
          >
            Standort / Cluster
          </label>
          <div className="relative">
            <select
              id="site-select"
              value={activeSiteId}
              onChange={(e) => onSelectSite(e.target.value)}
              className="w-full appearance-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1A202C] pl-3 pr-8 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#006FFF] transition-colors cursor-pointer"
            >
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="p-2.5 space-y-0.5" aria-label="Hauptnavigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            const showCount =
              (item.id === 'devices' && pendingAdoptCount > 0) ||
              (item.id === 'routeros' && dirtyConfigCount > 0);
            const countVal =
              item.id === 'devices' ? pendingAdoptCount : dirtyConfigCount;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectSection(item.id)}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-[13px] font-medium transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006FFF] ${
                  isActive
                    ? 'bg-[#006FFF]/10 text-[#006FFF] dark:bg-[#006FFF]/20 dark:text-[#4DA1FF]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {showCount && (
                  <span
                    className={`font-mono text-[11px] font-semibold tabular-nums ${
                      item.id === 'routeros'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-[#006FFF] dark:text-[#4DA1FF]'
                    }`}
                  >
                    {countVal}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Utility Controls */}
      <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-1">
        <button
          type="button"
          onClick={onToggleDarkMode}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white transition-colors"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span>{darkMode ? 'Helles Design' : 'Dunkles Design'}</span>
        </button>
        <button
          type="button"
          onClick={onResetController}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white transition-colors"
        >
          <RotateCcw className="w-4 h-4" />
          <span>Controller zurücksetzen</span>
        </button>
        <div className="pt-2 px-3 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
          <span>v{version ?? '1.10.0'}</span>
          <span>Iter. #{iteration ?? 11}</span>
        </div>
      </div>
    </aside>
  );
};
