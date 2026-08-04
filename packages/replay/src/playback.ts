import type { Clock, ReplayRecord } from '@arena-brain/shared';

export interface PlaybackState {
  playing: boolean;
  speed: number;
  t: number;
}

/** Replay-time clock driven by an injected real clock; t advances at `speed` while playing. */
export class PlaybackClock {
  private readonly realClock: Clock;
  private playing = false;
  private speed = 1;
  /** replay-time at the last anchor point */
  private baseT = 0;
  /** realClock.now() at the last anchor point */
  private anchorReal: number;

  constructor(realClock: Clock) {
    this.realClock = realClock;
    this.anchorReal = realClock.now();
  }

  get t(): number {
    if (!this.playing) return this.baseT;
    return this.baseT + (this.realClock.now() - this.anchorReal) * this.speed;
  }

  get state(): PlaybackState {
    return { playing: this.playing, speed: this.speed, t: this.t };
  }

  play(): void {
    if (this.playing) return;
    this.anchorReal = this.realClock.now();
    this.playing = true;
  }

  pause(): void {
    if (!this.playing) return;
    this.baseT = this.t;
    this.anchorReal = this.realClock.now();
    this.playing = false;
  }

  seek(tMs: number): void {
    this.baseT = Math.max(0, tMs);
    this.anchorReal = this.realClock.now();
  }

  setSpeed(x: number): void {
    // Re-anchor so already-elapsed replay time is unaffected by the new speed.
    this.baseT = this.t;
    this.anchorReal = this.realClock.now();
    this.speed = x;
  }
}

/** Indexed lookup over replay records: latest body at or before a replay time, per endpoint. */
export class ReplayPlayer {
  private readonly byEndpoint = new Map<string, ReplayRecord[]>();
  private readonly maxT: number;

  constructor(records: ReplayRecord[]) {
    let maxT = 0;
    for (const record of records) {
      let bucket = this.byEndpoint.get(record.endpoint);
      if (bucket === undefined) {
        bucket = [];
        this.byEndpoint.set(record.endpoint, bucket);
      }
      bucket.push(record);
      if (record.t > maxT) maxT = record.t;
    }
    // Stable sort: on equal t the later-recorded body wins the "latest <= tMs" search.
    for (const bucket of this.byEndpoint.values()) bucket.sort((a, b) => a.t - b.t);
    this.maxT = maxT;
  }

  bodyAt(endpoint: string, tMs: number): unknown | null {
    const bucket = this.byEndpoint.get(endpoint);
    if (bucket === undefined || bucket.length === 0) return null;
    let lo = 0;
    let hi = bucket.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((bucket[mid] as ReplayRecord).t <= tMs) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found === -1 ? null : (bucket[found] as ReplayRecord).body;
  }

  endpoints(): string[] {
    return [...this.byEndpoint.keys()];
  }

  duration(): number {
    return this.maxT;
  }
}
