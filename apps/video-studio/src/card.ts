import { Resvg } from "@resvg/resvg-js";
import { ProductionError } from "./director.ts";

function wrap(text: string, columns: number) {
  const lines = [""];
  const segments = new Intl.Segmenter("zh", { granularity: "grapheme" });
  let used = 0;
  for (const { segment } of segments.segment(text)) {
    const width = /^[\x20-\x7e]$/.test(segment) ? 0.64 : 1;
    if (segment === "\n" || used + width > columns) {
      used = 0;
      lines.push("");
    }
    if (segment !== "\n") {
      lines[lines.length - 1] += segment;
      used += width;
    }
  }
  return lines;
}

function xml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// A legible animated storyboard for unillustrated lines, separate from supplied footage.
export function card(text: string, width: number, height: number) {
  const portrait = width < height;
  const rows = wrap(text, portrait ? 11 : 18);
  const size = Math.min(portrait ? 52 : 56, height * 0.49 / (rows.length * 1.55));
  const y = height * 0.42 + size * 0.4 - (rows.length - 1) * size * 0.775;
  const body = rows.map((row, index) =>
    `<text x="${width / 2}" y="${y + index * size * 1.55}">${xml(row)}</text>`).join("");
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#102838"/><stop offset=".65" stop-color="#285658"/>
      <stop offset="1" stop-color="#efb474"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>
    <g transform="scale(${width / 1280} ${height / 720})">
      <circle cx="987" cy="579" r="57" fill="#ffdc97"/>
      <path fill="#23515a" d="M0 565 Q130 490 320 560 T660 600 T920 612 T1280 545 V720H0Z"/>
      <path fill="#152f40" d="M0 580 Q115 583 380 630 Q625 690 890 632 T1280 586 V720H0Z"/>
      <path fill="#0b2232" d="M0 700 Q250 620 490 684 T900 699 T1280 640 V720H0Z"/>
    </g>
    <g text-anchor="middle" font-family="Songti SC, Noto Serif CJK SC, serif" font-size="${size}" fill="#fff4dd">${body}</g>
  </svg>`;
  try {
    const image = new Resvg(svg);
    if (!image.toString().includes('fill="#fff4dd"')) throw new Error();
    return image.render().asPng();
  } catch {
    throw new ProductionError("分镜文字渲染失败，请检查字符及本机字体。", "render");
  }
}
