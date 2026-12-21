/** True when Porch is inside another page's frame (clickjacking). A meta CSP can't carry frame-ancestors. */
export function framed(w: Window = window): boolean {
  try { return w.top !== w.self; } catch { return true; }
}
