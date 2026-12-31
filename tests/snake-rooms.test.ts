import { LocalPrediction } from '../src/client/games/snake-prediction.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArenaDirectory, ownedRooms } from '../src/server/games/snake-rooms.ts';
import { SocketBudget } from '../src/server/games/snake-guard.ts';
import { ROOM_SIZE, roomSelection, arenaUrl } from '../src/shared/snake-rooms.ts';
import { createIntentSender } from '../src/client/games/snake-intent.ts';
import { projectArena } from '../src/client/games/snake-projection.ts';
import { SnakeGame } from '../src/shared/snake-engine.ts';
import { restoreFrame, ArenaFrames } from '../src/shared/snake-frames.ts';
import { STEP, TICK_MS, SIZE } from '../src/shared/snake.ts';

describe('room routing', () => {
  it('routes explicit selections and rejects ambiguous or unsupported destinations', () => {
    expect(arenaUrl('https://games.example', 3).href).toBe('wss://games.example/ws/snake?room=3');
    expect(roomSelection(arenaUrl('http://localhost', null).searchParams)).toBeNull();
    expect(roomSelection(arenaUrl('http://localhost', 3).searchParams)).toBe(3);
    for (const value of ['0', '01', '1&room=2', '', '-1', '5', 'NaN']) {
      expect(roomSelection(new URLSearchParams('room=' + value))).toBe('invalid');
    }
    for (const value of ['1,1', '', '1,5']) expect(() => ownedRooms(value)).toThrow();
    const host = new ArenaDirectory(ownedRooms('2,4'));
    expect(host.join('a', 'Alice', 1)).toMatchObject({ ok: false });
    expect(host.join('a', 'Alice', null)).toMatchObject({ ok: true, room: { id: 2 } });
    expect(host.status().capacity).toBe(2 * ROOM_SIZE);
  });

  it('packs active rooms, isolates topics, releases names and reclaims empty games', () => {
    const arenas = new ArenaDirectory();
    const first = arenas.join('a', 'Alice', 3);
    if (!first.ok) throw new Error(first.message);
    expect(arenas.join('b', 'ALICE', 1).ok).toBe(false);
    for (let i = 1; i < ROOM_SIZE; i++) expect(arenas.join(String(i), 'Bob' + i, null).ok).toBe(true);
    expect(arenas.rooms.size).toBe(1);
    expect(arenas.join('b', 'Bob', 3).ok).toBe(false);
    const next = arenas.join('b', 'Bob', null);
    if (!next.ok) throw new Error(next.message);
    expect(next.room.topic(true)).not.toBe(first.room.topic(true));
    expect(next.room.topic(true)).not.toBe(next.room.topic(false));
    expect(next.room.game.players.has('a')).toBe(false);
    expect(arenas.status()).toEqual({ players: 33, bots: 14, capacity: 128, occupancy: [1, 0, 32, 0] });
    arenas.leave('b', next.room);
    expect(arenas.rooms.size).toBe(1);
    expect(arenas.join('c', 'Bob', 1).ok).toBe(true);
  });

  it('restores a respawned trail for everyone without a room-wide keyframe', () => {
    const game = new SnakeGame(() => .5);
    game.join('a', 'Alice');
    game.join('b', 'Bob');
    const frames = new ArenaFrames();
    const packet = () => JSON.parse(JSON.stringify(frames.encode(partial => game.snapshot(partial, 3))));
    game.players.get('a')!.alive = false;
    const dead = packet();
    expect(game.respawn('a')).toBe(true);
    game.tick();
    const wire = packet();
    expect(wire.food).toBeUndefined();
    const observer = restoreFrame(wire, dead);
    const resumed = game.snapshot();
    expect(observer.players[0].body).toEqual(resumed.players[0].body);
    game.tick();
    const delta = packet();
    expect(restoreFrame(delta, observer)).toEqual(restoreFrame(delta, resumed));
  });
});

describe('steering', () => {
  afterEach(() => vi.useRealTimers());

  it('absorbs network bursts and caps sustained message traffic', () => {
    const budget = new SocketBudget();
    for (let i = 0; i < 20; i++) expect(budget.accept(0)).toBe(true);
    expect(budget.accept(0)).toBe(false);
    expect(budget.accept(39)).toBe(false);
    expect(budget.accept(40)).toBe(true);
    expect(budget.accept(41)).toBe(false);
  });

  it('sends changes immediately, keeps only the latest turn under pressure and cancels on exit', () => {
    vi.useFakeTimers();
    const channel = { bufferedAmount: 0, send: vi.fn() };
    const sender = createIntentSender(() => channel);
    sender.turn(0, true);
    expect(channel.send).toHaveBeenCalledTimes(1);
    channel.bufferedAmount = 1024;
    sender.turn(1, true);
    sender.turn(2, false);
    vi.advanceTimersByTime(500);
    expect(channel.send).toHaveBeenCalledTimes(1);
    channel.bufferedAmount = 0;
    vi.advanceTimersByTime(TICK_MS);
    expect(JSON.parse(channel.send.mock.lastCall![0])).toEqual({ type: 'turn', angle: 2, boost: false });
    sender.turn(2, false);
    vi.advanceTimersByTime(5000);
    expect(channel.send).toHaveBeenCalledTimes(2);
    channel.bufferedAmount = 1;
    sender.turn(3, true);
    sender.reset();
    vi.advanceTimersByTime(500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resumes held boost after a speed effect without sending periodic input', () => {
    const game = new SnakeGame(() => .5);
    game.join('a', 'Alice');
    const p = game.players.get('a')!;
    p.powers.slow = 1;
    game.turn('a', 0, true);
    game.tick();
    expect(p.boosting).toBe(false);
    game.tick();
    expect(p.boosting).toBe(true);
  });

  it('bounds prediction, interpolates across the seam and leaves snapshots intact', () => {
    const game = new SnakeGame(() => .5);
    game.join('a', 'Alice');
    const before = game.snapshot();
    const next = game.snapshot();
    before.players[0].body[0][0] = SIZE - 4;
    next.players[0].body[0][0] = 4;
    const mid = projectArena(next, before, 'a', TICK_MS / 2)!;
    expect(mid.me.body[0][0]).toBe(SIZE);
    const prediction = new LocalPrediction();
    prediction.observe(next.players[0], 0);
    const late = projectArena(next, before, 'a', 500, prediction.sample(500))!;
    expect(late.me.body[0][0]).toBe(4 + 2 * STEP);
    expect(next.players[0].body[0][0]).toBe(4);
  });
});
