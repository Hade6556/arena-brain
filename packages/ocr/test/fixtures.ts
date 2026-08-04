import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { normalizeSearchName } from '@arena-brain/shared';
import type { DictEntry } from '../src/matcher.js';

const CDRAGON_PATH = fileURLToPath(
  new URL('../../../data/raw/cdragon-arena.json', import.meta.url),
);

interface CdragonAugment {
  id: number;
  name: string;
}

export function loadAugmentDict(): DictEntry[] {
  const parsed = JSON.parse(readFileSync(CDRAGON_PATH, 'utf8')) as {
    augments: CdragonAugment[];
  };
  return parsed.augments.map((a) => ({
    id: a.id,
    name: a.name,
    searchName: normalizeSearchName(a.name),
  }));
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** White 22px sans-serif text on dark #1a1a2e — mimics an augment card title line. */
export async function renderLine(text: string, width = 800, height = 40): Promise<Buffer> {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="#1a1a2e"/>` +
    `<text x="12" y="${Math.round(height * 0.7)}" font-family="sans-serif" ` +
    `font-size="22" fill="#ffffff">${escapeXml(text)}</text>` +
    `</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
