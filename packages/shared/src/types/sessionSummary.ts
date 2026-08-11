import { z } from 'zod';

/*
 * Per-session sidecar (summary.json) written next to game.jsonl when a
 * recording ends. This is the History tab's source of truth: the recorder is
 * already CLOSED by the time the 20s game-over timer fires, so post-game data
 * must live in a sidecar, never as late JSONL appends. The indexer derives an
 * equivalent summary from game.jsonl for legacy sessions that predate it.
 *
 * Policy note: strictly the user's OWN match data (ids, names, rounds,
 * placement) — nothing aggregate, nothing win-rate-shaped.
 */

export const SESSION_SUMMARY_FILE = 'summary.json';

export const SummaryPickSchema = z.object({
  seq: z.number(),
  kind: z.string(),
  round: z.number().nullable(),
  resolvedName: z.string().nullable(),
  resolvedVia: z.string(),
  certainty: z.number(),
  engineTopName: z.string().nullable(),
  /** null = no engine recommendation or pick unresolved — cannot be judged */
  tookEngineTop: z.boolean().nullable(),
  /** raw OCR slot texts, kept for unresolved picks so they can be reviewed */
  rawTexts: z.array(z.string()).optional(),
});

export const SessionSummarySchema = z.object({
  version: z.literal(1),
  startedAt: z.string().nullable(),
  endedAt: z.string(),
  championName: z.string().nullable(),
  duoChampionName: z.string().nullable(),
  finalRound: z.number().nullable(),
  kda: z.string().nullable(),
  picks: z.array(SummaryPickSchema),
  /** took = picks matching the engine's #1; decided = picks where both sides are known */
  engineAgreement: z.object({ took: z.number(), decided: z.number() }),
  /** 1..8, set after the game (end-screen OCR or the History tab's picker) */
  placement: z.number().nullable(),
  /**
   * False when a probe-corroborated offer was still open at recording end —
   * the final-round pick resolves later and is log-only, so the pick list
   * undercounts by one.
   */
  finalPickRecovered: z.boolean(),
});

export type SummaryPick = z.infer<typeof SummaryPickSchema>;
export type SessionSummary = z.infer<typeof SessionSummarySchema>;
