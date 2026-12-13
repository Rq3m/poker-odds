/** Table sounds, all made on the spot with Web Audio: a card swish, a chip clack, a flip, a chime, a win, and the tournament cues. */
export interface Sounds {
  deal(): void;
  chip(): void;
  flip(): void;
  turn(): void;
  win(): void;
  /** Run it twice is put to the vote. */
  ask(): void;
  pause(): void;
  /** A chat line or a phrase. */
  blip(): void;
  /** A reaction pops up. */
  pop(): void;
  /** Something thrown leaves the hand, then lands. */
  whoosh(): void;
  splat(item: string): void;
  /** Blinds went up. */
  level(): void;
  /** A player went out. */
  bust(): void;
  /** The tournament has a winner. */
  fanfare(): void;
  /** iOS lets audio start only inside a tap: call on the first one. */
  unlock(): void;
}

export function makeSounds(enabled: () => boolean): Sounds {
  let ctx: AudioContext | null = null;
  let noise: AudioBuffer | null = null;
  let lastChip = 0;

  const ready = (): AudioContext | null => {
    if (!enabled() || !ctx || ctx.state !== 'running') return null;
    return ctx;
  };

  function hiss(at: number, length: number, from: number, to: number, level: number): void {
    const a = ctx!;
    const src = a.createBufferSource();
    src.buffer = noise;
    const band = a.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 1.4;
    band.frequency.setValueAtTime(from, at);
    band.frequency.exponentialRampToValueAtTime(to, at + length);
    const gain = a.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + length * 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(band).connect(gain).connect(a.destination);
    src.start(at, Math.random() * 0.5, length + 0.02);
  }

  function ping(at: number, freq: number, length: number, level: number, type: OscillatorType = 'sine'): void {
    const a = ctx!;
    const osc = a.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    const gain = a.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain).connect(a.destination);
    osc.start(at);
    osc.stop(at + length + 0.02);
  }

  const play = (fn: (now: number) => void) => {
    const a = ready();
    if (!a) return;
    try {
      fn(a.currentTime);
    } catch {}
  };

  return {
    unlock() {
      try {
        if (!ctx) {
          ctx = new AudioContext();
          const len = ctx.sampleRate;
          noise = ctx.createBuffer(1, len, ctx.sampleRate);
          const data = noise.getChannelData(0);
          for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        }
        if (ctx.state === 'suspended') void ctx.resume();
      } catch {}
    },
    deal: () => play((t) => hiss(t, 0.09, 5200, 1800, 0.22)),
    flip: () => play((t) => hiss(t, 0.06, 2600, 6000, 0.18)),
    chip() {
      const now = performance.now();
      if (now - lastChip < 60) return;
      lastChip = now;
      play((t) => {
        ping(t, 3100 + Math.random() * 400, 0.05, 0.09, 'triangle');
        ping(t + 0.028, 2300 + Math.random() * 300, 0.07, 0.07, 'triangle');
      });
    },
    turn: () =>
      play((t) => {
        ping(t, 659.3, 0.35, 0.09);
        ping(t + 0.13, 987.8, 0.5, 0.08);
      }),
    win: () =>
      play((t) => [523.3, 659.3, 784, 1046.5].forEach((f, i) => ping(t + i * 0.085, f, 0.45, 0.07, 'triangle'))),
    ask: () =>
      play((t) => {
        ping(t, 784, 0.3, 0.07);
        ping(t + 0.11, 784, 0.3, 0.06);
        ping(t + 0.22, 1174.7, 0.5, 0.07);
      }),
    pause: () =>
      play((t) => {
        ping(t, 523.3, 0.6, 0.06);
        ping(t + 0.18, 392, 0.9, 0.05);
      }),
    blip: () => play((t) => ping(t, 1318.5, 0.12, 0.045)),
    pop: () =>
      play((t) => {
        ping(t, 880, 0.08, 0.06, 'triangle');
        ping(t + 0.04, 1760, 0.1, 0.04);
      }),
    whoosh: () => play((t) => hiss(t, 0.32, 900, 3800, 0.12)),
    splat: (item) =>
      play((t) => {
        switch (item) {
          case 'tomato':
            hiss(t, 0.19, 840, 220, 0.32);
            return ping(t, 150, 0.12, 0.08);
          case 'egg':
            hiss(t, 0.05, 6200, 2100, 0.22);
            return ping(t + 0.05, 230, 0.15, 0.08);
          case 'beer':
            ping(t, 1650, 0.18, 0.05);
            return hiss(t, 0.36, 3800, 6200, 0.09);
          case 'coffee':
            ping(t, 380, 0.09, 0.07);
            return ping(t + 0.07, 570, 0.13, 0.06);
          case 'flower':
            return [1047, 1319, 1568].forEach((f, i) => ping(t + i * 0.06, f, 0.25, 0.04));
          case 'heart':
            ping(t, 120, 0.17, 0.1);
            return ping(t + 0.14, 102, 0.2, 0.09);
          case 'cake':
            hiss(t, 0.28, 1200, 360, 0.24);
            return ping(t, 96, 0.25, 0.12, 'triangle');
          case 'fish':
            hiss(t, 0.1, 1800, 440, 0.24);
            return hiss(t + 0.22, 0.09, 1300, 300, 0.18);
          case 'slipper':
            hiss(t, 0.08, 2900, 600, 0.32);
            return ping(t, 180, 0.11, 0.1, 'triangle');
          case 'duck':
          case 'crown':
          case 'crystal':
            return [659, 988, 1318].forEach((f, i) => ping(t + i * 0.09, f, 0.28, 0.04));
          case 'confetti':
            hiss(t, 0.13, 800, 7000, 0.22);
            return [880, 1320, 1760].forEach((f, i) => ping(t + i * 0.04, f, 0.14, 0.045, 'triangle'));
        }
      }),
    level: () =>
      play((t) => {
        [587.3, 784, 1174.7].forEach((f, i) => ping(t + i * 0.11, f, 0.6, 0.075));
        hiss(t + 0.22, 0.5, 3000, 9000, 0.05);
      }),
    bust: () =>
      play((t) => {
        ping(t, 392, 0.4, 0.08, 'triangle');
        ping(t + 0.16, 311.1, 0.7, 0.08, 'triangle');
        ping(t + 0.16, 155.6, 0.5, 0.06);
      }),
    fanfare: () =>
      play((t) => {
        [523.3, 659.3, 784, 1046.5, 1318.5].forEach((f, i) => ping(t + i * 0.09, f, 0.5, 0.07, 'triangle'));
        [523.3, 784, 1046.5, 1568].forEach((f) => ping(t + 0.55, f, 1.4, 0.05));
        hiss(t + 0.5, 0.9, 4000, 10000, 0.06);
      }),
  };
}
