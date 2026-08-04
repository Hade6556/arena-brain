import { describe, expect, it } from 'vitest';
import { extractChampSelectPicks } from '../../src/clients/champSelect.js';

/** Shaped like the public LCU /lol-champ-select/v1/session schema. */
function session(myTeam: unknown[], localPlayerCellId = 0): unknown {
  return { localPlayerCellId, myTeam, actions: [], timer: {} };
}

describe('extractChampSelectPicks', () => {
  it('extracts self and duo from a locked Arena team', () => {
    const picks = extractChampSelectPicks(
      session([
        { cellId: 0, championId: 103, summonerId: 1 },
        { cellId: 1, championId: 16, summonerId: 2 },
      ]),
    );
    expect(picks).toEqual({ selfChampionId: 103, teammateChampionId: 16, isArenaShaped: true });
  });

  it('championId 0 means unpicked; falls back to pick intent', () => {
    const picks = extractChampSelectPicks(
      session([
        { cellId: 0, championId: 0, championPickIntent: 42 },
        { cellId: 1, championId: 0, championPickIntent: 0 },
      ]),
    );
    expect(picks).toEqual({ selfChampionId: 42, teammateChampionId: null, isArenaShaped: true });
  });

  it('localPlayerCellId selects self regardless of array order', () => {
    const picks = extractChampSelectPicks(
      session(
        [
          { cellId: 3, championId: 86 },
          { cellId: 7, championId: 122 },
        ],
        7,
      ),
    );
    expect(picks).toEqual({ selfChampionId: 122, teammateChampionId: 86, isArenaShaped: true });
  });

  it('garbage in, nulls out', () => {
    expect(extractChampSelectPicks(null)).toEqual({ selfChampionId: null, teammateChampionId: null, isArenaShaped: false });
    expect(extractChampSelectPicks('nope')).toEqual({ selfChampionId: null, teammateChampionId: null, isArenaShaped: false });
    expect(extractChampSelectPicks({})).toEqual({ selfChampionId: null, teammateChampionId: null, isArenaShaped: false });
    expect(extractChampSelectPicks(session([{ bogus: true }]))).toEqual({
      selfChampionId: null,
      teammateChampionId: null,
      isArenaShaped: false,
    });
  });

  it('a 5-player draft lobby is NOT Arena-shaped and yields no duo', () => {
    const picks = extractChampSelectPicks(
      session([
        { cellId: 0, championId: 103 },
        { cellId: 1, championId: 16 },
        { cellId: 2, championId: 86 },
        { cellId: 3, championId: 122 },
        { cellId: 4, championId: 254 },
      ]),
    );
    expect(picks).toEqual({ selfChampionId: null, teammateChampionId: null, isArenaShaped: false });
  });
});
