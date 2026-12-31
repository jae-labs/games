import { describe, expect, it } from 'vitest';
import { SnakeGame, BOT_LEVELS, type BotLevel } from '../src/shared/snake-engine.ts';
import { ArenaFrames, restoreFrame } from '../src/shared/snake-frames.ts';
import { type GameState, radius, delta, STEP } from '../src/shared/snake.ts';

function seeded() {
  let seed = 42;
  return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

describe('arena frames', () => {
  it('reconstructs every tick through growth, boosts, bots, pickups, joins and resyncs', () => {
    const game = new SnakeGame(seeded());
    const frames = new ArenaFrames();
    game.join('a', 'Alice');
    game.addBots();
    let state: GameState | undefined;
    let bytes = 0, fullBytes = 0;
    for (let i = 0; i < 125; i++) {
      if (i === 45) {
        game.join('b', 'Bob');
        frames.reset();
      }
      if (i === 60) game.leave('b');
      if (i === 5) game.players.get('a')!.powers.turbo = 15;
      game.turn('a', i / 14, i > 30);
      game.tick();
      const encoded = JSON.stringify(frames.encode(partial => game.snapshot(partial, 3)));
      const packet = JSON.parse(encoded);
      if ([0, 40, 45, 85].includes(i)) expect(packet.food).toBeDefined();
      state = packet.food ? packet : restoreFrame(packet, state!);
      const full = JSON.stringify(game.snapshot());
      fullBytes += full.length;
      bytes += encoded.length;
      expect(state?.food).toEqual(JSON.parse(full).food);
      expect(state?.pickups).toEqual(game.pickups);
      expect(state?.drops).toEqual(game.snapshot().drops);
      for (const [index, p] of game.snapshot().players.entries()) {
        expect({ ...state!.players[index], trailLength: undefined }).toEqual(p);
      }
    }
    expect(bytes).toBeLessThan(fullBytes / 2);
  });

  it('applies temporary movement and size effects without stacking opposites or charging boost', () => {
    const game = new SnakeGame(seeded());
    game.join('a', 'Alice');
    const p = game.players.get('a')!;
    game.food = [];
    game.pickups = [{ ...p.body[0], kind: 'turbo' }, { ...p.body[0], kind: 'mini' }];
    game.tick();
    expect(radius(p)).toBeLessThan(radius({}));
    const start = p.body[0];
    game.turn('a', 0, true);
    game.tick();
    expect(delta(p.body[0].x - start.x)).toBeGreaterThan(2 * STEP);
    expect(p.boosting).toBe(false);
    game.pickups = [{ ...p.body[0], kind: 'slow' }, { ...p.body[0], kind: 'giant' }];
    game.tick();
    expect(p.powers.turbo + p.powers.mini).toBe(0);
    expect(radius(p)).toBeGreaterThan(radius({}));
    const before = p.body[0];
    game.turn('a', 0, true);
    game.tick();
    expect(delta(p.body[0].x - before.x)).toBeLessThan(STEP);
    p.powers.slow = 1;
    game.tick();
    expect(p.powers.slow).toBe(0);
    p.alive = false;
    game.respawn('a');
    expect(Object.values(p.powers).every(t => t === 0)).toBe(true);
  });

  it('varies pickup counts and decreases bot reaction delay as difficulty rises', () => {
    const counts = new Set<number>();
    const random = seeded();
    const delays = (Object.keys(BOT_LEVELS) as BotLevel[]).map(level => {
      const game = new SnakeGame(random, 60, level);
      counts.add(game.pickups.length);
      game.addBots();
      game.tick();
      return game.players.get('bot-Flux')!.cooldown;
    });
    expect(counts.size).toBeGreaterThan(1);
    expect(delays).toEqual([...delays].sort((a,b) => b - a));
    expect(delays[0]).toBeGreaterThan(delays[3]);
  });
});
