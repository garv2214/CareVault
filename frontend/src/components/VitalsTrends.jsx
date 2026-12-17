import React from "react";
import { buildTrendSeries } from "../utils/vitals";

function Sparkline({ points, color }) {
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const coords = points.map((p, idx) => {
    const x = 4 + (idx / (points.length - 1)) * 92;
    const y = 24 - ((p.value - min) / span) * 20;
    return { x, y };
  });
  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const last = coords[coords.length - 1];

  return (
    <svg className="trend-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline
        points={polyline}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="2.4" fill={color} />
    </svg>
  );
}

export default function VitalsTrends({ records, title = "Vitals & Lab Trends" }) {
  const series = buildTrendSeries(records);
  if (!series.length) return null;

  return (
    <div className="cv-card trends-card cv-reveal">
      <div className="trends-header">
        <h3>{title}</h3>
        <span className="trends-sub">Longitudinal · {series.length} marker{series.length === 1 ? "" : "s"}</span>
      </div>
      <div className="trends-list">
        {series.map((s) => {
          const color = s.direction === "up" ? "#F6C444" : s.direction === "down" ? "#A78BFA" : "#34D399";
          const arrow = s.direction === "up" ? "▲" : s.direction === "down" ? "▼" : "•";
          return (
            <div className="trend-row" key={s.key}>
              <div className="trend-label">
                <span className="trend-name">{s.label}</span>
                <span className="trend-range">
                  {s.points[0].date} → {s.points[s.points.length - 1].date}
                </span>
              </div>
              <Sparkline points={s.points} color={color} />
              <div className="trend-latest">
                <span className="trend-value">
                  {s.latest}
                  {s.unit ? ` ${s.unit}` : ""}
                </span>
                <span className={`trend-arrow trend-${s.direction}`} style={{ color }}>
                  {arrow} {s.direction === "stable" ? "stable" : `${Math.abs(s.delta).toFixed(1)}`}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
