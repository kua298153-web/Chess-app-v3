import { preferencesStore } from '../storage/preferences.ts';

export type SoundEffectKind = 'move' | 'capture' | 'check' | 'castle' | 'gameEnd' | 'illegal' | 'lowTime';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq: number, durationMs: number, type: OscillatorType, gainPeak: number): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0005, now + durationMs / 1000);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationMs / 1000 + 0.01);
}

export function playChessSound(kind: SoundEffectKind): void {
  if (!preferencesStore.get().soundEnabled) return;
  try {
    switch (kind) {
      case 'move':
        playTone(280, 55, 'triangle', 0.12);
        break;
      case 'capture':
        playTone(190, 75, 'sawtooth', 0.13);
        break;
      case 'castle':
        playTone(320, 48, 'triangle', 0.11);
        setTimeout(() => playTone(380, 55, 'triangle', 0.11), 65);
        break;
      case 'check':
        playTone(540, 110, 'sine', 0.14);
        break;
      case 'gameEnd':
        playTone(440, 120, 'sine', 0.12);
        setTimeout(() => playTone(554, 180, 'sine', 0.12), 110);
        break;
      case 'illegal':
        playTone(150, 95, 'square', 0.09);
        break;
      case 'lowTime':
        playTone(720, 40, 'sine', 0.08);
        break;
    }
  } catch {
    // Ignore audio context restriction errors cleanly
  }
}

export function playSoundForSan(san: string): void {
  if (san.includes('#')) {
    playChessSound('gameEnd');
  } else if (san.includes('+')) {
    playChessSound('check');
  } else if (san.startsWith('O-O')) {
    playChessSound('castle');
  } else if (san.includes('x')) {
    playChessSound('capture');
  } else {
    playChessSound('move');
  }
}
