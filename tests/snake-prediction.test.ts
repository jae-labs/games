import { describe, expect, it } from 'vitest';
import { LocalPrediction } from '../src/client/games/snake-prediction.ts';
import { SnakeGame } from '../src/shared/snake-engine.ts';
import { delta, TICK_MS } from '../src/shared/snake.ts';

describe('local movement under network delay', () => {
  it.each([500, 750, 1000, 1200])('tracks the offline trail before and after the %i ms echo', delay => {
    const game = new SnakeGame(() => .5);
    game.join('a', 'Alice');
    const read = () => structuredClone(game.snapshot().players[0]);
    const history = [read()];
    const prediction = new LocalPrediction();
    prediction.reset(delay);
    // Compare to an offline player at the time our commands will be applied.
    for (let i = 0; i < delay / TICK_MS; i++) {
      game.tick();
      history.push(read());
    }
    prediction.observe(history[0], 0);
    for (let i = 0; i < 32; i++) {
      if (i === 0 || i === 6 || i === 10) {
        const angle = i < 10 ? Math.PI / 2 : 0;
        prediction.sentTurn(angle, i === 6, i * TICK_MS);
        game.turn('a', angle, i === 6);
      }
      game.tick();
      const reference = read();
      history.push(reference);
      const now = (i + 1) * TICK_MS;
      const before = prediction.sample(now)!;
      prediction.observe(history[i + 1], now);
      const after = prediction.sample(now)!;
      expect(after.body).toEqual(before.body);
      expect(Math.abs(after.angle - reference.angle)).toBeLessThan(.1);
      for (const [j, [x, y]] of after.body.entries()) {
        const [a, b] = reference.body[j];
        expect(Math.hypot(delta(x - a), delta(y - b))).toBeLessThan(4);
      }
      if (i === 5) {
        expect(history[i + 1].inputAck).toBe(0);
        expect(after.angle).toBeCloseTo(Math.PI / 2);
      }
    }
  });

  it('stops advancing on a stalled connection and clears input across lives', () => {
    const game = new SnakeGame(() => .5);
    game.join('a', 'Alice');
    const me = game.snapshot().players[0];
    const prediction = new LocalPrediction();
    prediction.reset(500);
    prediction.observe(me, 0);
    prediction.sentTurn(2, true, 0);
    expect(prediction.sample(2000)).toEqual(prediction.sample(500));
    prediction.observe({ ...me, alive: false }, 2100);
    expect(prediction.sample(2200)).toBeUndefined();
    prediction.observe(me, 2300);
    expect(prediction.sample(2310)).toMatchObject({ angle: 0, boosting: false });
  });
});
