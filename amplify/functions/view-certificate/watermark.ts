/**
 * Draws the "SYSTEM GENERATED" watermark on a certificate PNG, on the server:
 * diagonal tiles in rgba(138,48,64,0.30) with a pale outline over the certificate,
 * plus a footer band added BELOW it (so nothing printed on the certificate is
 * covered) with the viewing-only notice and who viewed it.
 *
 * Text is drawn through SVG (librsvg inside sharp), which needs a font on the
 * Lambda: the sharp layer ships DejaVu Sans and a fonts.conf (FONTCONFIG_PATH).
 */
const NOTICE = 'SYSTEM GENERATED COPY — FOR VIEWING ONLY. Not valid as a certified copy without the parish seal and the signature of the parish priest.';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!));

/** Greedy word wrap using a rough average glyph width. */
function wrap(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && (line + ' ' + word).length > maxChars) { lines.push(line); line = word; } else line = line ? line + ' ' + word : word;
  }
  if (line) lines.push(line);
  return lines;
}

export type WatermarkInfo = { viewer: string; date: string; reference: string };

export async function watermarkPng(png: Buffer, info: WatermarkInfo): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const meta = await sharp(png).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) throw new Error('Not an image');

  // Footer text.
  const fs = Math.max(13, Math.round(w * 0.017));
  const maxChars = Math.max(20, Math.floor((w - fs * 2) / (fs * 0.56)));
  const lines = [
    ...wrap(NOTICE, maxChars),
    ...wrap(`Viewed by ${info.viewer} on ${info.date} · Ref. ${info.reference}`, maxChars),
  ];
  const lineH = Math.round(fs * 1.45);
  const band = Math.round(lines.length * lineH + fs * 1.4);
  const total = h + band;

  // Diagonal tiles over the certificate area only.
  const tileFs = Math.max(18, Math.round(w * 0.05));
  const tileW = Math.round(tileFs * 16 * 0.75 + tileFs * 2);
  const tileH = Math.round(tileFs * 4);
  const footer = lines.map((l, i) =>
    `<text x="${Math.round(fs)}" y="${h + Math.round(fs * 1.5 + i * lineH)}" font-size="${fs}" fill="#4a1f28" font-weight="${i === 0 ? 'bold' : 'normal'}">${esc(l)}</text>`).join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${total}" viewBox="0 0 ${w} ${total}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif">
  <defs>
    <pattern id="tile" width="${tileW}" height="${tileH}" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)">
      <text x="${Math.round(tileW / 2)}" y="${Math.round(tileH / 2)}" text-anchor="middle" font-size="${tileFs}" font-weight="bold"
        fill="#8a3040" fill-opacity="0.30" stroke="#ffffff" stroke-opacity="0.55" stroke-width="${Math.max(1, Math.round(tileFs / 18))}">SYSTEM GENERATED</text>
    </pattern>
  </defs>
  <rect x="0" y="0" width="${w}" height="${h}" fill="url(#tile)"/>
  <rect x="0" y="${h}" width="${w}" height="${band}" fill="#f6eef0"/>
  <line x1="0" y1="${h}" x2="${w}" y2="${h}" stroke="#8a3040" stroke-width="2"/>
  ${footer}
</svg>`;

  return sharp(png)
    .ensureAlpha()
    .extend({ bottom: band, background: { r: 255, g: 255, b: 255, alpha: 1 } })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toBuffer();
}
