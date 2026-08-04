/**
 * Pure parser for the LCU champ-select session
 * (`GET /lol-champ-select/v1/session`, already fetched raw by lcuClient's
 * `getChampSelectSession` — which returned `unknown` and was consumed by
 * nothing until now).
 *
 * Why this exists: real CHERRY games report ONE team string for all 18
 * players, so the duo partner is NOT derivable in-game. Champ select is the
 * only moment the pairing is visible — `myTeam` contains exactly your
 * 2-player team in Arena.
 */

export interface ChampSelectPicks {
  /** Locked/hovered champion id for the local player, or null. */
  selfChampionId: number | null;
  /** The duo partner's champion id, or null until they pick. */
  teammateChampionId: number | null;
  /**
   * False when the session shape cannot be an Arena lobby (myTeam is always
   * exactly 2 players in CHERRY). A 5-player draft lobby must never plant a
   * "duo" — the same champion could appear as an ENEMY in the next Arena game
   * and be silently excluded from the threat profile.
   */
  isArenaShaped: boolean;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** championId 0 means "not picked yet" in LCU payloads. */
function pickedChampionId(entry: Record<string, unknown>): number | null {
  const id = entry['championId'];
  if (typeof id === 'number' && Number.isInteger(id) && id > 0) return id;
  // Fall back to pick intent (hover) — better than nothing for prefetching.
  const intent = entry['championPickIntent'];
  if (typeof intent === 'number' && Number.isInteger(intent) && intent > 0) return intent;
  return null;
}

export function extractChampSelectPicks(session: unknown): ChampSelectPicks {
  const none: ChampSelectPicks = {
    selfChampionId: null,
    teammateChampionId: null,
    isArenaShaped: false,
  };
  if (!isRecord(session)) return none;
  const localCellId = session['localPlayerCellId'];
  const myTeam = session['myTeam'];
  if (typeof localCellId !== 'number' || !Array.isArray(myTeam)) return none;
  // Arena myTeam is always exactly 2. Anything else is a different queue —
  // report the shape mismatch and extract nothing.
  if (myTeam.length !== 2) return none;

  let selfChampionId: number | null = null;
  let teammateChampionId: number | null = null;
  for (const entry of myTeam) {
    if (!isRecord(entry)) continue;
    const cellId = entry['cellId'];
    if (typeof cellId !== 'number') continue;
    const championId = pickedChampionId(entry);
    if (cellId === localCellId) {
      selfChampionId = championId;
    } else if (teammateChampionId === null) {
      teammateChampionId = championId;
    }
  }
  return { selfChampionId, teammateChampionId, isArenaShaped: true };
}
