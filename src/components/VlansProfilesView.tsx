import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { PoeMode, PortProfile, VlanNetwork } from '../types/cluster';

interface VlansProfilesViewProps {
  siteId: string;
  vlans: VlanNetwork[];
  profiles: PortProfile[];
  onAddVlan: (vlan: Omit<VlanNetwork, 'id'>) => void;
  onDeleteVlan: (id: string) => void;
  onAddProfile: (profile: Omit<PortProfile, 'id'>) => void;
  onDeleteProfile: (id: string) => void;
}

export const VlansProfilesView: React.FC<VlansProfilesViewProps> = ({
  siteId,
  vlans,
  profiles,
  onAddVlan,
  onDeleteVlan,
  onAddProfile,
  onDeleteProfile,
}) => {
  const [activeTab, setActiveTab] = useState<'vlans' | 'profiles'>('vlans');
  const [showVlanForm, setShowVlanForm] = useState(false);
  const [showProfileForm, setShowProfileForm] = useState(false);

  // VLAN form state
  const [vlanId, setVlanId] = useState('60');
  const [vlanName, setVlanName] = useState('');
  const [vlanSubnet, setVlanSubnet] = useState('10.10.60.0/24');
  const [vlanGateway, setVlanGateway] = useState('10.10.60.1');
  const [vlanDhcp, setVlanDhcp] = useState(true);
  const [vlanIgmp, setVlanIgmp] = useState(false);
  const [vlanIsolation, setVlanIsolation] = useState(false);
  const [vlanDesc, setVlanDesc] = useState('');

  // Port profile form state
  const [profName, setProfName] = useState('');
  const [profNativeVlan, setProfNativeVlan] = useState<number>(vlans[0]?.vlanId ?? 10);
  const [profTagged, setProfTagged] = useState<number[]>([]);
  const [profPoeMode, setProfPoeMode] = useState<PoeMode>('auto-on');
  const [profStpEdge, setProfStpEdge] = useState(true);
  const [profIsolation, setProfIsolation] = useState(false);
  const [profDesc, setProfDesc] = useState('');

  const handleCreateVlan = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseInt(vlanId, 10);
    if (!num || num < 1 || num > 4094 || !vlanName.trim()) return;
    if (vlans.some((v) => v.vlanId === num)) return;

    const palette = ['#006FFF', '#10B981', '#6366F1', '#F59E0B', '#EC4899', '#14B8A6'];
    onAddVlan({
      siteId,
      vlanId: num,
      name: vlanName.trim(),
      subnet: vlanSubnet.trim() || `10.10.${num}.0/24`,
      gateway: vlanGateway.trim() || `10.10.${num}.1`,
      dhcpEnabled: vlanDhcp,
      igmpSnooping: vlanIgmp,
      isolation: vlanIsolation,
      colorHex: palette[vlans.length % palette.length],
      description: vlanDesc.trim() || 'Cluster-VLAN Segment',
    });

    setVlanId(String(num + 10));
    setVlanName('');
    setVlanDesc('');
    setShowVlanForm(false);
  };

  const handleCreateProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profName.trim()) return;
    onAddProfile({
      name: profName.trim(),
      nativeVlan: profNativeVlan,
      taggedVlans: profTagged.filter((v) => v !== profNativeVlan).sort((a, b) => a - b),
      poeMode: profPoeMode,
      stpEdge: profStpEdge,
      isolation: profIsolation,
      description: profDesc.trim() || 'Benutzerdefiniertes Switch-Port-Profil',
    });

    setProfName('');
    setProfTagged([]);
    setProfDesc('');
    setShowProfileForm(false);
  };

  return (
    <div className="space-y-5">
      {/* Top Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center p-1 rounded-lg bg-slate-200/70 dark:bg-[#1B212D]">
          <button
            type="button"
            onClick={() => setActiveTab('vlans')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
              activeTab === 'vlans'
                ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            VLAN-Netzwerke ({vlans.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('profiles')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
              activeTab === 'profiles'
                ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Switch-Port-Profile ({profiles.length})
          </button>
        </div>

        {activeTab === 'vlans' ? (
          <button
            type="button"
            onClick={() => setShowVlanForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Neues VLAN erstellen</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setShowProfileForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Neues Port-Profil</span>
          </button>
        )}
      </div>

      {/* VLANs Section */}
      {activeTab === 'vlans' && (
        <div className="space-y-4">
          {showVlanForm && (
            <form
              onSubmit={handleCreateVlan}
              className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
            >
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Neues Cluster-VLAN anlegen (802.1Q)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    VLAN ID (1–4094)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={4094}
                    required
                    value={vlanId}
                    onChange={(e) => setVlanId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Netzwerkname
                  </label>
                  <input
                    type="text"
                    required
                    value={vlanName}
                    onChange={(e) => setVlanName(e.target.value)}
                    placeholder="z.B. IoT & Gebäudetechnik"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Subnetz (CIDR)
                  </label>
                  <input
                    type="text"
                    value={vlanSubnet}
                    onChange={(e) => setVlanSubnet(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Gateway IP
                  </label>
                  <input
                    type="text"
                    value={vlanGateway}
                    onChange={(e) => setVlanGateway(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700 dark:text-slate-300">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={vlanDhcp}
                      onChange={(e) => setVlanDhcp(e.target.checked)}
                      className="rounded border-slate-300 text-[#006FFF]"
                    />
                    DHCP-Server aktiv
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={vlanIgmp}
                      onChange={(e) => setVlanIgmp(e.target.checked)}
                      className="rounded border-slate-300 text-[#006FFF]"
                    />
                    IGMP Snooping
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={vlanIsolation}
                      onChange={(e) => setVlanIsolation(e.target.checked)}
                      className="rounded border-slate-300 text-[#006FFF]"
                    />
                    Client-Isolation
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowVlanForm(false)}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Abbrechen
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium"
                  >
                    VLAN speichern
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171C27] text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pl-5 pr-3">VLAN ID</th>
                    <th className="py-2.5 px-3">Netzwerkname & Beschreibung</th>
                    <th className="py-2.5 px-3">Subnetz / Gateway</th>
                    <th className="py-2.5 px-3">Optionen</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">Aktion</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {vlans.map((v) => (
                    <tr
                      key={v.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 pl-5 pr-3 font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        <span className="inline-flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0"
                            style={{ backgroundColor: v.colorHex }}
                          />
                          VLAN {v.vlanId}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {v.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {v.description}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        <div>{v.subnet}</div>
                        <div className="text-[11px] text-slate-400">GW {v.gateway}</div>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                        {[
                          v.dhcpEnabled ? 'DHCP' : 'Statisch',
                          v.igmpSnooping ? 'IGMP Snooping' : null,
                          v.isolation ? 'Isoliert' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right">
                        {v.vlanId === 10 ? (
                          <span className="text-[11px] text-slate-400">System-VLAN</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onDeleteVlan(v.id)}
                            aria-label={`VLAN ${v.vlanId} löschen`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Port Profiles Section */}
      {activeTab === 'profiles' && (
        <div className="space-y-4">
          {showProfileForm && (
            <form
              onSubmit={handleCreateProfile}
              className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
            >
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Neues Switch-Port-Profil erstellen
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Profilname
                  </label>
                  <input
                    type="text"
                    required
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    placeholder="z.B. IP-Kamera PoE+"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Native VLAN (PVID)
                  </label>
                  <select
                    value={profNativeVlan}
                    onChange={(e) => setProfNativeVlan(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  >
                    {vlans.map((v) => (
                      <option key={v.id} value={v.vlanId}>
                        VLAN {v.vlanId} — {v.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    PoE-Ausgang
                  </label>
                  <select
                    value={profPoeMode}
                    onChange={(e) => setProfPoeMode(e.target.value as PoeMode)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                  >
                    <option value="off">Aus (off)</option>
                    <option value="auto-on">Automatisch (auto-on)</option>
                    <option value="forced-on">Erzwungen (forced-on)</option>
                  </select>
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  Tagged VLANs
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {vlans.map((v) => {
                    const isNative = v.vlanId === profNativeVlan;
                    const active = profTagged.includes(v.vlanId);
                    return (
                      <button
                        key={v.id}
                        type="button"
                        disabled={isNative}
                        onClick={() =>
                          setProfTagged((prev) =>
                            prev.includes(v.vlanId)
                              ? prev.filter((x) => x !== v.vlanId)
                              : [...prev, v.vlanId]
                          )
                        }
                        className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors ${
                          isNative
                            ? 'opacity-40 cursor-not-allowed border-slate-200 dark:border-slate-700'
                            : active
                              ? 'border-[#006FFF] bg-[#006FFF]/10 text-[#006FFF]'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        VLAN {v.vlanId}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-5 text-xs text-slate-700 dark:text-slate-300">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={profStpEdge}
                      onChange={(e) => setProfStpEdge(e.target.checked)}
                      className="rounded border-slate-300 text-[#006FFF]"
                    />
                    STP Edge-Port
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={profIsolation}
                      onChange={(e) => setProfIsolation(e.target.checked)}
                      className="rounded border-slate-300 text-[#006FFF]"
                    />
                    Port-Isolation
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowProfileForm(false)}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    Abbrechen
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium"
                  >
                    Profil speichern
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {profiles.map((prof) => (
              <div
                key={prof.id}
                className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                      {prof.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {prof.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteProfile(prof.id)}
                    aria-label={`Profil ${prof.name} löschen`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  <span>Native VLAN {prof.nativeVlan}</span>
                  <span>
                    Tagged:{' '}
                    {prof.taggedVlans.length > 0 ? prof.taggedVlans.join(', ') : 'Keine'}
                  </span>
                  <span>PoE: {prof.poeMode}</span>
                  <span>{prof.stpEdge ? 'STP Edge' : 'STP Normal'}</span>
                  {prof.isolation && (
                    <span className="text-amber-600 dark:text-amber-400">Isoliert</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
