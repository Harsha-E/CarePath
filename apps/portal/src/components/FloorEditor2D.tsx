import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Floor, Space, VerificationIssue } from "../../../../contracts/ts/index.ts";

interface Props {
  floor: Floor;
  issues: VerificationIssue[];
  selectedSpaceId: string | null;
  onSelectSpace: (id: string | null) => void;
}

const SPACE_STYLE: Record<Space["type"], { fill: string; stroke: string }> = {
  lobby: { fill: "#f4f8fc", stroke: "#8fb3c9" },
  corridor: { fill: "#f8fbfd", stroke: "#a8c1d4" },
  room: { fill: "#eef4fa", stroke: "#9ab3c9" },
  waiting: { fill: "#eff5fb", stroke: "#97b4cc" },
  elevator_shaft: { fill: "#d8f5ef", stroke: "#28b5a8" },
  stairwell: { fill: "#ffefd9", stroke: "#f3981a" },
  ramp: { fill: "#dff0fb", stroke: "#3b82f6" },
  restroom: { fill: "#e4f4f7", stroke: "#38a3b8" },
  restricted: { fill: "#fdeaea", stroke: "#dc6560" },
  outdoor: { fill: "#e4f5e9", stroke: "#4aa66c" },
  service: { fill: "#edf2f7", stroke: "#95a7bc" },
};

function polyBounds(ring: Array<[number, number]>) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY), cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

/** Split labels cleanly into up to 3 balanced lines so narrow rooms never spill over walls. */
function fitLabel(name: string, maxW: number, maxH: number): { lines: string[]; fontSize: number } {
  const clean = name.trim();
  const words = clean.split(/\s+/);
  const targetChars = maxW < 4.2 ? 9 : maxW < 6.5 ? 13 : maxW < 9.5 ? 18 : 26;
  const maxLines = maxH >= 4.5 ? 3 : 2;

  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (current && candidate.length > targetChars && lines.length < maxLines - 1) {
      lines.push(current);
      current = w;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);

  const longest = Math.max(...lines.map((l) => l.length), 1);
  const byWidth = (Math.max(1.2, maxW - 0.5) * 0.86) / (longest * 0.57);
  const byHeight = (Math.max(1.2, maxH - 0.5) * 0.62) / (lines.length * 1.24);
  const fontSize = Math.max(0.25, Math.min(0.64, byWidth, byHeight));
  return { lines, fontSize };
}

