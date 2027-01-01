import type { Power } from '../../shared/snake.ts';
import { createSnakeMusic, type MusicContextHandle } from './snake-music.ts';

const MUTE_STORAGE_KEY = 'snakey-muted';
const MUSIC_MUTE_STORAGE_KEY = 'snakey-music-muted';
const COMBO_RESET_MS = 650;
const EAT_THROTTLE_MS = 60;
const BLAST_THROTTLE_MS = 180;

// Ascending D-major pentatonic scale for Subway-Surfers-style coin combo eats.
const COIN_SCALE = [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51, 1479.98] as const;

function readSavedFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function saveFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function makeSoftClipCurve(amount = 2.4): Float32Array<ArrayBuffer> {
  const samples = 256;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  return curve;
}

export interface SnakeAudio {
  isMuted(): boolean;
  toggleMute(): boolean;
  isMusicMuted(): boolean;
  toggleMusicMute(): boolean;
  startMusic(): void;
  stopMusic(): void;
  setPageHidden(hidden: boolean): void;
  unlock(): void;
  eat(points?: number): void;
  powerup(kind?: Power): void;
  death(): void;
  blast(intensity?: number): void;
  record(): void;
  click(): void;
  destroy(): void;
}

interface AudioGraph {
  ctx: AudioContext;
  sfxGain: GainNode;
  musicGain: GainNode;
  noiseBuffer: AudioBuffer | null;
  clipCurve: Float32Array<ArrayBuffer>;
}

