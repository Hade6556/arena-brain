import { useState } from 'react';
import type { ReactNode } from 'react';

/**
 * EDGE-SCROLL FIX (renderer half).
 *
 * v0.1 called setInteractive(true) on mouseenter. The overlay window then
 * captured the cursor, and because it sat flush against the screen edge it ate
 * the pixels League uses for camera edge-scroll — the game became unplayable.
 *
 * Hovering now ONLY paints a highlight class. Interactivity is opt-in via the
 * `interactive` prop, driven from main/the view-model, never from hover. The
 * setInteractive(false) call on mouseleave stays as a safety net so the window
 * always releases the cursor even if something else turned interactivity on.
 *
 * The window-inset half of this fix lives in src/main/windows.ts.
 */
export function HoverZone({
  children,
  interactive = false,
}: {
  children: ReactNode;
  interactive?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const classes = ['hover-zone'];
  if (hovered) classes.push('hover-zone-hot');
  if (interactive) classes.push('hover-zone-interactive');

  return (
    <div
      className={classes.join(' ')}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        window.arenaBrain?.setInteractive(false);
      }}
    >
      {children}
    </div>
  );
}
