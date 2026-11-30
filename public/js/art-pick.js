// Pure part of the event compositions (no browser imports, so it can be tested in Node).

export const COLORS = ['s-red', 's-cobalt', 's-ochre', 's-ink', 's-sage'];

export function hash(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h >>> 0;
}

/** Four different colors, mirroring and shape variant for an event, derived from its id. */
export function pick(seed) {
  const h = hash(String(seed));
  const start = h % COLORS.length;
  const step = 1 + ((h >>> 3) % 2); // 1 or 2: with 5 colors both give 4 different ones
  const colors = Array.from({ length: 4 }, (_, i) => COLORS[(start + i * step) % COLORS.length]);
  return { colors, flip: (h >>> 5) % 2 === 1, variant: (h >>> 7) % 3 };
}
