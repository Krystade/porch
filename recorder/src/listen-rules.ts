// Which sounds become labels. The model scores 527 AudioSet classes per 3 s window; a label sticks when any window
// scores its classes at or above the threshold. Thresholds are starting points, checked against real door clips.
export interface Window { at: number; probs: Record<string, number> }
export const SOUNDS: { tag: string; labels: string[]; min: number }[] = [
  { tag: 'knock', labels: ['Knock'], min: 0.3 },
  { tag: 'dog', labels: ['Bark', 'Dog', 'Bow-wow', 'Growling'], min: 0.3 },
  { tag: 'voices', labels: ['Speech', 'Male speech, man speaking', 'Female speech, woman speaking', 'Conversation', 'Child speech, kid speaking'], min: 0.35 },
  { tag: 'shouting', labels: ['Shout', 'Yell', 'Screaming', 'Children shouting'], min: 0.3 },
  { tag: 'glass', labels: ['Shatter', 'Smash, crash'], min: 0.3 },
];

export function heard(windows: Window[]): { tags: string[]; speech: boolean } {
  const tags = SOUNDS.filter((s) => windows.some((w) => s.labels.some((l) => (w.probs[l] ?? 0) >= s.min))).map((s) => s.tag);
  // Transcribe on a weaker speech signal than the "voices" label needs: a missed transcript costs more than a wasted one.
  const speech = windows.some((w) => (w.probs['Speech'] ?? 0) >= 0.15);
  return { tags, speech };
}
