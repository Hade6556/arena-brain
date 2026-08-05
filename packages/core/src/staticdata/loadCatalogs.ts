import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArenaItemInfo, AugmentInfo, Catalogs, ChampionBaseline } from '@arena-brain/shared';

interface CatalogManifest {
  patch: string;
  counts: { augments: number; items: number; champions: number };
  generatedAt: number;
}

export function saveCatalogs(dir: string, catalogs: Catalogs, generatedAt: number): void {
  mkdirSync(dir, { recursive: true });
  const manifest: CatalogManifest = {
    patch: catalogs.patch,
    counts: {
      augments: catalogs.augments.length,
      items: catalogs.items.length,
      champions: catalogs.champions.length,
    },
    generatedAt,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, 'augments.json'), JSON.stringify(catalogs.augments));
  writeFileSync(join(dir, 'items.json'), JSON.stringify(catalogs.items));
  writeFileSync(join(dir, 'champions.json'), JSON.stringify(catalogs.champions));
}

function readJson(dir: string, file: string): unknown {
  return JSON.parse(readFileSync(join(dir, file), 'utf8'));
}

export interface AugmentIconHashEntry {
  id: number;
  apiName?: string;
  /** 64-bit dHash as 16 hex chars (packages/ocr iconHash) */
  hash: string;
}

export interface AugmentIconHashIndex {
  version: number;
  patch: string;
  entries: AugmentIconHashEntry[];
}

/**
 * Precomputed augment-icon dHashes for the HUD tray reader. Built by
 * packages/ocr/scripts/build-icon-hashes.ts from downloaded CDragon assets.
 * Pure fs+JSON — core stays sharp-free; hashing happens in the ocr package.
 */
export function loadAugmentIconHashes(dir: string): AugmentIconHashIndex | null {
  try {
    const parsed = readJson(dir, 'augment-icon-hashes.json');
    if (typeof parsed !== 'object' || parsed === null) return null;
    const idx = parsed as Record<string, unknown>;
    if (typeof idx['version'] !== 'number' || typeof idx['patch'] !== 'string') return null;
    if (!Array.isArray(idx['entries'])) return null;
    const entries: AugmentIconHashEntry[] = [];
    for (const raw of idx['entries']) {
      if (typeof raw !== 'object' || raw === null) continue;
      const e = raw as Record<string, unknown>;
      if (typeof e['id'] !== 'number' || typeof e['hash'] !== 'string') continue;
      entries.push({
        id: e['id'],
        hash: e['hash'],
        ...(typeof e['apiName'] === 'string' ? { apiName: e['apiName'] } : {}),
      });
    }
    return entries.length > 0
      ? { version: idx['version'], patch: idx['patch'], entries }
      : null;
  } catch {
    return null;
  }
}

export function loadCatalogsFromSnapshotDir(dir: string): Catalogs | null {
  try {
    const manifest = readJson(dir, 'manifest.json');
    if (typeof manifest !== 'object' || manifest === null) return null;
    const patch = (manifest as Record<string, unknown>)['patch'];
    if (typeof patch !== 'string') return null;
    const augments = readJson(dir, 'augments.json');
    const items = readJson(dir, 'items.json');
    const champions = readJson(dir, 'champions.json');
    if (!Array.isArray(augments) || !Array.isArray(items) || !Array.isArray(champions)) return null;
    return {
      patch,
      augments: augments as AugmentInfo[],
      items: items as ArenaItemInfo[],
      champions: champions as ChampionBaseline[],
    };
  } catch {
    return null;
  }
}
