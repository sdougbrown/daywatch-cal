// Blood's wire codes for keys the stock web host does not send (`mac_key` in ui's window/core.blood).
const CODES = {
  ArrowUp: 0xf700,
  ArrowDown: 0xf701,
  ArrowLeft: 0xf702,
  ArrowRight: 0xf703,
  Home: 0xf729,
  End: 0xf72b,
  PageUp: 0xf72c,
  PageDown: 0xf72d,
};

/** Sends a calendar key to Blood. Returns whether it was one. Tab stays with the browser. */
export function forwardKey(e, inSurface, send) {
  const code = CODES[e.key];
  if (!code || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey)
    return false;
  if (!inSurface(e.target)) return false;
  // In a text field only Down means something to us: it opens the calendar.
  if (e.target.tagName === 'INPUT' && e.key !== 'ArrowDown') return false;
  e.preventDefault();
  send(e.shiftKey ? 2 : 0, code);
  return true;
}
