import {
  MAX_BODY_LENGTH, MIN_LENGTH, POWERS, STEP, movement, turnTowards, wrap,
  type Point, type Timers,
} from './snake.ts';

export type Motion = {
  angle: number; target: number; boostHeld: boolean; boosting: boolean;
  boostTicks: number; steps: number; length: number; body: Point[]; powers: Timers;
};

// One fixed step for both the authoritative simulation and visual replay.
// Only the arena resolves collisions, pickups, scores and deaths.
export function advanceMotion(p: Motion) {
  p.angle = turnTowards(p.angle, p.target);
  const visibleLength = p.body.length;
  p.boosting = p.boostHeld && !p.powers.turbo && !p.powers.slow && p.length > MIN_LENGTH;
  const speed = movement(p);
  p.steps = Math.ceil(speed);
  const stride = STEP * speed / p.steps;
  for (let i = 0; i < p.steps; i++) {
    const head = p.body[0];
    p.body.unshift({ x: wrap(head.x + stride * Math.cos(p.angle)), y: wrap(head.y + stride * Math.sin(p.angle)) });
  }
  for (const kind of POWERS) if (p.powers[kind]) p.powers[kind]--;
  if (p.boosting && ++p.boostTicks >= 3) {
    p.boostTicks = 0;
    const cost = Math.ceil(p.length / 120);
    p.length = Math.max(MIN_LENGTH, p.length - cost);
    // Spend visible segments even when a large pickup has queued more growth.
    p.body.length = Math.min(p.body.length, Math.max(MIN_LENGTH, visibleLength - cost));
    if (p.length === MIN_LENGTH) p.boosting = false;
  }
  p.body.length = Math.min(p.body.length, p.length, MAX_BODY_LENGTH, p.boosting ? visibleLength : Infinity);
}
