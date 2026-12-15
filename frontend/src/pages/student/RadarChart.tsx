/**
 * Draw one spoke per skill or metric.
 * A larger percentage places its point farther from the center.
 */
export default function RadarChart({ values, size = 180 }: { values: { label: string; value: number }[]; size?: number }) {
  const center = size / 2;
  const maxRadius = center - 28; // Margin for axis label text
  const totalAxes = values.length;

  // Calculates Cartesian (x, y) coordinates from polar angle and percentage
  const toXY = (axisIndex: number, percentage: number) => {
    const angle = (axisIndex * 2 * Math.PI) / totalAxes - Math.PI / 2;
    return {
      x: center + percentage * maxRadius * Math.cos(angle),
      y: center + percentage * maxRadius * Math.sin(angle),
    };
  };

  const gridLevels = [0.25, 0.5, 0.75, 1];
  const dataPoints = values.map((v, i) => toXY(i, v.value / 100));
  const polygonPoints = dataPoints.map(p => `${p.x},${p.y}`).join(' ');

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible">
      {/* Background concentric grid polygons (25%, 50%, 75%, 100%) */}
      {gridLevels.map(level => {
        const ringPoints = values.map((_, i) => {
          const pt = toXY(i, level);
          return `${pt.x},${pt.y}`;
        }).join(' ');
        return (
          <polygon
            key={level}
            points={ringPoints}
            fill="none"
            stroke="#e2e8f0"
            strokeWidth="1"
          />
        );
      })}

      {/* Axis spokes from center to 100% outer ring */}
      {values.map((_, i) => {
        const outerPt = toXY(i, 1);
        return (
          <line
            key={i}
            x1={center}
            y1={center}
            x2={outerPt.x}
            y2={outerPt.y}
            stroke="#e2e8f0"
            strokeWidth="1"
          />
        );
      })}

      {/* Filled data polygon representing candidate capability */}
      <polygon
        points={polygonPoints}
        fill="rgba(99,102,241,0.15)"
        stroke="#6366f1"
        strokeWidth="2"
        className="radar-polygon"
      />

      {/* Circular markers at each vertex */}
      {dataPoints.map((pt, i) => (
        <circle
          key={i}
          cx={pt.x}
          cy={pt.y}
          r="4"
          fill="#6366f1"
          stroke="white"
          strokeWidth="2"
          className="score-glow"
        />
      ))}

      {/* Axis labels positioned just outside the outer ring */}
      {values.map((v, i) => {
        const labelPt = toXY(i, 1.22);
        return (
          <text
            key={i}
            x={labelPt.x}
            y={labelPt.y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize="9"
            fontWeight="600"
            fill="#64748b"
            fontFamily="Inter, sans-serif"
          >
            {v.label}
          </text>
        );
      })}
    </svg>
  );
}
