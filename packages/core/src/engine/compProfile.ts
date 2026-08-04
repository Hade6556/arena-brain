import {
  normalizeSearchName,
  type Catalogs,
  type CompProfile,
  type EnemyIntel,
  type GameState,
  type PlayerState,
  type TeamThreat,
} from '@arena-brain/shared';
import { deriveRoster } from './roster.js';
import { clamp01, mean } from './util.js';

interface BaselineAxes {
  ap: number;
  ad: number;
  tank: number;
  heal: number;
  cc: number;
}

const NEUTRAL_BASELINE: BaselineAxes = { ap: 0.3, ad: 0.3, tank: 0.3, heal: 0.3, cc: 0.3 };

const AD_TAGS = new Set(['damage', 'criticalstrike', 'attackspeed']);
const TANK_TAGS = new Set(['armor', 'health', 'spellblock']);

function isHealTag(tag: string): boolean {
  return tag === 'lifesteal' || tag === 'spellvamp' || tag.includes('heal') || tag.includes('vamp');
}

function baselineFor(p: PlayerState, catalogs: Catalogs): BaselineAxes {
  const byId = p.championId !== undefined
    ? catalogs.champions.find((c) => c.championId === p.championId)
    : undefined;
  const found = byId ?? catalogs.champions.find(
    (c) => c.searchName === normalizeSearchName(p.championName),
  );
  if (!found) return NEUTRAL_BASELINE;
  return { ap: found.ap, ad: found.ad, tank: found.tank, heal: found.heal, cc: found.cc };
}

function enemyProfile(p: PlayerState, catalogs: Catalogs): CompProfile {
  const base = baselineFor(p, catalogs);
  let n = 0;
  const hits = { ap: 0, ad: 0, tank: 0, heal: 0 };
  for (const item of p.items) {
    const info = catalogs.items.find((c) => c.id === item.itemId);
    if (!info) continue;
    const tags = info.tags.map((t) => t.toLowerCase());
    const ap = tags.includes('spelldamage');
    const ad = tags.some((t) => AD_TAGS.has(t));
    const tank = tags.some((t) => TANK_TAGS.has(t));
    const heal = tags.some(isHealTag);
    if (!ap && !ad && !tank && !heal) continue;
    n += 1;
    if (ap) hits.ap += 1;
    if (ad) hits.ad += 1;
    if (tank) hits.tank += 1;
    if (heal) hits.heal += 1;
  }
  const w = Math.min(0.7, n * 0.15);
  const observed = n > 0
    ? { ap: hits.ap / n, ad: hits.ad / n, tank: hits.tank / n, heal: hits.heal / n }
    : { ap: 0, ad: 0, tank: 0, heal: 0 };
  return {
    apShare: base.ap * (1 - w) + observed.ap * w,
    adShare: base.ad * (1 - w) + observed.ad * w,
    tankiness: base.tank * (1 - w) + observed.tank * w,
    healing: base.heal * (1 - w) + observed.heal * w,
    cc: base.cc,
  };
}

function averageProfiles(profiles: CompProfile[]): CompProfile {
  return {
    apShare: mean(profiles.map((p) => p.apShare)),
    adShare: mean(profiles.map((p) => p.adShare)),
    tankiness: mean(profiles.map((p) => p.tankiness)),
    healing: mean(profiles.map((p) => p.healing)),
    cc: mean(profiles.map((p) => p.cc)),
  };
}

function finalizeProfile(p: CompProfile): CompProfile {
  const ap = clamp01(p.apShare);
  const ad = clamp01(p.adShare);
  const denom = Math.max(1, ap + ad);
  return {
    apShare: ap / denom,
    adShare: ad / denom,
    tankiness: clamp01(p.tankiness),
    healing: clamp01(p.healing),
    cc: clamp01(p.cc),
  };
}

export function computeEnemyIntel(
  gs: GameState,
  catalogs: Catalogs,
  duoChampionId?: number,
): EnemyIntel {
  /*
   * Partition via deriveRoster so intel and identity rules can never disagree.
   * With the duo known (LCU champ select), the partner is excluded from the
   * enemy pool — previously their AP/AD/heal profile polluted the threat mix
   * in every one-team-string lobby (which real CHERRY games always are).
   */
  const roster = deriveRoster(gs, duoChampionId);
  const enemies = roster.enemies;

  const groups = new Map<string, PlayerState[]>();
  for (const enemy of enemies) {
    const key = roster.groupingKnown ? enemy.team : 'unknown';
    const existing = groups.get(key);
    if (existing) existing.push(enemy);
    else groups.set(key, [enemy]);
  }

  const profileByEnemy = new Map<PlayerState, CompProfile>();
  for (const enemy of enemies) profileByEnemy.set(enemy, enemyProfile(enemy, catalogs));

  const teams: TeamThreat[] = [...groups.entries()].map(([teamKey, members]) => ({
    teamKey,
    champions: members.map((m) => m.championName),
    kills: members.reduce((sum, m) => sum + m.scores.kills, 0),
    profile: finalizeProfile(averageProfiles(members.map((m) => profileByEnemy.get(m)!))),
  }));

  const overall = enemies.length > 0
    ? finalizeProfile(averageProfiles(enemies.map((e) => profileByEnemy.get(e)!)))
    : { apShare: 0, adShare: 0, tankiness: 0, healing: 0, cc: 0 };

  return { overall, teams };
}
