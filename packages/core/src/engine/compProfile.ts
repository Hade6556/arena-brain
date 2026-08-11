import {
  NEUTRAL_COUNTER_AXES,
  type Catalogs,
  type CompProfile,
  type CounterAxes,
  type EnemyIntel,
  type GameState,
  type PlayerState,
  type TeamThreat,
} from '@arena-brain/shared';
import { findChampion, findItem } from './catalogIndex.js';
import { deriveRoster, type RosterOptions } from './roster.js';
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

/** Item tags that read as crowd control. DDragon 'Slow' plus the curated tag. */
const CC_ITEM_TAGS = new Set(['slow', 'cc']);
/** Items never overturn kit CC in Arena — they nudge it. */
const CC_ITEM_MAX_WEIGHT = 0.4;

const PEN_TAGS = new Set(['armorpenetration', 'magicpenetration', 'armorpen', 'magicpen']);
const SHIELD_TAGS = new Set(['shield', 'heal', 'allysupport']);
const SUSTAINED_TAGS = new Set(['onhit', 'attackspeed', 'dot', 'burn']);

function isHealTag(tag: string): boolean {
  return tag === 'lifesteal' || tag === 'spellvamp' || tag.includes('heal') || tag.includes('vamp');
}

function baselineFor(p: PlayerState, catalogs: Catalogs): BaselineAxes {
  const found = findChampion(catalogs, p.championId, p.championName);
  if (!found) return NEUTRAL_BASELINE;
  return { ap: found.ap, ad: found.ad, tank: found.tank, heal: found.heal, cc: found.cc };
}

