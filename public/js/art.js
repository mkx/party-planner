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

import { pick } from './art-pick.js';

/**
 * Composition for one event: same event → same picture. `strip` shows a slim band of it.
 * Colors and arrangement (mirrored or not, which shapes) come from the event id.
 */
export function Composition({ seed, strip = false }) {
  const { colors: c, flip, variant } = pick(seed);
  if (strip) return Strip({ c, flip, variant });
  return html`
    <svg class="composition hero" viewBox="0 0 390 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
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

/**
 * Slim band for the guest page: its own arrangement in the event's colors, every shape fully
 * inside the 48-unit height. Drawn 780 wide and cut only on the right on narrow screens
 * (the page is never wider than that, so nothing is cut at the top or bottom).
 */
function Strip({ c, flip, variant }) {
  const unit = (x, k) => {
    // One 260-wide motif, repeated three times with shifted colors.
    const col = (i) => c[(i + k) % 4];
    return html`<g transform=${`translate(${x} 0)`}>
      <rect class=${col(0)} x="0" y="0" width="86" height="48" />
      <circle class="s-paper" cx="26" cy="24" r="9" />
      <circle class=${col(1)} cx="86" cy="24" r="24" />
      ${variant === 0 && html`<rect class=${col(2)} x="134" y="12" width="36" height="36" />`}
      ${variant === 1 && html`<circle class=${col(2)} cx="152" cy="30" r="18" />`}
      ${variant === 2 && html`<rect class=${col(2)} x="124" y="20" width="56" height="14" />`}
      <path class=${col(3)} d="M190 48 A26 26 0 0 1 242 48 Z" />
    </g>`;
  };
  return html`
    <svg class="composition strip" viewBox="0 0 780 48" preserveAspectRatio=${flip ? 'xMaxYMid slice' : 'xMinYMid slice'} aria-hidden="true">
      ${unit(0, 0)} ${unit(260, 1)} ${unit(520, 2)}
    </svg>
  `;
}
