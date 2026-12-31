import { SIZE, delta, type Snake } from '../../shared/snake.ts';

const tau = Math.PI * 2;
const RADAR_RANGE = 960;
const CLOSE_THREAT_RANGE = 380;

export function drawRadar(
  ctx: CanvasRenderingContext2D, players: Snake[], me: Snake,
  w: number, h: number, dpr: number, now: number,
  dot: (x: number, y: number, radius: number, colour: string) => void,
) {
  const [cx, cy] = me.body[0];
  const size = Math.max(106, Math.min(144, Math.min(w, h) * 0.28));
  const r = size / 2;
  const ratio = (r - 6) / RADAR_RANGE;
  const pulse = 0.5 + 0.5 * Math.sin(now / 180);
  let leader: Snake | undefined;
  for (const p of players) {
    if (p.alive && (!leader || p.score > leader.score)) leader = p;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 16 * dpr, (h - size - 20) * dpr);
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r, 0, tau);
  ctx.fillStyle = '#030816b8';
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#79d8ffbb';
  ctx.stroke();

  // Inner range rings and subtle crosshair centered on the player.
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#79d8ff2c';
  ctx.beginPath();
  ctx.arc(r, r, r * 0.38, 0, tau);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(r, r, r * 0.7, 0, tau);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(r - r * 0.9, r);
  ctx.lineTo(r + r * 0.9, r);
  ctx.moveTo(r, r - r * 0.9);
  ctx.lineTo(r, r + r * 0.9);
  ctx.stroke();

  const distant: { angle: number; colour: string }[] = [];
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r - 2, 0, tau);
  ctx.clip();
  ctx.translate(r, r);

  for (const p of players) {
    if (!p.alive || p === me) continue;
    const dx = delta(p.body[0][0] - cx);
    const dy = delta(p.body[0][1] - cy);
    const dist = Math.hypot(dx, dy);
    if (dist > RADAR_RANGE) {
      distant.push({ angle: Math.atan2(dy, dx), colour: p.colour });
      continue;
    }

    // Draw nearby opponent trail segments, splitting cleanly across wrap jumps.
    ctx.beginPath();
    let prevX = Infinity;
    let prevY = Infinity;
    for (let i = 0; i < p.body.length; i++) {
      const bx = delta(p.body[i][0] - cx);
      const by = delta(p.body[i][1] - cy);
      if (Math.hypot(bx, by) > RADAR_RANGE + 140) {
        prevX = Infinity;
        continue;
      }
      const sx = bx * ratio;
      const sy = by * ratio;
      if (prevX === Infinity || Math.abs(bx - prevX) > SIZE / 2 || Math.abs(by - prevY) > SIZE / 2) {
        ctx.moveTo(sx, sy);
      } else {
        ctx.lineTo(sx, sy);
      }
      prevX = bx;
      prevY = by;
    }
    ctx.strokeStyle = p.colour + '66';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    const hx = dx * ratio;
    const hy = dy * ratio;
    if (dist < CLOSE_THREAT_RANGE) {
      dot(hx, hy, 5.5 + 2.5 * pulse, p.colour + '55');
    }
    if (p === leader) {
      ctx.beginPath();
      ctx.arc(hx, hy, (p.bot ? 3 : 3.8) + 2.2, 0, tau);
      ctx.strokeStyle = '#ffea54';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    const headRadius = p.bot ? 3 : 3.8;
    dot(hx, hy, headRadius + 0.9, '#020614cc');
    dot(hx, hy, headRadius, p.colour);
    ctx.strokeStyle = p.colour;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(hx + Math.cos(p.angle) * (headRadius + 3.2), hy + Math.sin(p.angle) * (headRadius + 3.2));
    ctx.stroke();
  }

  // Player center marker with directional chevron.
  dot(0, 0, 5.5, '#020614dd');
  dot(0, 0, 4, '#ffffff');
  ctx.save();
  ctx.rotate(me.angle);
  ctx.fillStyle = '#00f6ff';
  ctx.beginPath();
  ctx.moveTo(9, 0);
  ctx.lineTo(3, -3.4);
  ctx.lineTo(4.6, 0);
  ctx.lineTo(3, 3.4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.restore();

  // Distant opponent directional blips along the outer radar rim.
  for (const blip of distant) {
    const bx = r + Math.cos(blip.angle) * (r - 3.5);
    const by = r + Math.sin(blip.angle) * (r - 3.5);
    dot(bx, by, 2.2, blip.colour + 'cc');
  }
  ctx.restore();
}
