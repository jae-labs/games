const BPM = 136;
const STEP_SEC = 60 / BPM / 4; // 16th note (~0.1103 s)
const TOTAL_STEPS = 256; // 16 bars of 4/4
const LOOKAHEAD_SEC = 0.12;
const SCHEDULE_INTERVAL_MS = 25;
const TARGET_MUSIC_GAIN = 0.42;

export interface MusicContextHandle {
  ctx: AudioContext;
  musicGain: GainNode;
  noiseBuffer: AudioBuffer | null;
}

export interface SnakeMusic {
  start(): void;
  stop(): void;
  duck(ratio: number, holdSec: number): void;
  isPlaying(): boolean;
  resetContext(): void;
  destroy(): void;
}

function midi(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

// 4-bar chord cycle repeated 4 times across 16 bars: Bm7 -> G -> D -> A (in MIDI note numbers).
const BASS_ROOTS = [
  47, 43, 50, 45, // Bars 1-4  (A1)
  47, 43, 50, 45, // Bars 5-8  (A2)
  47, 43, 50, 45, // Bars 9-12 (B1 chorus lift)
  47, 43, 50, 45, // Bars 13-16 (B2 chorus climax)
] as const;

const CHORD_TRIADS: readonly (readonly [number, number, number])[] = [
  [59, 62, 66], // Bm
  [55, 59, 62], // G
  [57, 62, 66], // D/A voicing for tight candy stabs
  [57, 61, 64], // A
];

// Syncopated 16th-note octave slap-bass pattern per bar (0 = rest, 1 = root, 2 = octave, 3 = fifth).
const BASS_PATTERN = [1, 0, 2, 0, 0, 1, 2, 0, 1, 0, 3, 2, 0, 1, 2, 3] as const;

// 8-bar infectious A-hook melody (MIDI notes, 0 = rest), played twice per 16-bar loop? No, full A + lifted B!
const MELODY_A: readonly number[] = [
  // Bar 1 (Bm)
  74, 0, 71, 74, 0, 78, 0, 76, 74, 0, 71, 0, 69, 71, 0, 0,
  // Bar 2 (G)
  71, 0, 74, 0, 79, 0, 78, 74, 0, 71, 0, 67, 71, 0, 74, 0,
  // Bar 3 (D)
  78, 0, 74, 78, 0, 81, 0, 78, 76, 0, 74, 0, 69, 0, 74, 0,
  // Bar 4 (A) + playful pickup
  76, 0, 73, 0, 69, 73, 76, 0, 78, 0, 76, 74, 73, 0, 71, 0,
  // Bar 5 (Bm) - higher bounce
  83, 0, 78, 83, 0, 81, 0, 78, 74, 0, 78, 0, 71, 74, 0, 0,
  // Bar 6 (G)
  79, 0, 74, 79, 0, 83, 0, 81, 79, 0, 74, 0, 71, 0, 74, 0,
  // Bar 7 (D)
  81, 0, 78, 74, 81, 0, 83, 0, 86, 0, 81, 0, 78, 0, 74, 0,
  // Bar 8 (A) turnaround
  81, 0, 76, 0, 73, 76, 81, 0, 83, 81, 76, 0, 74, 0, 73, 0,
];

const MELODY_B: readonly number[] = [
  // Bar 9 (Bm) chorus lift
  86, 0, 83, 0, 78, 83, 86, 0, 83, 0, 78, 0, 74, 78, 83, 0,
  // Bar 10 (G)
  83, 0, 79, 0, 74, 79, 83, 0, 86, 0, 83, 79, 74, 0, 79, 0,
  // Bar 11 (D)
  90, 0, 86, 0, 81, 86, 90, 0, 88, 0, 86, 81, 78, 0, 81, 0,
  // Bar 12 (A)
  85, 0, 81, 0, 76, 81, 85, 0, 88, 0, 85, 81, 76, 78, 81, 0,
  // Bar 13 (Bm) energetic climb
  86, 83, 0, 86, 83, 0, 78, 83, 86, 0, 90, 0, 86, 83, 78, 0,
  // Bar 14 (G)
  83, 79, 0, 83, 86, 0, 83, 79, 83, 0, 88, 0, 86, 83, 79, 0,
  // Bar 15 (D)
  90, 0, 86, 90, 93, 0, 90, 86, 81, 0, 86, 0, 90, 0, 86, 0,
  // Bar 16 (A) finale roll back to Bar 1
  88, 0, 85, 88, 85, 81, 85, 0, 81, 83, 85, 88, 86, 0, 81, 0,
];

const CHORD_STEPS = new Set([2, 6, 10, 14]); // Sparkling off-beat stabs

export function createSnakeMusic(getContext: () => MusicContextHandle | null): SnakeMusic {
  let playing = false;
  let timer = 0;
  let stepIndex = 0;
  let nextNoteTime = 0;
  let duckRestoreTimer = 0;
  let cachedCtx: AudioContext | null = null;
  let leadBus: AudioNode | null = null;

  const ensureLeadBus = (audioCtx: AudioContext, musicGain: GainNode): AudioNode => {
    if (cachedCtx === audioCtx && leadBus) return leadBus;
    cachedCtx = audioCtx;
    leadBus = musicGain;
    try {
      if (typeof audioCtx.createDelay !== 'function') return musicGain;
      const input = audioCtx.createGain();
      input.gain.value = 1;
      input.connect(musicGain);

      const delay = audioCtx.createDelay(1.0);
      delay.delayTime.value = STEP_SEC * 3; // Dotted eighth echo bounce
      const feedback = audioCtx.createGain();
      feedback.gain.value = 0.24;
      const wet = audioCtx.createGain();
      wet.gain.value = 0.22;

      input.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wet);
      wet.connect(musicGain);
      leadBus = input;
    } catch {
      leadBus = musicGain;
    }
    return leadBus;
  };

  const triggerKick = (audioCtx: AudioContext, dest: AudioNode, t: number, accent = 1) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.36 * accent, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(t);
    osc.stop(t + 0.19);

    // Subtle punch click for phone speakers.
    const click = audioCtx.createOscillator();
    const clickGain = audioCtx.createGain();
    click.type = 'triangle';
    click.frequency.setValueAtTime(320, t);
    click.frequency.exponentialRampToValueAtTime(90, t + 0.025);
    clickGain.gain.setValueAtTime(0.11 * accent, t);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);
    click.connect(clickGain);
    clickGain.connect(dest);
    click.start(t);
    click.stop(t + 0.035);
  };

  const triggerSnare = (
    audioCtx: AudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer | null,
    t: number,
    strength = 1,
  ) => {
    const body = audioCtx.createOscillator();
    const bodyGain = audioCtx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, t);
    body.frequency.exponentialRampToValueAtTime(115, t + 0.06);
    bodyGain.gain.setValueAtTime(0.15 * strength, t);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
    body.connect(bodyGain);
    bodyGain.connect(dest);
    body.start(t);
    body.stop(t + 0.09);

    if (!noiseBuffer) return;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1500, t);
    filter.Q.setValueAtTime(0.9, t);
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.16 * strength, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t, 0, 0.12);
  };

  const triggerHat = (
    audioCtx: AudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer | null,
    t: number,
    open: boolean,
  ) => {
    if (!noiseBuffer) return;
    const dur = open ? 0.11 : 0.032;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(7500, t);
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(open ? 0.068 : 0.035, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t, 0.1, dur + 0.01);
  };

  const triggerBass = (audioCtx: AudioContext, dest: AudioNode, freq: number, t: number) => {
    const saw = audioCtx.createOscillator();
    const sub = audioCtx.createOscillator();
    saw.type = 'sawtooth';
    sub.type = 'sine';
    saw.frequency.setValueAtTime(freq, t);
    sub.frequency.setValueAtTime(freq * 0.5, t);

    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, t);
    filter.frequency.exponentialRampToValueAtTime(260, t + 0.13);
    filter.Q.setValueAtTime(2.6, t);

    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.14, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + STEP_SEC * 1.45);

    saw.connect(filter);
    sub.connect(gain);
    filter.connect(gain);
    gain.connect(dest);
    saw.start(t);
    sub.start(t);
    saw.stop(t + STEP_SEC * 1.55);
    sub.stop(t + STEP_SEC * 1.55);
  };

  const triggerLead = (audioCtx: AudioContext, dest: AudioNode, freq: number, t: number) => {
    const osc1 = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 1.004, t);

    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(3200, t);
    filter.frequency.exponentialRampToValueAtTime(750, t + 0.18);

    const mix2 = audioCtx.createGain();
    mix2.gain.value = 0.28;

    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.11, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + STEP_SEC * 1.75);

    osc1.connect(filter);
    osc2.connect(mix2);
    mix2.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + STEP_SEC * 1.85);
    osc2.stop(t + STEP_SEC * 1.85);
  };

  const triggerChord = (
    audioCtx: AudioContext,
    dest: AudioNode,
    triad: readonly [number, number, number],
    t: number,
  ) => {
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.048, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + STEP_SEC * 1.35);
    gain.connect(dest);
    for (const note of triad) {
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midi(note), t);
      osc.connect(gain);
      osc.start(t);
      osc.stop(t + STEP_SEC * 1.45);
    }
  };

  const scheduleStep = (step: number, t: number, handle: MusicContextHandle) => {
    const { ctx: audioCtx, musicGain, noiseBuffer } = handle;
    const bar = Math.floor(step / 16);
    const beatStep = step % 16;
    const isFillBar = bar % 4 === 3;
    const isChorus = bar >= 8;

    // Slight 16th-note swing feel on odd subdivisions.
    const swing = beatStep % 2 === 1 ? STEP_SEC * 0.09 : 0;
    const st = t + swing;

    // 1. Kick: 4-on-the-floor + syncopated pickup on fill bars.
    if (beatStep % 4 === 0 || (isFillBar && beatStep === 14)) {
      triggerKick(audioCtx, musicGain, t, beatStep === 0 ? 1.05 : 0.9);
    }

    // 2. Clap/Snare: beats 2 & 4 + energetic 16th-note turnaround fill.
    if (beatStep === 4 || beatStep === 12) {
      triggerSnare(audioCtx, musicGain, noiseBuffer, t, isChorus ? 1.05 : 0.9);
    } else if (isFillBar && (beatStep === 13 || beatStep === 15)) {
      triggerSnare(audioCtx, musicGain, noiseBuffer, st, beatStep === 15 ? 0.85 : 0.55);
    }

    // 3. Swinging 16th hi-hats with accented off-beat open hats.
    const isOpenHat = beatStep % 4 === 2;
    triggerHat(audioCtx, musicGain, noiseBuffer, st, isOpenHat);

    // 4. Funky octave slap bass.
    const bassKind = BASS_PATTERN[beatStep];
    if (bassKind > 0) {
      const root = BASS_ROOTS[bar];
      const offset = bassKind === 2 ? 12 : bassKind === 3 ? 7 : 0;
      triggerBass(audioCtx, musicGain, midi(root + offset), st);
    }

    // 5. Sparkling offbeat candy chords.
    if (CHORD_STEPS.has(beatStep)) {
      triggerChord(audioCtx, musicGain, CHORD_TRIADS[bar % 4], st);
    }

    // 6. Catchy synth pluck lead (A-hook bars 0-7, lifted B-chorus bars 8-15).
    const melody = isChorus ? MELODY_B[step - 128] : MELODY_A[step];
    if (melody > 0) {
      triggerLead(audioCtx, ensureLeadBus(audioCtx, musicGain), midi(melody), st);
    }
  };

  const scheduler = () => {
    if (!playing) return;
    const handle = getContext();
    if (!handle) return;
    const { ctx: audioCtx } = handle;
    if (audioCtx.state === 'suspended') return;
    if (nextNoteTime < audioCtx.currentTime - 0.1) {
      nextNoteTime = audioCtx.currentTime + 0.04;
    }
    while (nextNoteTime < audioCtx.currentTime + LOOKAHEAD_SEC) {
      scheduleStep(stepIndex, nextNoteTime, handle);
      nextNoteTime += STEP_SEC;
      stepIndex = (stepIndex + 1) % TOTAL_STEPS;
    }
  };

  return {
    start() {
      const handle = getContext();
      if (!handle) return;
      const now = handle.ctx.currentTime;
      clearTimeout(duckRestoreTimer);
      duckRestoreTimer = 0;
      try {
        handle.musicGain.gain.cancelScheduledValues(now);
        handle.musicGain.gain.setValueAtTime(Math.max(0.0001, handle.musicGain.gain.value), now);
        handle.musicGain.gain.linearRampToValueAtTime(TARGET_MUSIC_GAIN, now + 0.22);
      } catch {
        handle.musicGain.gain.value = TARGET_MUSIC_GAIN;
      }
      if (playing) return;
      playing = true;
      nextNoteTime = now + 0.04;
      scheduler();
      timer = window.setInterval(scheduler, SCHEDULE_INTERVAL_MS);
    },
    stop() {
      playing = false;
      clearInterval(timer);
      timer = 0;
      clearTimeout(duckRestoreTimer);
      duckRestoreTimer = 0;
      const handle = getContext();
      if (!handle) return;
      const now = handle.ctx.currentTime;
      try {
        handle.musicGain.gain.cancelScheduledValues(now);
        handle.musicGain.gain.setValueAtTime(Math.max(0.0001, handle.musicGain.gain.value), now);
        handle.musicGain.gain.linearRampToValueAtTime(0.0001, now + 0.18);
      } catch {
        handle.musicGain.gain.value = 0;
      }
    },
    duck(ratio: number, holdSec: number) {
      if (!playing) return;
      const handle = getContext();
      if (!handle) return;
      const now = handle.ctx.currentTime;
      const target = Math.max(0.0001, TARGET_MUSIC_GAIN * ratio);
      try {
        handle.musicGain.gain.cancelScheduledValues(now);
        handle.musicGain.gain.setValueAtTime(Math.max(0.0001, handle.musicGain.gain.value), now);
        handle.musicGain.gain.linearRampToValueAtTime(target, now + 0.03);
        handle.musicGain.gain.setValueAtTime(target, now + Math.max(0.05, holdSec * 0.65));
        handle.musicGain.gain.linearRampToValueAtTime(TARGET_MUSIC_GAIN, now + holdSec + 0.22);
      } catch {
        // Ignore automation errors on simplified mock contexts.
      }
      clearTimeout(duckRestoreTimer);
      duckRestoreTimer = window.setTimeout(() => {
        duckRestoreTimer = 0;
      }, Math.ceil((holdSec + 0.3) * 1000));
    },
    isPlaying() {
      return playing;
    },
    resetContext() {
      cachedCtx = null;
      leadBus = null;
    },
    destroy() {
      playing = false;
      clearInterval(timer);
      timer = 0;
      clearTimeout(duckRestoreTimer);
      duckRestoreTimer = 0;
      cachedCtx = null;
      leadBus = null;
    },
  };
}
