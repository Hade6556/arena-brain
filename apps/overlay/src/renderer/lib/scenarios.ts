import type { OverlayViewModel } from '@arena-brain/shared';

/** Canned view-models for control-window UI development. Each must satisfy OverlayViewModelSchema. */

const augmentOfferR5: OverlayViewModel = {
  status: { liveClient: 'live', statsSource: 'opgg', ocr: 'ok', patch: '26.9' },
  phase: 'SHOP',
  round: { estimate: 5, confidence: 'high' },
  me: { championName: 'Miss Fortune', gold: 1250, level: 9, kda: '4/2/6' },
  enemyIntel: {
    summary: 'Heavy AD threat, sustained healing on Team 4',
    apSharePct: 32,
    adSharePct: 68,
    tankiness01: 0.45,
    healing01: 0.6,
    cc01: 0.3,
    liveTeams: 2,
    grouping: 'all',
    topThreats: [
      { teamLabel: 'Team 2', champions: ['Draven', 'Soraka'], kills: 9, eliminated: false },
      { teamLabel: 'Team 4', champions: ['Aatrox', 'Yuumi'], kills: 6, eliminated: false },
    ],
  },
  offerPanel: {
    kind: 'augment',
    rarity: 'gold',
    detectedAgo: 1400,
    options: [
      {
        slot: 0,
        name: 'Spirit Link',
        tier: 'S',
        score: 91,
        avgPlacement: 2.3,
        pickRatePct: 18.4,
        reasons: ['Top pick on Miss Fortune this patch', 'Counters enemy healing stack'],
        badges: ['Anti-heal', 'Meta'],
      },
      {
        slot: 1,
        name: 'Feel the Burn',
        tier: 'A',
        score: 74,
        avgPlacement: 3.1,
        pickRatePct: 12.2,
        reasons: ['Solid with your crit build'],
        badges: ['Damage'],
      },
      {
        slot: 2,
        name: 'Cannonball',
        tier: 'B',
        score: 55,
        avgPlacement: 3.8,
        pickRatePct: 6.5,
        reasons: ['Low synergy with ranged carry'],
        badges: [],
      },
    ],
  },
  goldPlan: {
    primary: {
      title: 'Pick Spirit Link, then bank to 2250g',
      detail: 'Legendary anvil next shop beats a stat anvil now.',
      reasons: ['R6 income +2500g is one round away', 'Enemy healing makes anti-heal priority'],
    },
    alternatives: [
      {
        title: 'Stat anvil now (750g)',
        detail: 'Only if you feel a power dip this round.',
        reasons: ['Keeps 500g buffer'],
      },
    ],
    projection: ['R6: +2500g income → 3750g', 'R7 shop: legendary anvil in reach'],
  },
  toasts: [],
};

const shop3200g: OverlayViewModel = {
  status: { liveClient: 'live', statsSource: 'snapshot', ocr: 'idle', patch: '26.9' },
  phase: 'SHOP',
  round: { estimate: 6, confidence: 'medium' },
  me: { championName: 'Braum', gold: 3200, level: 11, kda: '2/3/14' },
  enemyIntel: {
    summary: 'Mixed damage, high CC across lobby',
    apSharePct: 51,
    adSharePct: 49,
    tankiness01: 0.55,
    healing01: 0.25,
    cc01: 0.8,
    liveTeams: 2,
    grouping: 'all',
    topThreats: [{ teamLabel: 'Team 1', champions: ['Malphite', 'Ahri'], kills: 11, eliminated: false }],
  },
  offerPanel: null,
  goldPlan: {
    primary: {
      title: 'Buy legendary anvil (2250g)',
      detail: 'You keep a 950g buffer after the roll.',
      reasons: ['Two-item power spike available now', 'Prismatic anvil is out of reach until R9'],
    },
    alternatives: [
      {
        title: 'Save for direct legendary (2500g)',
        detail: 'Guaranteed pick instead of a roll.',
        reasons: ['Deterministic but slower'],
      },
      {
        title: 'Double stat anvil (1500g)',
        detail: 'Immediate stats if this round is elimination risk.',
        reasons: ['Weakest long-term value'],
      },
    ],
    projection: ['After anvil: 950g', 'R9: +2500g income → 3450g', 'R9 shop: prismatic range'],
  },
  toasts: [],
};

const combat: OverlayViewModel = {
  status: { liveClient: 'live', statsSource: 'opgg', ocr: 'idle', patch: '26.9' },
  phase: 'COMBAT',
  round: { estimate: 6, confidence: 'high' },
  me: { championName: 'Braum', gold: 950, level: 11, kda: '2/3/15' },
  enemyIntel: {
    summary: 'Mixed damage, high CC across lobby',
    apSharePct: 51,
    adSharePct: 49,
    tankiness01: 0.55,
    healing01: 0.25,
    cc01: 0.8,
    liveTeams: 2,
    grouping: 'all',
    topThreats: [{ teamLabel: 'Team 1', champions: ['Malphite', 'Ahri'], kills: 11, eliminated: false }],
  },
  offerPanel: null,
  goldPlan: null,
  toasts: [],
};

const waitingForGame: OverlayViewModel = {
  status: { liveClient: 'waiting', statsSource: 'none', ocr: 'off' },
  phase: 'UNKNOWN',
  round: { estimate: null, confidence: 'low' },
  me: null,
  enemyIntel: null,
  offerPanel: null,
  goldPlan: null,
  toasts: ['Waiting for League client…'],
};

export interface Scenario {
  label: string;
  vm: OverlayViewModel;
}

export const SCENARIOS: Scenario[] = [
  { label: 'Augment offer R5', vm: augmentOfferR5 },
  { label: 'Shop 3200g', vm: shop3200g },
  { label: 'Combat', vm: combat },
  { label: 'Waiting for game', vm: waitingForGame },
];
