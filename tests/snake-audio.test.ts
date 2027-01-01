import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POWERS } from '../src/shared/snake.ts';
import { createSnakeAudio } from '../src/client/games/snake-audio.ts';

interface MockOscRecord {
  type: string;
  frequencies: number[];
}

function createFakeAudioEnv() {
  const storage = new Map<string, string>();
  const oscs: MockOscRecord[] = [];
  let bufferSources = 0;
  let waveShapers = 0;
  let delays = 0;
  let compressors = 0;
  let closed = 0;

  const makeParam = (initial = 0) => {
    const param = {
      value: initial,
      setValueAtTime: vi.fn((v: number) => { param.value = v; }),
      linearRampToValueAtTime: vi.fn((v: number) => { param.value = v; }),
      exponentialRampToValueAtTime: vi.fn((v: number) => { param.value = v; }),
      cancelScheduledValues: vi.fn(),
    };
    return param;
  };

  let currentAudioTime = 0;
  let nowMs = 1000;

  class FakeAudioContext {
    get currentTime() { return currentAudioTime; }
    state: AudioContextState = 'running';
    sampleRate = 44100;
    destination = {};
    resume = vi.fn(async () => { this.state = 'running'; });
    close = vi.fn(async () => { closed++; });
    createGain = vi.fn(() => ({ gain: makeParam(1), connect: vi.fn() }));
    createDynamicsCompressor = vi.fn(() => {
      compressors++;
      return {
        threshold: makeParam(),
        knee: makeParam(),
        ratio: makeParam(),
        attack: makeParam(),
        release: makeParam(),
        connect: vi.fn(),
      };
    });
    createDelay = vi.fn(() => {
      delays++;
      return { delayTime: makeParam(), connect: vi.fn() };
    });
    createWaveShaper = vi.fn(() => {
      waveShapers++;
      return { curve: null, connect: vi.fn() };
    });
    createBuffer = vi.fn((_ch: number, len: number) => ({
      getChannelData: () => new Float32Array(len),
    }));
    createBufferSource = vi.fn(() => {
      bufferSources++;
      return { buffer: null, connect: vi.fn(), start: vi.fn() };
    });
    createBiquadFilter = vi.fn(() => ({
      type: 'lowpass',
      frequency: makeParam(1000),
      Q: makeParam(1),
      connect: vi.fn(),
    }));
    createOscillator = vi.fn(() => {
      const rec: MockOscRecord = { type: 'sine', frequencies: [] };
      oscs.push(rec);
      const freq = makeParam(440);
      const setFreq = vi.fn((v: number) => {
        rec.frequencies.push(v);
        freq.value = v;
      });
      freq.setValueAtTime = setFreq;
      return {
        get type() { return rec.type; },
        set type(v: string) { rec.type = v; },
        frequency: freq,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    });
  }

  const fakeStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, val: string) => { storage.set(key, val); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => { storage.clear(); },
  };

  vi.stubGlobal('localStorage', fakeStorage);
  vi.stubGlobal('performance', { now: () => nowMs });
  vi.stubGlobal('window', {
    AudioContext: FakeAudioContext,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });

  return {
    storage,
    oscs,
    advance: (ms: number) => {
      nowMs += ms;
      currentAudioTime += ms / 1000;
      vi.advanceTimersByTime(ms);
    },
    getCounts: () => ({ bufferSources, waveShapers, delays, compressors, closed }),
    resetCounters: () => {
      oscs.length = 0;
      bufferSources = 0;
      waveShapers = 0;
      delays = 0;
    },
  };
}

