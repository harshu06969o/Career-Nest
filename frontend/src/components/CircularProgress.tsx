/**
 * ============================================================================
 * CIRCULAR PROGRESS SCORE RING (CircularProgress.tsx)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Renders an animated SVG circular gauge displaying a percentage match score (0-100%).
 * - Color-codes the progress indicator dynamically based on compatibility:
 *   * >= 80%: Emerald Green (#059669) - High match
 *   * >= 60%: Amber Orange (#d97706) - Moderate match
 *   * < 60%:  Crimson Red (#dc2626)  - Low match / skill gap
 * 
 * MATHEMATICS OF SVG CIRCULAR PROGRESS:
 * 1. Radius: `radius = (size - stroke) / 2` (accounts for stroke width so it doesn't clip).
 * 2. Circumference: `C = 2 * Math.PI * radius` (total length of the circle border).
 * 3. Filled Length: `filled = (score / 100) * circumference`.
 * 4. `strokeDasharray = circumference`: Sets dash length to the entire circle circumference.
 * 5. `strokeDashoffset = circumference - filled`: Offsets the dash so only `filled` length is visible.
 * 6. `transform: rotate(-90deg)`: Default SVG circles start drawing at 3 o'clock (right).
 *    Rotating -90 degrees makes the progress ring start cleanly at 12 o'clock (top)!
 * 
 * CONNECTS TO:
 * - Student Dashboard (`../pages/student/Dashboard.tsx`): Displays job match scores
 * - Recruiter Dashboard (`../pages/recruiter/Dashboard.tsx`): Displays applicant rankings
 * ============================================================================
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
