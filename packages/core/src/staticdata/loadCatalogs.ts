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