describe('snake audio and music engine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('persists mute and music-mute flags independently and controls music playback', () => {
    const env = createFakeAudioEnv();
    const audio = createSnakeAudio();

    expect(audio.isMuted()).toBe(false);
    expect(audio.isMusicMuted()).toBe(false);

    audio.startMusic();
    env.advance(60);
    expect(env.getCounts().compressors).toBe(1);
    expect(env.getCounts().delays).toBe(1);
    expect(env.oscs.length).toBeGreaterThan(0);

    // Music mute stops scheduler without blocking SFX.
    expect(audio.toggleMusicMute()).toBe(true);
    expect(env.storage.get('snakey-music-muted')).toBe('1');
    env.resetCounters();
    env.advance(150);
    expect(env.oscs.length).toBe(0);
    audio.click();
    expect(env.oscs.length).toBe(1);

    // Unmuting music resumes playback.
    expect(audio.toggleMusicMute()).toBe(false);
    env.resetCounters();
    env.advance(180);
    expect(env.oscs.length).toBeGreaterThan(0);

    // Global mute stops both music and SFX.
    expect(audio.toggleMute()).toBe(true);
    expect(env.storage.get('snakey-muted')).toBe('1');
    env.resetCounters();
    audio.click();
    env.advance(180);
    expect(env.oscs.length).toBe(0);

    audio.destroy();
    expect(env.getCounts().closed).toBe(1);
  });

  it('pauses music when page is hidden and resumes when visible again', () => {
    const env = createFakeAudioEnv();
    const audio = createSnakeAudio();
    audio.startMusic();
    audio.setPageHidden(true);
    env.resetCounters();
    env.advance(200);
    expect(env.oscs.length).toBe(0);

    audio.setPageHidden(false);
    env.advance(180);
    expect(env.oscs.length).toBeGreaterThan(0);

    audio.stopMusic();
    env.resetCounters();
    env.advance(200);
    expect(env.oscs.length).toBe(0);

    audio.destroy();
  });

  it('climbs combo pitch on rapid eats and plays sparkle chime for 5x drops', () => {
    const env = createFakeAudioEnv();
    const audio = createSnakeAudio();

    audio.eat(1);
    const firstFreq = env.oscs[0].frequencies[0];
    env.advance(120);
    env.resetCounters();
    audio.eat(1);
    const secondFreq = env.oscs[0].frequencies[0];
    expect(secondFreq).toBeGreaterThan(firstFreq);

    // 5x drop triggers multi-note sparkle chime.
    env.advance(120);
    env.resetCounters();
    audio.eat(5);
    expect(env.oscs.length).toBe(3);
    expect(env.oscs[0].frequencies[0]).toBeGreaterThan(1000);

    audio.destroy();
  });

  it('plays glowing SFX for every power-up and distinct descending wobble for slow', () => {
    const env = createFakeAudioEnv();
    const audio = createSnakeAudio();

    for (const kind of POWERS) {
      env.resetCounters();
      audio.powerup(kind);
      expect(env.oscs.length).toBeGreaterThanOrEqual(3);
      if (kind === 'slow') {
        expect(env.oscs[2].frequencies[0]).toBeLessThan(env.oscs[0].frequencies[0]);
      } else {
        expect(env.oscs.length).toBeGreaterThanOrEqual(8);
      }
    }

    audio.destroy();
  });

  it('plays multi-layered explosion on death and throttles nearby blast SFX', () => {
    const env = createFakeAudioEnv();
    const audio = createSnakeAudio();

    audio.death();
    expect(env.getCounts().waveShapers).toBe(1);
    expect(env.getCounts().bufferSources).toBeGreaterThanOrEqual(3);
    expect(env.oscs.length).toBeGreaterThanOrEqual(3);

    env.resetCounters();
    audio.blast(0.5);
    expect(env.getCounts().waveShapers).toBe(1);
    // Immediate repeat should be throttled.
    env.resetCounters();
    audio.blast(0.5);
    expect(env.getCounts().waveShapers).toBe(0);

    // After throttle window passes, blast plays again.
    env.advance(200);
    audio.blast(0.4);
    expect(env.getCounts().waveShapers).toBe(1);

    audio.destroy();
  });
});
