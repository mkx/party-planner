// QR codes, generated in the browser: links (with their secret) never leave the device.
import { html, useMemo } from './lib.js';
import qrcode from '../vendor/qrcode.js';

/**
 * QR code as SVG: black on white with a quiet zone, the logo in the middle.
 * Error correction H (30 %) keeps it readable despite the covered centre.
 */
export function QrCode({ url, size = 240, label }) {
  const { path, n } = useMemo(() => {
    const qr = qrcode(0, 'H');
    qr.addData(url);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { path: d, n: count + 8 };
  }, [url]);
  // Logo: about 20 % of the code's width, on a white square.
  const box = Math.round((n - 8) * 0.22);
  const x = (n - box) / 2;
  return html`
    <svg class="qr" viewBox=${`0 0 ${n} ${n}`} width=${size} height=${size} role="img" aria-label=${label ?? 'QR code'} shape-rendering="crispEdges">
      <rect width=${n} height=${n} fill="#fff" />
      <path d=${path} fill="#000" />
      <rect x=${x - 0.6} y=${x - 0.6} width=${box + 1.2} height=${box + 1.2} fill="#fff" />
      <g transform=${`translate(${x} ${x}) scale(${box / 100})`} shape-rendering="geometricPrecision">
        <rect x="10" y="10" width="38" height="38" fill="#d2452c" />
        <circle cx="71" cy="29" r="19" fill="#2f55a4" />
        <path d="M10 90 A38 38 0 0 1 48 52 L48 90 Z" fill="#e6b23a" />
        <rect x="52" y="52" width="38" height="38" fill="#1c1b19" />
        <circle cx="71" cy="71" r="12" fill="#d2452c" />
      </g>
    </svg>
  `;
}
