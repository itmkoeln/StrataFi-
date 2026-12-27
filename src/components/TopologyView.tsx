import React, { useMemo, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize2, Server, ShieldCheck } from 'lucide-react';
import { ClusterSite, MikroTikSwitch } from '../types/cluster';
import { calcSwitchPoeDraw } from '../utils/routerosGenerator';

interface TopologyViewProps {
  site: ClusterSite;
  switches: MikroTikSwitch[];
  selectedSwitchId: string | null;
  onSelectSwitch: (switchId: string) => void;
}

interface PositionedNode {
  sw: MikroTikSwitch;
  x: number;
  y: number;
  tier: number;
}

export const TopologyView: React.FC<TopologyViewProps> = ({
  site,
  switches,
  selectedSwitchId,
  onSelectSwitch,
}) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [showLinkLabels, setShowLinkLabels] = useState(true);
  const [showPending, setShowPending] = useState(true);

  const visibleSwitches = useMemo(
    () => (showPending ? switches : switches.filter((s) => s.status !== 'pending')),
    [switches, showPending]
  );

  // Organize switches into 3 UniFi-style horizontal tiers: Core (0), Distribution (1), Access/Edge (2)
  const nodes: PositionedNode[] = useMemo(() => {
    const tiers: Record<number, MikroTikSwitch[]> = { 0: [], 1: [], 2: [] };
    visibleSwitches.forEach((sw) => {
      if (sw.role === 'Core Master' || sw.role === 'Core Backup') {
        tiers[0].push(sw);
      } else if (sw.role === 'Distribution') {
        tiers[1].push(sw);
      } else {
        tiers[2].push(sw);
      }
    });

    const canvasW = 1040;
    const tierY = [120, 310, 500];
    const result: PositionedNode[] = [];

    [0, 1, 2].forEach((tierIdx) => {
      const list = tiers[tierIdx];
      const count = list.length;
      if (count === 0) return;
      const spacing = Math.min(270, (canvasW - 140) / Math.max(1, count));
      const startX = canvasW / 2 - ((count - 1) * spacing) / 2;
      list.forEach((sw, i) => {
        result.push({
          sw,
          x: startX + i * spacing,
          y: tierY[tierIdx],
          tier: tierIdx,
        });
      });
    });

    return result;
  }, [visibleSwitches]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, PositionedNode>();
    nodes.forEach((n) => m.set(n.sw.id, n));
    return m;
  }, [nodes]);

  // Build uplink edges
  const edges = useMemo(() => {
    const list: {
      id: string;
      from: PositionedNode;
      to: PositionedNode;
      speed: string;
      label: string;
      isMlag: boolean;
    }[] = [];

    nodes.forEach((node) => {
      if (!node.sw.uplinkSwitchId) return;
      const parent = nodeMap.get(node.sw.uplinkSwitchId);
      if (!parent) return;

      const uplinkPort = node.sw.ports.find((p) => p.name === node.sw.downlinkPortName);
      const speed = uplinkPort?.speed && uplinkPort.speed !== 'down' ? uplinkPort.speed : '10G';
      const isMlag = Boolean(
        node.sw.mlagClusterId && parent.sw.mlagClusterId && node.tier === parent.tier
      );
      const hasLacp = Boolean(uplinkPort?.lagGroup);

      list.push({
        id: `${parent.sw.id}-${node.sw.id}`,
        from: parent,
        to: node,
        speed,
        label: isMlag
          ? `40G MLAG Peer`
          : `${speed}${hasLacp ? ' LACP' : ''} · ${node.sw.uplinkPortName ?? 'sfp+'}`,
        isMlag,
      });
    });

    return list;
  }, [nodes, nodeMap]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, g[data-node="true"]')) return;
    setDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging) return;
    setPan({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
  };

  const handleMouseUp = () => setDragging(false);

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col h-[calc(100vh-148px)] min-h-[580px]">
      {/* Topology Toolbar */}
      <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <span className="font-display font-semibold text-slate-900 dark:text-white">
            Physische Cluster-Topologie · {site.name}
          </span>
          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={showLinkLabels}
              onChange={(e) => setShowLinkLabels(e.target.checked)}
              className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
            />
            Uplink-Labels
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={showPending}
              onChange={(e) => setShowPending(e.target.checked)}
              className="rounded border-slate-300 text-[#006FFF] focus:ring-[#006FFF]"
            />
            Unadoptierte Geräte
          </label>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex items-center gap-3 text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-indigo-500 inline-block" />
              40G QSFP+
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#006FFF] inline-block" />
              10G SFP+
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-emerald-500 inline-block" />
              1G RJ45
            </span>
          </div>

          <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
              aria-label="Verkleinern"
              className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
              aria-label="Vergrößern"
              className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={resetView}
              aria-label="Ansicht zentrieren"
              className="p-1.5 border-l border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Interactive SVG Canvas */}
      <div
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        className={`flex-1 relative overflow-hidden bg-[#F8FAFC] dark:bg-[#0D1117] ${
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        style={{
          backgroundImage:
            'radial-gradient(rgba(100,116,139,0.18) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
        }}
      >
        <svg
          viewBox="0 0 1040 640"
          className="w-full h-full select-none"
          aria-label="Interaktive MikroTik Switch Topologie"
        >
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* Tier Guide Labels */}
            <text
              x="24"
              y="124"
              className="fill-slate-400 dark:fill-slate-600 text-[11px] font-medium"
            >
              Core Layer
            </text>
            <text
              x="24"
              y="314"
              className="fill-slate-400 dark:fill-slate-600 text-[11px] font-medium"
            >
              Distribution
            </text>
            <text
              x="24"
              y="504"
              className="fill-slate-400 dark:fill-slate-600 text-[11px] font-medium"
            >
              Access & Edge
            </text>

            {/* Connections / Edges */}
            {edges.map((edge) => {
              const strokeColor =
                edge.speed === '40G'
                  ? '#6366F1'
                  : edge.speed === '10G'
                    ? '#006FFF'
                    : '#10B981';

              let pathD: string;
              let midX: number;
              let midY: number;

              if (edge.isMlag) {
                pathD = `M ${edge.from.x + 108} ${edge.from.y} L ${edge.to.x - 108} ${edge.to.y}`;
                midX = (edge.from.x + edge.to.x) / 2;
                midY = edge.from.y - 12;
              } else {
                const startY = edge.from.y + 42;
                const endY = edge.to.y - 42;
                const cpY = (startY + endY) / 2;
                pathD = `M ${edge.from.x} ${startY} C ${edge.from.x} ${cpY}, ${edge.to.x} ${cpY}, ${edge.to.x} ${endY}`;
                midX = (edge.from.x + edge.to.x) / 2;
                midY = cpY;
              }

              return (
                <g key={edge.id}>
                  <path
                    d={pathD}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={edge.speed === '40G' ? 3 : 2}
                    strokeDasharray={edge.to.sw.status === 'pending' ? '6 4' : undefined}
                    opacity={edge.to.sw.status === 'pending' ? 0.65 : 0.9}
                  />
                  {showLinkLabels && (
                    <g transform={`translate(${midX}, ${midY})`}>
                      <rect
                        x="-58"
                        y="-10"
                        width="116"
                        height="20"
                        rx="4"
                        className="fill-white dark:fill-[#161B26] stroke-slate-200 dark:stroke-slate-700"
                        strokeWidth="1"
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        className="fill-slate-700 dark:fill-slate-200 text-[10px] font-mono"
                      >
                        {edge.label}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Switch Nodes */}
            {nodes.map((node) => {
              const { sw, x, y } = node;
              const isSelected = sw.id === selectedSwitchId;
              const activePorts = sw.ports.filter((p) => p.enabled && p.linkUp).length;
              const poeDraw = calcSwitchPoeDraw(sw);
              const borderClass = isSelected
                ? 'stroke-[#006FFF]'
                : sw.status === 'warning'
                  ? 'stroke-amber-400'
                  : sw.status === 'pending'
                    ? 'stroke-slate-400 dark:stroke-slate-600'
                    : 'stroke-slate-200 dark:stroke-slate-700';

              return (
                <g
                  key={sw.id}
                  data-node="true"
                  transform={`translate(${x - 108}, ${y - 42})`}
                  onClick={() => onSelectSwitch(sw.id)}
                  className="cursor-pointer group"
                >
                  <rect
                    width="216"
                    height="84"
                    rx="10"
                    className={`fill-white dark:fill-[#161B26] transition-colors ${borderClass}`}
                    strokeWidth={isSelected ? 2.2 : 1.2}
                    strokeDasharray={sw.status === 'pending' ? '5 3' : undefined}
                  />

                  {/* Icon Box */}
                  <rect
                    x="12"
                    y="14"
                    width="34"
                    height="34"
                    rx="7"
                    className={
                      sw.status === 'pending'
                        ? 'fill-slate-100 dark:fill-slate-800'
                        : 'fill-[#006FFF]/10 dark:fill-[#006FFF]/20'
                    }
                  />
                  <foreignObject x="12" y="14" width="34" height="34">
                    <div className="w-full h-full flex items-center justify-center">
                      {sw.isRootBridge ? (
                        <ShieldCheck className="w-4 h-4 text-[#006FFF]" />
                      ) : (
                        <Server
                          className={`w-4 h-4 ${
                            sw.status === 'pending'
                              ? 'text-slate-400'
                              : 'text-[#006FFF]'
                          }`}
                        />
                      )}
                    </div>
                  </foreignObject>

                  {/* Text Content */}
                  <text
                    x="56"
                    y="28"
                    className="fill-slate-900 dark:fill-white text-[12px] font-semibold"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {sw.name.length > 20 ? sw.name.slice(0, 19) + '…' : sw.name}
                  </text>
                  <text
                    x="56"
                    y="43"
                    className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
                  >
                    {sw.model}
                  </text>

                  {/* Divider */}
                  <line
                    x1="12"
                    x2="204"
                    y1="57"
                    y2="57"
                    className="stroke-slate-100 dark:stroke-slate-800"
                    strokeWidth="1"
                  />

                  {/* Footer Telemetry */}
                  <text
                    x="12"
                    y="72"
                    className="fill-slate-600 dark:fill-slate-300 text-[10px] font-mono"
                  >
                    {sw.ip}
                  </text>
                  <text
                    x="204"
                    y="72"
                    textAnchor="end"
                    className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
                  >
                    {sw.status === 'pending'
                      ? 'Übernahme bereit'
                      : poeDraw > 0
                        ? `${activePorts}P · ${poeDraw}W`
                        : `${activePorts}/${sw.ports.length} Ports · ${sw.clientsCount} Cl.`}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        <div className="absolute bottom-3 left-4 text-[11px] text-slate-500 dark:text-slate-400 pointer-events-none">
          Ziehen zum Verschieben · Klick auf einen Switch öffnet den Detail-Inspektor
        </div>
      </div>
    </div>
  );
};