export function FloorEditor2D({ floor, issues, selectedSpaceId, onSelectSpace }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);

  const baseBox = useMemo(() => {
    const pad = 2.6;
    const x = floor.bounds_m.min_x - pad;
    const y = -floor.bounds_m.max_y - pad;
    const w = Math.max(8, floor.bounds_m.max_x - floor.bounds_m.min_x + pad * 2);
    const h = Math.max(8, floor.bounds_m.max_y - floor.bounds_m.min_y + pad * 2);
    return { x, y, w, h };
  }, [floor.id, floor.bounds_m.min_x, floor.bounds_m.min_y, floor.bounds_m.max_x, floor.bounds_m.max_y]);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const dragRef = useRef<{ startClientX: number; startClientY: number; startPanX: number; startPanY: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null);

  // Reset camera smoothly when switching floors
  useEffect(() => {
    setPan({ x: 0, y: 0 });
    setZoom(1);
    return () => {
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current);
    };
  }, [floor.id]);

  const viewW = baseBox.w / zoom;
  const viewH = baseBox.h / zoom;
  const viewX = baseBox.x + (baseBox.w - viewW) / 2 + pan.x;
  const viewY = baseBox.y + (baseBox.h - viewH) / 2 + pan.y;

  const clientDeltaToWorld = useCallback(
    (dxPx: number, dyPx: number) => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) return { dx: 0, dy: 0 };
      const scale = Math.max(viewW / rect.width, viewH / rect.height);
      return { dx: dxPx * scale, dy: dyPx * scale };
    },
    [viewW, viewH]
  );

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    // Middle-wheel hold (button === 1) or Alt + primary button for smooth pan
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsPanning(true);
      dragRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    e.preventDefault();
    const { dx, dy } = clientDeltaToWorld(
      e.clientX - dragRef.current.startClientX,
      e.clientY - dragRef.current.startClientY
    );
    pendingPanRef.current = {
      x: dragRef.current.startPanX - dx,
      y: dragRef.current.startPanY - dy,
    };
    if (panRafRef.current === null) {
      panRafRef.current = requestAnimationFrame(() => {
        panRafRef.current = null;
        if (pendingPanRef.current) setPan(pendingPanRef.current);
      });
    }
  };

  const stopPan = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setIsPanning(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(0.45, Math.min(4.5, Number((z * factor).toFixed(3)))));
  };

  const floorIssues = useMemo(() => issues.filter((i) => i.floor_id === floor.id), [issues, floor.id]);
  const patternId = `grid2d_${floor.id}`;
  const majorId = `grid2d_major_${floor.id}`;

  const floorStaticLayers = useMemo(() => {
    return (
      <>
        {/* Spaces */}
        {floor.spaces.map((space) => {
          const ring = space.polygon[0] ?? [];
          const pts = ring.map(([x, y]) => `${x},${-y}`).join(" ");
          const selected = space.id === selectedSpaceId;
          const palette = SPACE_STYLE[space.type] ?? SPACE_STYLE.room;
          const b = polyBounds(ring);
          const { lines, fontSize } = fitLabel(space.name, b.w, b.h);
          const lineStep = fontSize * 1.18;
          const startY = -space.label_point[1] - ((lines.length - 1) * lineStep) / 2;

          return (
            <g
              key={space.id}
              style={{ cursor: "pointer" }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectSpace(space.id);
              }}
            >
              <polygon
                points={pts}
                fill={selected ? "#c7f2ec" : palette.fill}
                stroke={selected ? "#1f9b8f" : palette.stroke}
                strokeWidth={selected ? 0.18 : 0.08}
                strokeLinejoin="round"
              />

              {/* Subtle stair tread marks for stairwells */}
              {space.type === "stairwell" &&
                [0.25, 0.42, 0.58, 0.75].map((t) => (
                  <line
                    key={t}
                    x1={b.cx - b.w * 0.32}
                    y1={-(b.cy - b.h * 0.36 + t * b.h * 0.72)}
                    x2={b.cx + b.w * 0.32}
                    y2={-(b.cy - b.h * 0.36 + t * b.h * 0.72)}
                    stroke="rgba(243,152,26,0.34)"
                    strokeWidth={0.07}
                  />
                ))}

              {/* Wrapped, proportionally scaled non-overlapping labels */}
              <text
                x={space.label_point[0]}
                y={startY}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={space.type === "corridor" ? Math.min(0.52, fontSize) : fontSize}
                fontWeight={space.type === "corridor" ? "600" : "700"}
                fontFamily="Plus Jakarta Sans, DM Sans, sans-serif"
                fill={space.type === "corridor" ? "#5a6b82" : "#1e2738"}
                opacity={space.type === "corridor" ? 0.76 : 1}
                stroke="#ffffff"
                strokeWidth={fontSize * 0.24}
                paintOrder="stroke"
                strokeLinejoin="round"
              >
                {lines.map((line, i) => (
                  <tspan key={i} x={space.label_point[0]} dy={i === 0 ? 0 : lineStep}>
                    {line}
                  </tspan>
                ))}
              </text>
            </g>
          );
        })}

        {/* Architectural Walls */}
        <g strokeLinecap="round" strokeLinejoin="round">
          {floor.walls.map((wall) =>
            wall.centerline.slice(0, -1).map((p1, idx) => {
              const p2 = wall.centerline[idx + 1];
              return (
                <line
                  key={`${wall.id}_${idx}`}
                  x1={p1[0]}
                  y1={-p1[1]}
                  x2={p2[0]}
                  y2={-p2[1]}
                  stroke={wall.is_exterior ? "#334358" : "#6b7e96"}
                  strokeWidth={Math.max(wall.is_exterior ? 0.24 : 0.14, wall.thickness_m)}
                />
              );
            })
          )}
        </g>

        {/* Crisp Openings / Door Symbols */}
        {floor.openings.map((opn) => {
          const isAccessible = opn.accessibility.wheelchair_accessible;
          const color = isAccessible ? "#28b5a8" : "#f3981a";
          const half = Math.max(0.32, opn.width_m / 2);
          return (
            <g
              key={opn.id}
              transform={`translate(${opn.center[0]}, ${-opn.center[1]}) rotate(${opn.angle_deg - 90})`}
            >
              <line x1={-half} y1={0} x2={half} y2={0} stroke="#ffffff" strokeWidth={0.28} />
              <line x1={-half} y1={0} x2={half} y2={0} stroke={color} strokeWidth={0.14} strokeLinecap="round" />
              <path
                d={`M ${-half} 0 A ${opn.width_m * 0.72} ${opn.width_m * 0.72} 0 0 1 ${-half + opn.width_m * 0.72} ${-opn.width_m * 0.72}`}
                fill={color}
                fillOpacity={0.14}
                stroke={color}
                strokeWidth={0.07}
                strokeDasharray="0.16 0.12"
              />
            </g>
          );
        })}

        {/* Flagged Verification Issues */}
        {floorIssues.map((iss) => (
          <g key={iss.id}>
            <circle
              cx={iss.location[0]}
              cy={-iss.location[1]}
              r={0.48}
              fill={iss.severity === "blocking" ? "#fde8e7" : "#fef2dd"}
              stroke={iss.severity === "blocking" ? "#e25d58" : "#f3981a"}
              strokeWidth={0.11}
            />
            <text
              x={iss.location[0]}
              y={-iss.location[1]}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="0.56"
              fontWeight="800"
              fill={iss.severity === "blocking" ? "#b91c1c" : "#9c5606"}
            >
              !
            </text>
          </g>
        ))}
      </>
    );
  }, [floor, floorIssues, selectedSpaceId, onSelectSpace]);

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        background: "#edf2f7",
        borderRadius: 22,
        overflow: "hidden",
      }}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
    >
      <svg
        ref={svgRef}
        viewBox={`${viewX} ${viewY} ${viewW} ${viewH}`}
        style={{
          width: "100%",
          height: "100%",
          display: "block",
          cursor: isPanning ? "grabbing" : "default",
          userSelect: "none",
          touchAction: "none",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopPan}
        onPointerCancel={stopPan}
        onWheel={handleWheel}
        onClick={() => {
          if (!isPanning) onSelectSpace(null);
        }}
      >
        <defs>
          <pattern id={patternId} width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M 1 0 L 0 0 0 1" fill="none" stroke="rgba(148,163,184,0.22)" strokeWidth="0.03" />
          </pattern>
          <pattern id={majorId} width="4" height="4" patternUnits="userSpaceOnUse">
            <rect width="4" height="4" fill={`url(#${patternId})`} />
            <path d="M 4 0 L 0 0 0 4" fill="none" stroke="rgba(100,116,139,0.24)" strokeWidth="0.055" />
          </pattern>
        </defs>

        {/* Infinite-feel architectural blueprint grid */}
        <rect
          x={baseBox.x - 80}
          y={baseBox.y - 80}
          width={baseBox.w + 160}
          height={baseBox.h + 160}
          fill={`url(#${majorId})`}
        />

        {/* Floor slab backdrop (no SVG feDropShadow filter for instant pan/zoom) */}
        <rect
          x={floor.bounds_m.min_x - 0.15}
          y={-floor.bounds_m.max_y - 0.15}
          width={floor.bounds_m.max_x - floor.bounds_m.min_x + 0.3}
          height={floor.bounds_m.max_y - floor.bounds_m.min_y + 0.3}
          rx={0.28}
          fill="#ffffff"
          stroke="rgba(30,39,56,0.12)"
          strokeWidth={0.14}
        />

        {floorStaticLayers}
      </svg>

      {/* Bottom-left subtle compass + pan hint */}
      <div
        style={{
          position: "absolute",
          left: 14,
          bottom: 14,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 12px",
          borderRadius: 9999,
          background: "rgba(255,255,255,0.72)",
          border: "1px solid rgba(255,255,255,0.9)",
          backdropFilter: "blur(12px)",
          fontSize: 11.5,
          fontWeight: 600,
          color: "#4c5b75",
          pointerEvents: "none",
        }}
      >
        <span style={{ color: "#28b5a8", fontWeight: 800 }}>↑ N</span>
        <span>Hold mid-wheel to pan · Scroll to zoom</span>
      </div>

      {/* Bottom-right tactile zoom & reset pill */}
      <div
        style={{
          position: "absolute",
          right: 14,
          bottom: 14,
          display: "flex",
          alignItems: "center",
          gap: 4,
          padding: 4,
          borderRadius: 9999,
          background: "rgba(255,255,255,0.78)",
          border: "1px solid rgba(255,255,255,0.92)",
          backdropFilter: "blur(12px)",
          boxShadow: "0 8px 20px -6px rgba(30,39,56,0.14)",
        }}
      >
        <button
          type="button"
          className="btn btn-sm"
          style={{ minWidth: 30, padding: "4px 8px", borderRadius: 9999, border: 0 }}
          onClick={() => setZoom((z) => Math.max(0.45, Number((z / 1.18).toFixed(2))))}
          aria-label="Zoom out"
        >
          −
        </button>
        <span className="mono" style={{ fontSize: 11.5, minWidth: 42, textAlign: "center", color: "#1e2738", fontWeight: 700 }}>
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="btn btn-sm"
          style={{ minWidth: 30, padding: "4px 8px", borderRadius: 9999, border: 0 }}
          onClick={() => setZoom((z) => Math.min(4.5, Number((z * 1.18).toFixed(2))))}
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          className="btn btn-sm"
          style={{ padding: "4px 10px", borderRadius: 9999, border: 0, fontSize: 11.5 }}
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          Reset
        </button>
      </div>
    </div>
  );
}
