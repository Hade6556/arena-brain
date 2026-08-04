import { z } from 'zod';

/**
 * Permissive zod schemas for Riot's Live Client Data API (/liveclientdata/allgamedata).
 * Everything optional-ish and passthrough: a malformed/renamed field must degrade,
 * never crash a poll tick. Normalization to GameState happens in core/state/normalize.
 */

export const RawScoresSchema = z
  .object({
    kills: z.number().default(0),
    deaths: z.number().default(0),
    assists: z.number().default(0),
    creepScore: z.number().default(0),
    wardScore: z.number().default(0),
  })
  .passthrough();

export const RawItemSchema = z
  .object({
    itemID: z.number(),
    slot: z.number().default(0),
    count: z.number().default(1),
    price: z.number().default(0),
    displayName: z.string().optional(),
    canUse: z.boolean().optional(),
    consumable: z.boolean().optional(),
  })
  .passthrough();

export const RawPlayerSchema = z
  .object({
    championName: z.string().default(''),
    rawChampionName: z.string().optional(),
    riotId: z.string().optional(),
    riotIdGameName: z.string().optional(),
    riotIdTagLine: z.string().optional(),
    summonerName: z.string().optional(),
    team: z.string().optional(),
    level: z.number().default(1),
    isBot: z.boolean().default(false),
    isDead: z.boolean().default(false),
    respawnTimer: z.number().default(0),
    items: z.array(RawItemSchema).default([]),
    scores: RawScoresSchema.default({}),
    position: z.string().optional(),
    skinID: z.number().optional(),
  })
  .passthrough();

export const RawActivePlayerSchema = z
  .object({
    riotId: z.string().optional(),
    summonerName: z.string().optional(),
    level: z.number().default(1),
    currentGold: z.number().default(0),
    championStats: z.record(z.unknown()).default({}),
  })
  .passthrough();

export const RawEventSchema = z
  .object({
    EventID: z.number(),
    EventName: z.string(),
    EventTime: z.number(),
  })
  .passthrough();

export const RawGameDataSchema = z
  .object({
    gameMode: z.string().default(''),
    gameTime: z.number().default(0),
    mapName: z.string().optional(),
    mapNumber: z.number().optional(),
    mapTerrain: z.string().optional(),
  })
  .passthrough();

export const AllGameDataSchema = z
  .object({
    activePlayer: RawActivePlayerSchema.optional(),
    allPlayers: z.array(RawPlayerSchema).default([]),
    events: z.object({ Events: z.array(RawEventSchema).default([]) }).passthrough().default({ Events: [] }),
    gameData: RawGameDataSchema.default({}),
  })
  .passthrough();

export type RawAllGameData = z.infer<typeof AllGameDataSchema>;
export type RawPlayer = z.infer<typeof RawPlayerSchema>;
export type RawActivePlayer = z.infer<typeof RawActivePlayerSchema>;

/** Arena's internal game mode name as reported by /liveclientdata/gamestats. */
export const ARENA_GAME_MODE = 'CHERRY';
export const LIVE_CLIENT_BASE_URL = 'https://127.0.0.1:2999';
export const ALL_GAME_DATA_PATH = '/liveclientdata/allgamedata';
