// "Stay quiet for": each phone picks people it wants no "Near the door" alert about. The door watcher says who it sees,
// and whether the door was opened (from inside, or by someone with a key). Checked on saved clips (Jan 1, 2027): people
// coming home are recognized within about a second of reaching the door, and on the way out the door opens before anyone
// is near. An unknown face next to a known one is usually the same person seen badly, so it doesn't count as a stranger.
export interface Who { /** people/{id} of everyone recognized. */ ids: string[]; /** The door has been open. */ opened: boolean }
export const NOBODY: Who = { ids: [], opened: false };
/** How long an alert may wait to find out who it is. */
export const HOLD_MS = 4_000;
/** 'wait': nobody can say yet. */
export function verdict(quietFor: string[], who: Who): 'alert' | 'quiet' | 'wait' {
  if (!quietFor.length) return 'alert';
  if (who.ids.some((id) => !quietFor.includes(id))) return 'alert';
  return who.ids.length || who.opened ? 'quiet' : 'wait';
}
export const quietList = (d: { quietFor?: unknown }): string[] => Array.isArray(d.quietFor) ? d.quietFor.filter((x) => typeof x === 'string').sort() : [];

/** Gathers who is there over one visit, from the live video. */
export class WhoWatch {
  private hits = new Map<string, number>();
  private open = 0;
  who: Who = NOBODY;
  /** A face that matched someone. True when that is news. */
  face(id: string): boolean {
    const n = (this.hits.get(id) ?? 0) + 1;
    this.hits.set(id, n);
    if (n !== 2) return false;   // never on one lucky picture
    this.who = { ...this.who, ids: [...this.who.ids, id] };
    return true;
  }
  /** Whether this picture shows the door shut. */
  door(shut: boolean): boolean {
    if (shut || this.who.opened || ++this.open < 2) return false;
    this.who = { ...this.who, opened: true };
    return true;
  }
}
