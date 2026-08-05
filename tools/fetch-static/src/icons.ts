import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Augment icon fetcher (opt-in via --icons). Downloads each augment's HUD icon
 * from CommunityDragon's game-asset mirror into data/raw/icons/augments/
 * <apiName>.png. These feed packages/ocr/scripts/build-icon-hashes.ts, which
 * turns them into the dHash index used to identify picked augments in the HUD
 * tray — the icons themselves are never shipped.
 *
 * Snapshot augments carry `iconPath` like
 *   "assets/ux/cherry/augments/icons/warmuproutine_small.png"
 * and the corresponding live asset is
 *   https://raw.communitydragon.org/latest/game/<iconPath>
 * (verified pattern; lowercase path, HTTP 200).
 */

const USER_AGENT = 'arena-brain/0.1 (personal project)';
const TIMEOUT_MS = 15_000;
/** Parallel downloads — polite to the CDN while still finishing ~225 files fast. */
const CONCURRENCY = 4;

export const CDRAGON_GAME_ASSET_BASE = 'https://raw.communitydragon.org/latest/game/';

export interface IconTarget {
  apiName: string;
  iconPath: string;
}

export interface IconFetchSummary {
  fetched: number;
  skipped: number;
  failed: number;
  failures: string[];
}

export function iconUrl(iconPath: string): string {
  // CDragon serves game assets under lowercase paths.
  return `${CDRAGON_GAME_ASSET_BASE}${iconPath.toLowerCase()}`;
}

/** Extract deduped fetch targets from snapshot augments (entries without iconPath are skipped). */
export function iconTargets(
  augments: ReadonlyArray<{ apiName: string; iconPath?: string }>,
): IconTarget[] {
  const seen = new Set<string>();
  const targets: IconTarget[] = [];
  for (const a of augments) {
    if (a.iconPath === undefined || a.iconPath === '' || seen.has(a.apiName)) continue;
    seen.add(a.apiName);
    targets.push({ apiName: a.apiName, iconPath: a.iconPath });
  }
  return targets;
}

async function fetchPng(url: string): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'image/png,image/*' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** One retry with a small jitter, mirroring fetchOpggChampion's rationale. */
async function fetchPngWithRetry(url: string): Promise<Buffer> {
  try {
    return await fetchPng(url);
  } catch (firstError) {
    await new Promise((r) => setTimeout(r, 500 + Math.floor(Math.random() * 500)));
    try {
      return await fetchPng(url);
    } catch {
      throw firstError;
    }
  }
}

/**
 * Download every target icon into destDir (idempotent: existing files are
 * skipped, individual failures are reported but never abort the run).
 */
export async function fetchAugmentIcons(
  targets: readonly IconTarget[],
  destDir: string,
): Promise<IconFetchSummary> {
  await mkdir(destDir, { recursive: true });
  const summary: IconFetchSummary = { fetched: 0, skipped: 0, failed: 0, failures: [] };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < targets.length) {
      const target = targets[next++];
      if (target === undefined) break;
      const file = path.join(destDir, `${target.apiName}.png`);
      try {
        await stat(file);
        summary.skipped++;
        continue;
      } catch {
        // Not downloaded yet.
      }
      try {
        const png = await fetchPngWithRetry(iconUrl(target.iconPath));
        await writeFile(file, png);
        summary.fetched++;
      } catch (err) {
        summary.failed++;
        summary.failures.push(target.apiName);
        console.warn(`[fetch-static] icon ${target.apiName} failed:`, err instanceof Error ? err.message : err);
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return summary;
}
