import { describe, expect, it } from 'vitest';
import { POWERS } from '../src/shared/snake.ts';
import { effects } from '../src/client/games/snake-render.ts';
import {
  classifyLatency,
  HIGH_LATENCY_BLOCK_MS,
  HIGH_LATENCY_WARN_MS,
  SessionLatencyGuard,
  STALL_GAP_MS,
  SUSTAINED_HIGH_LATENCY_MS,
} from '../src/client/games/snake-latency.ts';

describe('classifyLatency', () => {
  it('classifies missing, low, warning, and blocking ping values', () => {
    expect(classifyLatency(null)).toBe('ok');
    expect(classifyLatency(Number.NaN)).toBe('ok');
    expect(classifyLatency(80)).toBe('ok');
    expect(classifyLatency(HIGH_LATENCY_WARN_MS - 1)).toBe('ok');
    expect(classifyLatency(HIGH_LATENCY_WARN_MS)).toBe('warn');
    expect(classifyLatency(HIGH_LATENCY_BLOCK_MS - 1)).toBe('warn');
    expect(classifyLatency(HIGH_LATENCY_BLOCK_MS)).toBe('block');
    expect(classifyLatency(1000)).toBe('block');
  });
});

describe('SessionLatencyGuard', () => {
  it('stays ok during normal 50ms packet cadence', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(48, 0)).toBe('ok');
    for (let t = 50; t <= 4000; t += 50) {
      expect(guard.recordPacket(t)).toBe('ok');
      expect(guard.checkStall(t + 20)).toBe('ok');
    }
  });

  it('warns on elevated join RTT without blocking even after sustained play', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(260, 0)).toBe('warn');
    for (let t = 50; t <= SUSTAINED_HIGH_LATENCY_MS + 1000; t += 50) {
      expect(guard.recordPacket(t)).toBe('warn');
      expect(guard.checkStall(t + 20)).toBe('ok');
    }
  });

  it('warns immediately and blocks after sustained high join RTT', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(800, 100)).toBe('warn');
    expect(guard.recordPacket(100 + SUSTAINED_HIGH_LATENCY_MS - 100)).toBe('warn');
    expect(guard.recordPacket(100 + SUSTAINED_HIGH_LATENCY_MS)).toBe('block');
  });

  it('recovers from a transient stall when normal packets resume', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(60, 0)).toBe('ok');
    expect(guard.recordPacket(100)).toBe('ok');
    expect(guard.checkStall(100 + STALL_GAP_MS)).toBe('warn');
    expect(guard.recordPacket(100 + STALL_GAP_MS + 50)).toBe('ok');
    expect(guard.recordPacket(100 + STALL_GAP_MS + 100)).toBe('ok');
  });

  it('blocks on repeated stalls within the rolling window', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(60, 0)).toBe('ok');
    expect(guard.recordPacket(0)).toBe('ok');
    expect(guard.recordPacket(400)).toBe('ok');
    expect(guard.recordPacket(800)).toBe('warn');
    expect(guard.recordPacket(1200)).toBe('warn');
    expect(guard.recordPacket(1200 + SUSTAINED_HIGH_LATENCY_MS)).toBe('block');
  });

  it('blocks via checkStall when packets freeze past the sustained threshold', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(50, 0)).toBe('ok');
    expect(guard.recordPacket(100)).toBe('ok');
    expect(guard.checkStall(100 + STALL_GAP_MS)).toBe('warn');
    expect(guard.checkStall(100 + SUSTAINED_HIGH_LATENCY_MS)).toBe('block');
  });

  it('clears degraded state on reset', () => {
    const guard = new SessionLatencyGuard();
    expect(guard.recordJoin(900, 0)).toBe('warn');
    expect(guard.recordPacket(SUSTAINED_HIGH_LATENCY_MS)).toBe('block');
    guard.reset();
    expect(guard.recordJoin(40, 5000)).toBe('ok');
    expect(guard.recordPacket(5050)).toBe('ok');
  });
});

describe('power-up effect metadata', () => {
  it('defines name, colour, high-contrast ink, and SVG icon path for every power-up', () => {
    for (const kind of POWERS) {
      const entry = effects[kind];
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.colour).toMatch(/^#[0-9a-f]{6}$/i);
      expect(entry.ink).toMatch(/^#[0-9a-f]{6}$/i);
      expect(entry.icon.trim().length).toBeGreaterThan(0);
    }
  });
});
