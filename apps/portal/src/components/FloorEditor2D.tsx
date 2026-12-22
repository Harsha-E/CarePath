import { useMemo } from "react";
import type { Floor, VerificationIssue } from "../../../../contracts/ts/index.ts";

interface Props {
  floor: Floor;
  issues: VerificationIssue[];
  selectedSpaceId: string | null;
  onSelectSpace: (id: string | null) => void;
}

export function FloorEditor2D({ floor, issues, selectedSpaceId, onSelectSpace }: Props) {
  const viewBox = useMemo(() => {
    const pad = 2.5;
    const minX = floor.bounds_m.min_x - pad;
    const minY = -floor.bounds_m.max_y - pad;
    const w = Math.max(8, floor.bounds_m.max_x - floor.bounds_m.min_x + pad * 2);
    const h = Math.max(8, floor.bounds_m.max_y - floor.bounds_m.min_y + pad * 2);
    return `${minX} ${minY} ${w} ${h}`;
  }, [floor]);

  const floorIssues = issues.filter((i) => i.floor_id === floor.id);

  return (
    <svg
      viewBox={viewBox}
      style={{ width: "100%", height: "100%", background: "#f8fafc" }}
      onClick={() => onSelectSpace(null)}
    >
      {/* Subtle architectural coordinate grid */}
      <defs>
        <pattern id="grid2d" width="2" height="2" patternUnits="userSpaceOnUse">
          <path d="M 2 0 L 0 0 0 2" fill="none" stroke="#e2e8f0" strokeWidth="0.06" />
        </pattern>
      </defs>
      <rect
        x={floor.bounds_m.min_x - 20}
        y={-floor.bounds_m.max_y - 20}
        width={floor.bounds_m.max_x - floor.bounds_m.min_x + 40}
        height={floor.bounds_m.max_y - floor.bounds_m.min_y + 40}
        fill="url(#grid2d)"
      />

      {/* Spaces (invert Y for SVG screen coordinates so +Y points North/Up) */}
      {floor.spaces.map((space) => {
        const pts = (space.polygon[0] ?? []).map(([x, y]) => `${x},${-y}`).join(" ");
        const selected = space.id === selectedSpaceId;
        const fill = selected
          ? "#bfdbfe"
          : space.type === "corridor"
            ? "#f1f5f9"
            : space.type === "elevator_shaft"
              ? "#ccfbf1"
              : space.type === "stairwell"
                ? "#fef3c7"
                : "#e2e8f0";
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
              fill={fill}
              stroke={selected ? "#2563eb" : space.accessibility.verified ? "#0f766e" : "#b45309"}
              strokeWidth={selected ? 0.22 : 0.1}
            />
            <text
              x={space.label_point[0]}
              y={-space.label_point[1]}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="0.72"
              fontWeight="600"
              fill="#0f172a"
            >
              {space.name}
            </text>
          </g>
        );
      })}

      {/* Walls */}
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
              stroke={wall.is_exterior ? "#1e293b" : "#475569"}
              strokeWidth={Math.max(0.18, wall.thickness_m)}
              strokeLinecap="square"
            />
          );
        })
      )}

      {/* Openings / Doors */}
      {floor.openings.map((opn) => (
        <circle
          key={opn.id}
          cx={opn.center[0]}
          cy={-opn.center[1]}
          r={opn.width_m / 2}
          fill={opn.accessibility.wheelchair_accessible ? "#10b981" : "#f59e0b"}
          fillOpacity={0.35}
          stroke={opn.accessibility.wheelchair_accessible ? "#047857" : "#b45309"}
          strokeWidth={0.12}
        />
      ))}

      {/* Flagged verification issues */}
      {floorIssues.map((iss) => (
        <g key={iss.id}>
          <circle
            cx={iss.location[0]}
            cy={-iss.location[1]}
            r={0.55}
            fill={iss.severity === "blocking" ? "#fee2e2" : "#fef3c7"}
            stroke={iss.severity === "blocking" ? "#dc2626" : "#d97706"}
            strokeWidth={0.14}
          />
          <text
            x={iss.location[0]}
            y={-iss.location[1]}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize="0.65"
            fontWeight="700"
            fill={iss.severity === "blocking" ? "#b91c1c" : "#b45309"}
          >
            !
          </text>
        </g>
      ))}
    </svg>
  );
}
