/** The keys of a slider over the slots of a chart. */
import { clamp } from "./number.ts";

/** The share of the slots that Page Up and Page Down move over. */
const PAGE_SHARE = 0.1;

/**
 * The slot after a key on the focused chart, as the slider pattern of the
 * ARIA Authoring Practices Guide: Right and Up move one slot on, Left and
 * Down one slot back, Page Up and Page Down a tenth of the slots, and Home
 * and End jump to the ends. Escape clears the hover. Without a hover the
 * slider stands at its start, so a move counts from the first slot. Any other
 * key keeps the slot.
 */
export const slotAfterKey = (current: number | null, key: string, slots: number): number | null => {
  if (slots <= 0) {
    return null;
  }
  const page = Math.max(1, Math.round(slots * PAGE_SHARE));
  const moved = (by: number): number => clamp((current ?? 0) + by, 0, slots - 1);
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return moved(1);
    case "ArrowLeft":
    case "ArrowDown":
      return moved(-1);
    case "PageUp":
      return moved(page);
    case "PageDown":
      return moved(-page);
    case "Home":
      return 0;
    case "End":
      return slots - 1;
    case "Escape":
      return null;
    default:
      return current;
  }
};