function enemyProfile(p: PlayerState, catalogs: Catalogs): CompProfile {
  const base = baselineFor(p, catalogs);
  let n = 0;
  const hits = { ap: 0, ad: 0, tank: 0, heal: 0 };
  for (const item of p.items) {
    const info = findItem(catalogs, item.itemId);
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
  /*
   * CC used to pass the champion baseline through untouched, which is why the
   * lobby cc axis sat frozen at exactly one value for an entire 20-minute game
   * and the heavy-cc rule could never fire or clear. Items move it now — but
   * at a lower ceiling than the damage axes: in Arena a champion's kit CC
   * genuinely dominates whatever a Randuin's adds, so items adjust rather
   * than overwrite.
   */
  let ccItems = 0;
  for (const item of p.items) {
    const info = findItem(catalogs, item.itemId);
    if (info === undefined) continue;
    const tags = info.tags.map((t) => t.toLowerCase());
    if (tags.some((t) => CC_ITEM_TAGS.has(t))) ccItems += 1;
    else if (info.capabilities?.provides.includes('cc-source') === true) ccItems += 1;
  }
  const ccWeight = Math.min(CC_ITEM_MAX_WEIGHT, ccItems * 0.2);
  const observedCc = ccItems > 0 ? Math.min(1, ccItems / 2) : 0;

  return {
    apShare: base.ap * (1 - w) + observed.ap * w,
    adShare: base.ad * (1 - w) + observed.ad * w,
    tankiness: base.tank * (1 - w) + observed.tank * w,
    healing: base.heal * (1 - w) + observed.heal * w,
    cc: base.cc * (1 - ccWeight) + observedCc * ccWeight,
  };
}

/**
 * Per-player counter axes — see CounterAxes for what each one means to the
 * player. Derived from the curated capability graph plus tag fallbacks, so an
 * item that predates the capability curation still contributes.
 */
function counterAxesFor(p: PlayerState, catalogs: Catalogs): CounterAxes {
  const base = findChampion(catalogs, p.championId, p.championName);
  let antiheal = 0;
  let pen = 0;
  let shield = 0;
  let burst = 0;
  let sustained = 0;

  for (const item of p.items) {
    const info = findItem(catalogs, item.itemId);
    if (info === undefined) continue;
    const tags = info.tags.map((t) => t.toLowerCase());
    const provides = info.capabilities?.provides ?? [];

    if (tags.includes('antiheal')) antiheal += 1;
    if (
      tags.some((t) => PEN_TAGS.has(t)) ||
      provides.includes('pen-source') ||
      provides.includes('resist-shred')
    ) {
      pen += 1;
    }
    if (
      tags.some((t) => SHIELD_TAGS.has(t)) ||
      provides.includes('heal-shield-source') ||
      provides.includes('heal-amp')
    ) {
      shield += 1;
    }
    if (provides.includes('ability-damage') || provides.includes('dmg-amp')) burst += 1;
    if (
      tags.some((t) => SUSTAINED_TAGS.has(t)) ||
      provides.includes('onhit-effect') ||
      provides.includes('attack-frequency') ||
      provides.includes('attack-damage-proc') ||
      provides.includes('dot-source')
    ) {
      sustained += 1;
    }
  }

  // Kit shape is the tiebreak when the build is still thin (early rounds).
  if (base?.engage === 'assassin' || base?.engage === 'diver' || base?.engage === 'artillery') {
    burst += 1;
  }
  if (base?.engage === 'skirmisher' || base?.engage === 'poke') sustained += 1;
  if (base?.hasTrueDamage === true) pen += 0.5;
  if (base?.hasShield === true || base?.hasHeal === true) shield += 0.5;

  const burstiness = clamp01((clamp01(burst / 3) + 1 - clamp01(sustained / 3)) / 2);
  return {
    // One anti-heal item is decisive, so it does not need a denominator.
    antiheal: clamp01(antiheal),
    penetration: clamp01(pen / 2),
    shielding: clamp01(shield / 2),
    burstiness,
  };
}

function averageAxes(list: CounterAxes[]): CounterAxes {
  if (list.length === 0) return NEUTRAL_COUNTER_AXES;
  return {
    antiheal: mean(list.map((a) => a.antiheal)),
    penetration: mean(list.map((a) => a.penetration)),
    shielding: mean(list.map((a) => a.shielding)),
    burstiness: mean(list.map((a) => a.burstiness)),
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

/**
 * How much the kill leader outweighs a team with zero kills. 1.5 means a
 * dominant trio counts 2.5x a winless one — enough to carry the mix off the
 * mean, not enough to erase the rest of the lobby.
 */
const KILL_WEIGHT = 1.5;

function weightedMean(values: number[], weights: number[]): number {
  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return mean(values);
  return values.reduce((s, v, i) => s + v * (weights[i] ?? 0), 0) / total;
}

function weightedProfiles(profiles: CompProfile[], weights: number[]): CompProfile {
  return {
    apShare: weightedMean(profiles.map((p) => p.apShare), weights),
    adShare: weightedMean(profiles.map((p) => p.adShare), weights),
    tankiness: weightedMean(profiles.map((p) => p.tankiness), weights),
    healing: weightedMean(profiles.map((p) => p.healing), weights),
    cc: weightedMean(profiles.map((p) => p.cc), weights),
  };
}

function weightedAxes(list: CounterAxes[], weights: number[]): CounterAxes {
  return {
    antiheal: weightedMean(list.map((a) => a.antiheal), weights),
    penetration: weightedMean(list.map((a) => a.penetration), weights),
    shielding: weightedMean(list.map((a) => a.shielding), weights),
    burstiness: weightedMean(list.map((a) => a.burstiness), weights),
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
  opts: RosterOptions = {},
): EnemyIntel {
  /*
   * Partition via deriveRoster so intel and identity rules can never disagree.
   * With the duo known (LCU champ select) or the subteams recovered, partners
   * are excluded from the enemy pool — previously their AP/AD/heal profile
   * polluted the threat mix in every lobby.
   */
  const roster = deriveRoster(gs, opts);
  /*
   * Eliminated teams are dropped. Keeping them diluted the mix toward the
   * lobby's opening average for the whole back half of a game: by round 10
   * half the pool is out, and averaging their frozen builds into the live
   * threat is exactly backwards — the teams still standing are the ones you
   * have left to fight. Falls back to the full pool if EVERY enemy reads
   * eliminated (mid-transition or a corrupt tick), so intel never blanks out.
   */
  const enemies = roster.liveEnemies.length > 0 ? roster.liveEnemies : roster.enemies;

  const groups = new Map<string, PlayerState[]>();
  if (roster.groupingKnown) {
    for (const team of roster.enemyTeams) {
      if (team.eliminated) continue;
      groups.set(team.teamKey, team.members);
    }
  }
  if (groups.size === 0) groups.set('unknown', enemies);

  // Profiled over the FULL enemy list, not just the live pool: a team that is
  // live but has an individually-dead member must still profile that member.
  const profileByEnemy = new Map<PlayerState, CompProfile>();
  const axesByEnemy = new Map<PlayerState, CounterAxes>();
  for (const enemy of roster.enemies) {
    profileByEnemy.set(enemy, enemyProfile(enemy, catalogs));
    axesByEnemy.set(enemy, counterAxesFor(enemy, catalogs));
  }

  const eliminatedSet = new Set(roster.eliminated);
  const teams: TeamThreat[] = [...groups.entries()].map(([teamKey, members]) => ({
    teamKey,
    champions: members.map((m) => m.championName),
    kills: members.reduce((sum, m) => sum + m.scores.kills, 0),
    profile: finalizeProfile(averageProfiles(members.map((m) => profileByEnemy.get(m)!))),
    axes: averageAxes(members.map((m) => axesByEnemy.get(m)!)),
    eliminated: members.every((m) => eliminatedSet.has(m)),
    aliveCount: members.filter((m) => !m.isDead).length,
  }));

  /*
   * Layer 1: the lobby-wide mix, KILL-WEIGHTED over live teams rather than a
   * flat mean over players.
   *
   * A flat mean over 17 enemies is what made this whole system inert: averaging
   * that many champions pulls every axis to the middle, and measured over a
   * real 20-minute game not one aggregate rule crossed its threshold for ~90%
   * of it (adShare hovered at 0.548 against a 0.55 trigger). Weighting by
   * kills lets the team that is actually beating people dominate the mix,
   * which is both the honest signal and the one worth countering. Weighted per
   * TEAM, not per player, so a trio counts once no matter how many of its
   * members are currently corpses.
   */
  const liveTeams = teams.filter((t) => !t.eliminated);
  const weightBase = liveTeams.length > 0 ? liveTeams : teams;
  const maxKills = Math.max(1, ...weightBase.map((t) => t.kills));
  const weights = weightBase.map((t) => 1 + KILL_WEIGHT * (t.kills / maxKills));

  const overall =
    weightBase.length > 0
      ? finalizeProfile(weightedProfiles(weightBase.map((t) => t.profile), weights))
      : { apShare: 0, adShare: 0, tankiness: 0, healing: 0, cc: 0 };
  const overallAxes =
    weightBase.length > 0
      ? weightedAxes(weightBase.map((t) => t.axes), weights)
      : NEUTRAL_COUNTER_AXES;

  return {
    overall,
    overallAxes,
    teams,
    liveTeamCount: roster.groupingKnown ? liveTeams.length : 0,
    grouping: roster.groupingKnown ? 'all' : (opts.subteams?.confidence ?? 'unknown'),
  };
}
