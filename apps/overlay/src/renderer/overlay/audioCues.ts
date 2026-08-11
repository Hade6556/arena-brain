import type { AudioCueKind } from '@arena-brain/shared';

/**
 * Tiny WebAudio tones for the opt-in audio cues — no assets to package, no
 * HTMLAudioElement lifecycle. The context is created lazily on the first cue
 * (Electron grants autoplay to the overlay window; a suspended context is
 * resumed defensively anyway).
 */
let ctx: AudioContext | null = null;

function beep(at: number, freqHz: number, durationMs: number, gain: number): void {
  if (ctx === null) return;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freqHz;
  // short attack/release ramps so the tone never clicks
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(gain, at + 0.01);
  amp.gain.setValueAtTime(gain, at + durationMs / 1000 - 0.02);
  amp.gain.linearRampToValueAtTime(0, at + durationMs / 1000);
  osc.connect(amp).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + durationMs / 1000);
}

export function playAudioCue(kind: AudioCueKind): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime;
    if (kind === 'offer-ready') {
      // two quick rising notes: "the recommendation is up"
      beep(now, 740, 90, 0.12);
      beep(now + 0.11, 988, 110, 0.12);
    } else {
      // single low note: "scanned, but a card needs your own eyes"
      beep(now, 330, 140, 0.1);
    }
  } catch {
    // audio is a convenience — never let it take the overlay down
  }
}
