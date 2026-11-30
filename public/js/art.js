// Geometric shapes after Sophie Taeuber-Arp: the logo and a composition per event.
import { html } from './lib.js';

/** Logo: four squares with circles and a quarter circle. Colors follow the theme (dark mode). */
export const Logo = () => html`
  <svg class="logo" viewBox="0 0 100 100" aria-hidden="true">
    <rect class="s-red" x="10" y="10" width="38" height="38" />
    <circle class="s-cobalt" cx="71" cy="29" r="19" />
    <path class="s-ochre" d="M10 90 A38 38 0 0 1 48 52 L48 90 Z" />
    <rect class="s-ink" x="52" y="52" width="38" height="38" />
    <circle class="s-red" cx="71" cy="71" r="12" />
  </svg>
`;

function hash(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

const COLORS = ['s-red', 's-cobalt', 's-ochre', 's-ink', 's-sage'];

/**
 * Composition for one event: same event → same picture. `strip` shows a slim band of it.
 * Colors and arrangement (mirrored or not, which shapes) come from the event id.
 */
export function Composition({ seed, strip = false }) {
  const h = hash(String(seed));
  const start = h % COLORS.length;
  const c = Array.from({ length: 4 }, (_, i) => COLORS[(start + i * (1 + ((h >> 3) % 2))) % COLORS.length]);
  const flip = (h >> 5) % 2 === 1;
  const variant = (h >> 7) % 3;
  return html`
    <svg class=${'composition ' + (strip ? 'strip' : 'hero')} viewBox="0 0 390 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g transform=${flip ? 'translate(390 0) scale(-1 1)' : ''}>
        <rect class=${c[0]} x="0" y="0" width="150" height="150" />
        <circle class=${c[1]} cx="150" cy="75" r="56" />
        ${variant === 0 && html`<rect class=${c[2]} x="236" y="22" width="64" height="64" />`}
        ${variant === 1 && html`<circle class=${c[2]} cx="268" cy="54" r="34" />`}
        ${variant === 2 && html`<rect class=${c[2]} x="226" y="30" width="110" height="26" />`}
        <circle class=${c[3]} cx="330" cy="112" r="30" />
        <path class=${c[0]} d="M236 150 A64 64 0 0 1 300 86 L300 150 Z" />
        <circle class="s-paper" cx="54" cy="104" r="20" />
      </g>
    </svg>
  `;
}
