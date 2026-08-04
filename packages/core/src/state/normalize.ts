import { normalizeSearchName } from '@arena-brain/shared';
import type {
  ActivePlayerState,
  Catalogs,
  GameState,
  PlayerState,
  RawAllGameData,
} from '@arena-brain/shared';

interface RiotIdSource {
  riotId?: string;
  riotIdGameName?: string;
  riotIdTagLine?: string;
  summonerName?: string;
}

function resolveRiotId(src: RiotIdSource): string | undefined {
  return (
    src.riotId ??
    (src.riotIdGameName && src.riotIdTagLine
      ? `${src.riotIdGameName}#${src.riotIdTagLine}`
      : undefined) ??
    src.summonerName
  );
}

function finiteStats(raw: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

export function normalizeAllGameData(
  raw: RawAllGameData,
  catalogs: Catalogs | null,
  now: number,
): GameState {
  const championIdBySearchName = catalogs
    ? new Map(catalogs.champions.map((c) => [c.searchName, c.championId]))
    : null;

  const selfId = raw.activePlayer ? resolveRiotId(raw.activePlayer) : undefined;

  const players: PlayerState[] = raw.allPlayers.map((p) => ({
    riotId: resolveRiotId(p) ?? 'unknown',
    championName: p.championName,
    championId: championIdBySearchName?.get(normalizeSearchName(p.championName)),
    team: p.team ?? '',
    level: p.level,
    isBot: p.isBot,
    isDead: p.isDead,
    respawnTimer: p.respawnTimer,
    items: p.items.map((it) => ({
      itemId: it.itemID,
      slot: it.slot,
      count: it.count,
      price: it.price,
    })),
    scores: {
      kills: p.scores.kills,
      deaths: p.scores.deaths,
      assists: p.scores.assists,
      creepScore: p.scores.creepScore,
      wardScore: p.scores.wardScore,
    },
    isSelf: selfId !== undefined && resolveRiotId(p) === selfId,
  }));

  const activePlayer: ActivePlayerState | undefined = raw.activePlayer
    ? {
        riotId: selfId ?? 'unknown',
        level: raw.activePlayer.level,
        currentGold: raw.activePlayer.currentGold,
        championStats: finiteStats(raw.activePlayer.championStats),
      }
    : undefined;

  return {
    gameMode: raw.gameData.gameMode,
    gameTime: raw.gameData.gameTime,
    mapNumber: raw.gameData.mapNumber,
    players,
    me: players.find((p) => p.isSelf),
    activePlayer,
    events: raw.events.Events.map((e) => ({ id: e.EventID, name: e.EventName, time: e.EventTime })),
    receivedAt: now,
  };
}
