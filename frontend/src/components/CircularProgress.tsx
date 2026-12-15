/**
 * Draw a percentage as a ring.
 * The visible part of the circle grows with the score.
 */
import { cn } from '../lib/cn';

interface CircularProgressProps {
  score: number;       // Compatibility percentage (0 to 100)
  size?: number;       // Diameter of SVG circle in pixels (defaults to 80px)
  stroke?: number;     // Ring border thickness in pixels (defaults to 8px)
  className?: string;  // Optional extra CSS classes
}

export default function CircularProgress({ 
  score, 
  size = 80, 
  stroke = 8, 
  className 
}: CircularProgressProps) {
  // Calculate SVG circle dimensions
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const filled = (Math.min(Math.max(score, 0), 100) / 100) * circumference;

  // Determine indicator color based on score tier
  const color =
    score >= 80 ? '#059669'   // Emerald green for high match
    : score >= 60 ? '#d97706' // Amber for moderate match
    : '#dc2626';              // Red for low match

  return (
    <div 
      className={cn('relative inline-flex items-center justify-center select-none', className)}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        style={{ transform: 'rotate(-90deg)' }} // Rotate so progress starts at 12 o'clock
      >
        {/* Background Track Circle */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#e2e8f0" // Slate-200 for clean visibility on light surfaces
          strokeWidth={stroke}
        />
        {/* Animated Progress Fill Ring */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round" // Rounded pill caps at the ends of the progress line
          strokeDasharray={circumference}
          strokeDashoffset={circumference - filled}
          style={{ transition: 'stroke-dashoffset 0.6s cubic-bezier(0.16, 1, 0.3, 1)' }}
        />
      </svg>

      {/* Percentage Center Text */}
      <span
        className="absolute text-xs font-bold tracking-tight"
        style={{ color }}
      >
        {Math.round(score)}%
      </span>
    </div>
  );
}
