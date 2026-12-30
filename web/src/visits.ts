// How a visit is named: who came, else what was seen or heard.
import { whoIn, type Known } from './colors';
import type { PorchEvent } from './types';

export const kindName = (k: PorchEvent['kind']) => (k === 'ring' ? 'Ring' : 'Motion');
const TAG_NAMES: Record<string, string> = { package: 'Package', vehicle: 'Vehicle', animal: 'Animal', knock: 'Knock', shouting: 'Shouting', glass: 'Glass breaking', dog: 'Dog' };

/** The title ("Sam & Alex", "Someone", "Package") and what else was seen or heard, in the order it matters. */
export function titleOf(e: PorchEvent, people: Known[]): { title: string; known: boolean; more: string[] } {
  const t = e.tags ?? [], names = whoIn(e, people).map((w) => w.name);
  const more = Object.keys(TAG_NAMES).filter((k) => t.includes(k)).map((k) => TAG_NAMES[k]);
  const title = names.length ? names.join(' & ') : t.includes('person') ? 'Someone' : more.shift() ?? kindName(e.kind);
  return { title, known: names.length > 0, more: [...(title === kindName(e.kind) ? [] : [kindName(e.kind)]), ...more.map((m) => m.toLowerCase())] };
}
