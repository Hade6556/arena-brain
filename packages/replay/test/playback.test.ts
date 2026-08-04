import { describe, expect, it } from 'vitest';
import type { ReplayRecord } from '@arena-brain/shared';
import { PlaybackClock, ReplayPlayer } from '../src/playback.js';

function fakeClock(): { clock: { now(): number }; advance(ms: number): void } {
  let now = 0;
  return {
    clock: { now: () => now },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('PlaybackClock', () => {
  it('starts paused at t=0', () => {
    const { clock, advance } = fakeClock();
    const pb = new PlaybackClock(clock);
    expect(pb.state).toEqual({ playing: false, speed: 1, t: 0 });
    advance(5000);
    expect(pb.t).toBe(0);
  });

  it('advances 4x at speed 4 while playing', () => {
    const { clock, advance } = fakeClock();
    const pb = new PlaybackClock(clock);
    pb.setSpeed(4);
    pb.play();
    advance(1000);
    expect(pb.t).toBe(4000);
    advance(500);
    expect(pb.t).toBe(6000);
  });

  it('pause freezes t and play resumes from there', () => {
    const { clock, advance } = fakeClock();
    const pb = new PlaybackClock(clock);
    pb.play();
    advance(3000);
    pb.pause();
    advance(10000);
    expect(pb.t).toBe(3000);
    expect(pb.state.playing).toBe(false);
    pb.play();
    advance(2000);
    expect(pb.t).toBe(5000);
  });

  it('seek jumps while paused and while playing', () => {
    const { clock, advance } = fakeClock();
    const pb = new PlaybackClock(clock);
    pb.seek(60000);
    expect(pb.t).toBe(60000);
    pb.play();
    advance(1000);
    expect(pb.t).toBe(61000);
    pb.seek(10000);
    expect(pb.t).toBe(10000);
    advance(1000);
    expect(pb.t).toBe(11000);
  });

  it('clamps seek below zero to zero', () => {
    const { clock } = fakeClock();
    const pb = new PlaybackClock(clock);
    pb.seek(-500);
    expect(pb.t).toBe(0);
  });

  it('speed change mid-play keeps elapsed replay time continuous', () => {
    const { clock, advance } = fakeClock();
    const pb = new PlaybackClock(clock);
    pb.play();
    advance(2000);
    pb.setSpeed(3);
    expect(pb.t).toBe(2000);
    advance(1000);
    expect(pb.t).toBe(5000);
    expect(pb.state.speed).toBe(3);
  });
});

describe('ReplayPlayer.bodyAt', () => {
  const records: ReplayRecord[] = [
    { t: 1000, endpoint: '/a', body: 'a-1000' },
    { t: 3000, endpoint: '/a', body: 'a-3000' },
    { t: 5000, endpoint: '/a', body: 'a-5000' },
    { t: 2000, endpoint: '/b', body: 'b-2000' },
  ];
  const player = new ReplayPlayer(records);

  it('returns null before the first record', () => {
    expect(player.bodyAt('/a', 0)).toBeNull();
    expect(player.bodyAt('/a', 999)).toBeNull();
  });

  it('returns the record at an exact timestamp', () => {
    expect(player.bodyAt('/a', 1000)).toBe('a-1000');
    expect(player.bodyAt('/a', 3000)).toBe('a-3000');
  });

  it('returns the latest record at or before t', () => {
    expect(player.bodyAt('/a', 2999)).toBe('a-1000');
    expect(player.bodyAt('/a', 4999)).toBe('a-3000');
    expect(player.bodyAt('/a', 1_000_000)).toBe('a-5000');
  });

  it('separates endpoints and handles unknown endpoints', () => {
    expect(player.bodyAt('/b', 5000)).toBe('b-2000');
    expect(player.bodyAt('/nope', 5000)).toBeNull();
  });

  it('prefers the later record on duplicate timestamps', () => {
    const dup = new ReplayPlayer([
      { t: 100, endpoint: '/a', body: 'first' },
      { t: 100, endpoint: '/a', body: 'second' },
    ]);
    expect(dup.bodyAt('/a', 100)).toBe('second');
  });

  it('sorts records provided out of order', () => {
    const shuffled = new ReplayPlayer([
      { t: 5000, endpoint: '/a', body: 5 },
      { t: 1000, endpoint: '/a', body: 1 },
      { t: 3000, endpoint: '/a', body: 3 },
    ]);
    expect(shuffled.bodyAt('/a', 3500)).toBe(3);
  });

  it('reports endpoints and duration', () => {
    expect(player.endpoints().sort()).toEqual(['/a', '/b']);
    expect(player.duration()).toBe(5000);
    expect(new ReplayPlayer([]).duration()).toBe(0);
    expect(new ReplayPlayer([]).bodyAt('/a', 0)).toBeNull();
  });
});
