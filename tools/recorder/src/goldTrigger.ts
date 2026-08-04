/** Pure screenshot-trigger logic for the recorder. */

export type ShotsMode = 'auto' | 'always' | 'off';

/**
 * auto: shoot only while gold is moving (shop activity / round income);
 * two successful polls are required before the first shot can fire.
 */
export function shouldShoot(
  prevGold: number | undefined,
  curGold: number | undefined,
  mode: ShotsMode,
): boolean {
  if (mode === 'off') return false;
  if (mode === 'always') return true;
  if (prevGold === undefined || curGold === undefined) return false;
  return prevGold !== curGold;
}

/** activePlayer.currentGold from a raw allgamedata body; undefined when absent. */
export function extractGold(body: unknown): number | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const active = (body as { activePlayer?: unknown }).activePlayer;
  if (typeof active !== 'object' || active === null) return undefined;
  const gold = (active as { currentGold?: unknown }).currentGold;
  return typeof gold === 'number' && Number.isFinite(gold) ? gold : undefined;
}