export function createSnakeAudio(): SnakeAudio {
  let muted = readSavedFlag(MUTE_STORAGE_KEY);
  let musicMuted = readSavedFlag(MUSIC_MUTE_STORAGE_KEY);
  let musicWanted = false;
  let pageHidden = false;
  let graph: AudioGraph | null = null;
  let lastEatAt = -Infinity;
  let comboStep = 0;
  let lastBlastAt = -Infinity;

  const ensureGraph = (): AudioGraph | null => {
    if (muted) return null;
    if (!graph) {
      const Ctor = getAudioContextConstructor();
      if (!Ctor) return null;
      let audioCtx: AudioContext;
      try {
        audioCtx = new Ctor();
      } catch {
        return null;
      }
      const sfxGain = audioCtx.createGain();
      const musicGain = audioCtx.createGain();
      sfxGain.gain.value = 0.9;
      musicGain.gain.value = 0.0001;

      let masterDest: AudioNode = audioCtx.destination;
      try {
        if (typeof audioCtx.createDynamicsCompressor === 'function') {
          const compressor = audioCtx.createDynamicsCompressor();
          compressor.threshold.value = -12;
          compressor.knee.value = 18;
          compressor.ratio.value = 4;
          compressor.attack.value = 0.004;
          compressor.release.value = 0.14;
          compressor.connect(audioCtx.destination);
          masterDest = compressor;
        }
      } catch {
        masterDest = audioCtx.destination;
      }
      sfxGain.connect(masterDest);
      musicGain.connect(masterDest);

      let noiseBuffer: AudioBuffer | null = null;
      try {
        if (typeof audioCtx.createBuffer === 'function') {
          const len = Math.floor(audioCtx.sampleRate * 1.0);
          const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < len; i++) {
            data[i] = Math.random() * 2 - 1;
          }
          noiseBuffer = buf;
        }
      } catch {
        noiseBuffer = null;
      }

      graph = { ctx: audioCtx, sfxGain, musicGain, noiseBuffer, clipCurve: makeSoftClipCurve(2.4) };
    }
    if (graph.ctx.state === 'suspended') {
      void graph.ctx.resume().catch(() => {});
    }
    return graph;
  };

  const getMusicHandle = (): MusicContextHandle | null => {
    const g = ensureGraph();
    if (!g) return null;
    return { ctx: g.ctx, musicGain: g.musicGain, noiseBuffer: g.noiseBuffer };
  };

  const music = createSnakeMusic(getMusicHandle);

  const syncMusic = () => {
    if (musicWanted && !muted && !musicMuted && !pageHidden) {
      music.start();
    } else {
      music.stop();
    }
  };

  const playTone = (
    g: AudioGraph,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    startOffset: number,
    duration: number,
    gainPeak: number,
    dest: AudioNode = g.sfxGain,
    attack = 0.01,
  ) => {
    const t0 = g.ctx.currentTime + startOffset;
    const osc = g.ctx.createOscillator();
    const gain = g.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), t0);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(t0);
    osc.stop(t0 + duration + 0.025);
  };

  const playNoise = (
    g: AudioGraph,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    q: number,
    startOffset: number,
    duration: number,
    gainPeak: number,
    dest: AudioNode = g.sfxGain,
  ) => {
    if (!g.noiseBuffer) return;
    try {
      const t0 = g.ctx.currentTime + startOffset;
      const src = g.ctx.createBufferSource();
      src.buffer = g.noiseBuffer;
      const filter = g.ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(Math.max(40, startFreq), t0);
      if (endFreq !== startFreq) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + duration);
      }
      filter.Q.setValueAtTime(q, t0);
      const gain = g.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      src.start(t0, 0, Math.min(1.0, duration + 0.02));
    } catch {
      // Ignore buffer errors in restricted environments.
    }
  };

  const playExplosion = (g: AudioGraph, scale: number, full: boolean) => {
    let bodyDest: AudioNode = g.sfxGain;
    try {
      if (typeof g.ctx.createWaveShaper === 'function') {
        const shaper = g.ctx.createWaveShaper();
        shaper.curve = g.clipCurve;
        shaper.connect(g.sfxGain);
        bodyDest = shaper;
      }
    } catch {
      bodyDest = g.sfxGain;
    }

    // Layer 1: sharp snap/crack transient.
    playNoise(g, 'bandpass', 2400, 620, 1.2, 0, full ? 0.065 : 0.05, 0.34 * scale);
    playTone(g, 'sawtooth', 880, 130, 0, full ? 0.085 : 0.06, 0.16 * scale, bodyDest, 0.004);

    // Layer 2: heavy sub-bass shockwave boom routed through soft-clipper.
    playTone(g, 'sine', 165, 26, 0, full ? 0.68 : 0.38, 0.42 * scale, bodyDest, 0.006);
    playTone(g, 'triangle', 115, 24, 0.015, full ? 0.62 : 0.34, 0.28 * scale, bodyDest, 0.008);

    // Layer 3: roaring dual-band blast tail.
    playNoise(g, 'lowpass', 1900, 95, 0.9, 0.015, full ? 0.74 : 0.4, 0.32 * scale);
    playNoise(g, 'bandpass', 2600, 320, 1.6, 0.02, full ? 0.52 : 0.28, 0.2 * scale);
  };

  return {
    isMuted() {
      return muted;
    },
    toggleMute() {
      muted = !muted;
      saveFlag(MUTE_STORAGE_KEY, muted);
      if (!muted) ensureGraph();
      syncMusic();
      return muted;
    },
    isMusicMuted() {
      return musicMuted;
    },
    toggleMusicMute() {
      musicMuted = !musicMuted;
      saveFlag(MUSIC_MUTE_STORAGE_KEY, musicMuted);
      if (!musicMuted && !muted) ensureGraph();
      syncMusic();
      return musicMuted;
    },
    startMusic() {
      musicWanted = true;
      syncMusic();
    },
    stopMusic() {
      musicWanted = false;
      syncMusic();
    },
    setPageHidden(hidden: boolean) {
      pageHidden = hidden;
      syncMusic();
    },
    unlock() {
      ensureGraph();
      syncMusic();
    },
    eat(points = 1) {
      const now = performance.now();
      if (now - lastEatAt < EAT_THROTTLE_MS) return;
      const g = ensureGraph();
      if (!g) return;
      if (points >= 5) {
        lastEatAt = now;
        // Sparkling double candy-chime for glowing 5x drops.
        playTone(g, 'triangle', 1174.66, 1174.66, 0, 0.14, 0.11);
        playTone(g, 'sine', 1760.0, 1760.0, 0.045, 0.18, 0.09);
        playTone(g, 'sine', 2349.32, 2372.0, 0.09, 0.26, 0.075);
        return;
      }
      if (now - lastEatAt > COMBO_RESET_MS) comboStep = 0;
      else comboStep = Math.min(COIN_SCALE.length - 1, comboStep + 1);
      lastEatAt = now;
      const freq = COIN_SCALE[comboStep];
      playTone(g, 'sine', freq, freq * 1.18, 0, 0.095, 0.095, g.sfxGain, 0.006);
      playTone(g, 'triangle', freq * 2, freq * 2.04, 0.015, 0.08, 0.032, g.sfxGain, 0.005);
    },
    powerup(kind?: Power) {
      const g = ensureGraph();
      if (!g) return;
      music.duck(0.62, 0.45);

      if (kind === 'slow') {
        // Playful descending turtle wobble so kids immediately recognize Slow.
        playTone(g, 'triangle', 660, 440, 0, 0.16, 0.13);
        playTone(g, 'triangle', 440, 310, 0.12, 0.18, 0.12);
        playTone(g, 'sine', 310, 240, 0.24, 0.24, 0.12);
        return;
      }

      // Warm glowing shimmer pad + crystalline starlight arpeggio.
      playTone(g, 'sine', 587.33, 880.0, 0, 0.44, 0.085, g.sfxGain, 0.055);
      playTone(g, 'triangle', 591.0, 885.0, 0.01, 0.42, 0.065, g.sfxGain, 0.06);

      const sparkle = [1174.66, 1479.98, 1760.0, 2217.46, 2349.32, 2959.96] as const;
      sparkle.forEach((freq, idx) => {
        playTone(g, 'sine', freq, freq * 1.008, idx * 0.048, 0.34, 0.08, g.sfxGain, 0.008);
      });

      // Signature harmonic layer per power-up.
      switch (kind) {
        case 'turbo':
          playNoise(g, 'bandpass', 500, 3600, 2.2, 0, 0.34, 0.16);
          playTone(g, 'triangle', 880, 1318.51, 0.12, 0.28, 0.09);
          break;
        case 'shield':
          playTone(g, 'sine', 1760, 1760, 0.04, 0.52, 0.09);
          playTone(g, 'sine', 2637.02, 2637.02, 0.08, 0.54, 0.065);
          break;
        case 'magnet':
          playTone(g, 'triangle', 320, 920, 0, 0.38, 0.1);
          playTone(g, 'sine', 640, 1280, 0.08, 0.32, 0.06);
          break;
        case 'giant':
          playTone(g, 'sawtooth', 146.83, 293.66, 0, 0.36, 0.085);
          playTone(g, 'triangle', 293.66, 587.33, 0.06, 0.38, 0.1);
          break;
        case 'mini':
          [1174.66, 1567.98, 2093.0, 2637.02].forEach((freq, idx) => {
            playTone(g, 'sine', freq, freq * 1.04, idx * 0.036, 0.16, 0.075);
          });
          break;
        case 'vision':
          playTone(g, 'sine', 739.99, 739.99, 0.02, 0.55, 0.06);
          playTone(g, 'sine', 987.77, 987.77, 0.05, 0.55, 0.055);
          playTone(g, 'sine', 1318.51, 1318.51, 0.08, 0.58, 0.055);
          break;
        default:
          break;
      }
    },
    death() {
      const g = ensureGraph();
      if (!g) return;
      music.duck(0.12, 0.8);
      playExplosion(g, 1.0, true);
    },
    blast(intensity = 0.45) {
      const now = performance.now();
      if (now - lastBlastAt < BLAST_THROTTLE_MS) return;
      const g = ensureGraph();
      if (!g) return;
      lastBlastAt = now;
      const clamped = Math.max(0.15, Math.min(0.75, intensity));
      music.duck(0.72, 0.25);
      playExplosion(g, clamped, false);
    },
    record() {
      const g = ensureGraph();
      if (!g) return;
      const notes = [587.33, 739.99, 880.0, 1174.66, 1479.98] as const;
      notes.forEach((freq, idx) => {
        const offset = idx * 0.075;
        playTone(g, 'triangle', freq, freq * 1.01, offset, 0.34, 0.11);
        playTone(g, 'sine', freq * 1.005, freq * 1.015, offset + 0.01, 0.38, 0.07);
      });
    },
    click() {
      const g = ensureGraph();
      if (!g) return;
      playTone(g, 'sine', 760, 520, 0, 0.045, 0.065, g.sfxGain, 0.005);
    },
    destroy() {
      musicWanted = false;
      music.destroy();
      if (graph) {
        void graph.ctx.close().catch(() => {});
        graph = null;
      }
    },
  };
}
