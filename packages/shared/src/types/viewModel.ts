import { z } from 'zod';

/**
 * The ONLY data shape the overlay renderer ever receives (IPC channel vm:update).
 *
 * POLICY FIREWALL: every object here is z.strictObject — unknown keys are
 * rejected — and no win-rate-shaped field exists. Displayable stats are
 * limited to derived tier, composite score, average placement, top-1 rate
 * and pick rate (the Arena Assistant precedent for Riot-policy compliance).
 * test/policyFirewall.test.ts enforces this structurally.
 */

export const TierSchema = z.enum(['S', 'A', 'B', 'C']);

export const RankedOptionSchema = z.strictObject({
  slot: z.number(),
  name: z.string(),
  tier: TierSchema,
  /** composite 0..100 from the engine (prior+context+synergy) — NOT a win rate */
  score: z.number(),
  avgPlacement: z.number().optional(),
  pickRatePct: z.number().optional(),
  reasons: z.array(z.string()),
  badges: z.array(z.string()),
  iconUrl: z.string().optional(),
});

export const OfferPanelSchema = z.strictObject({
  kind: z.enum(['augment', 'legendary-anvil', 'prismatic-anvil', 'stat-anvil', 'crafting', 'unknown']),
  rarity: z.enum(['silver', 'gold', 'prismatic', 'event']).optional(),
  options: z.array(RankedOptionSchema),
  detectedAgo: z.number(),
  /** Build-direction label ("Your build: Unkillable — ..."), never a stat. */
  buildHint: z.string().optional(),
});

export const AdviceSchema = z.strictObject({
  title: z.string(),
  detail: z.string(),
  reasons: z.array(z.string()),
});

export const GoldPlanSchema = z.strictObject({
  primary: AdviceSchema,
  alternatives: z.array(AdviceSchema),
  projection: z.array(z.string()),
});

export const EnemyIntelVmSchema = z.strictObject({
  summary: z.string(),
  apSharePct: z.number(),
  adSharePct: z.number(),
  tankiness01: z.number(),
  healing01: z.number(),
  cc01: z.number(),
  /** Enemy subteams still in the game. 0 until grouping resolves. */
  liveTeams: z.number(),
  /** How much of the lobby grouping the subteam tracker has recovered. */
  grouping: z.enum(['unknown', 'mine', 'all']),
  topThreats: z.array(
    z.strictObject({
      teamLabel: z.string(),
      champions: z.array(z.string()),
      kills: z.number(),
      eliminated: z.boolean(),
      /*
       * Human shape line, e.g. "77% AD · sustained". A COMPOSITION percentage,
       * never a win rate — see policyFirewall.test.ts, which now asserts that
       * at the value level and not just on key names.
       */
      shape: z.string().optional(),
    }),
  ),
});

export const StatusVmSchema = z.strictObject({
  liveClient: z.enum(['waiting', 'wrong-mode', 'live']),
  statsSource: z.enum(['opgg', 'snapshot', 'none']),
  /** 'killed' = the panic hotkey — distinct from 'off' so the overlay can say how to resume */
  ocr: z.enum(['off', 'killed', 'idle', 'ok', 'degraded']),
  /** Human line for non-scanning OCR states ("OCR paused — Ctrl+Shift+X to resume"). */
  ocrHint: z.string().optional(),
  patch: z.string().optional(),
});

export const OverlayViewModelSchema = z.strictObject({
  status: StatusVmSchema,
  phase: z.enum(['UNKNOWN', 'SHOP', 'COMBAT']),
  round: z.strictObject({
    estimate: z.number().nullable(),
    confidence: z.enum(['high', 'medium', 'low']),
  }),
  me: z
    .strictObject({
      championName: z.string(),
      gold: z.number(),
      level: z.number(),
      kda: z.string().optional(),
    })
    .nullable(),
  enemyIntel: EnemyIntelVmSchema.nullable(),
  offerPanel: OfferPanelSchema.nullable(),
  goldPlan: GoldPlanSchema.nullable(),
  toasts: z.array(z.string()),
});

export type RankedOption = z.infer<typeof RankedOptionSchema>;
export type OfferPanelVm = z.infer<typeof OfferPanelSchema>;
export type AdviceVm = z.infer<typeof AdviceSchema>;
export type GoldPlanVm = z.infer<typeof GoldPlanSchema>;
export type EnemyIntelVm = z.infer<typeof EnemyIntelVmSchema>;
export type OverlayViewModel = z.infer<typeof OverlayViewModelSchema>;
