/**
 * ============================================================================
 * TAILWIND CLASS MERGING UTILITY (cn.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Provides a lightweight, high-performance helper function (`cn`) to combine
 *   and resolve Tailwind CSS class names dynamically.
 * 
 * WHY DO WE NEED BOTH `clsx` AND `tailwind-merge`?
 * 1. `clsx`:
 *    - Allows conditional class toggling based on boolean expressions.
 *    - Example: `clsx('btn', isPrimary && 'btn-primary', isHidden && 'hidden')`
 * 2. `tailwind-merge`:
 *    - Fixes Tailwind CSS conflict resolution.
 *    - In plain CSS, if you write `<div class="p-4 p-2">`, the order in the stylesheet
 *      decides which wins, NOT the order in your string!
 *    - `tailwind-merge` understands Tailwind's rules and correctly resolves conflicts:
 *      `twMerge('p-4', 'p-2')` -> outputs `'p-2'`.
 * 
 * USAGE EXAMPLE:
 * ```tsx
 * <button className={cn('px-4 py-2 bg-indigo-600', isLarge && 'px-6 py-3', customClassName)}>
 *   Click Me
 * </button>
 * ```
 * ============================================================================
 */

import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Combines conditional class names and resolves conflicting Tailwind styles.
 * 
 * @param inputs - Array of class strings, conditionals, or objects.
 * @returns Clean, deduplicated CSS class string.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
