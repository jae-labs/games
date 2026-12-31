import { TICK_MS } from '../../shared/snake.ts';

type Channel = Pick<WebSocket, 'bufferedAmount' | 'send'>;

// Keep just the newest pending turn while the network drains. WebSockets
// deliver in order. Repeating unchanged input only creates a longer queue.
export function createIntentSender(
  channel: () => Channel | null,
  onSent?: (angle: number, boost: boolean, at: number) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = -Infinity;
  let sent = '';
  let pending = '';
  let heading = 0, boosting = false;

  function flush() {
    timer = undefined;
    const socket = channel();
    if (!socket || pending === sent) return;
    const wait = socket.bufferedAmount > 0 ? TICK_MS : TICK_MS - (performance.now() - lastSent);
    if (wait > 0) {
      timer = setTimeout(flush, Math.ceil(wait));
      return;
    }
    socket.send(pending);
    sent = pending;
    lastSent = performance.now();
    onSent?.(heading, boosting, lastSent);
  }

  return {
    turn(angle: number, boost: boolean) {
      heading = angle;
      boosting = boost;
      pending = JSON.stringify({ type: 'turn', angle, boost });
      if (timer === undefined) flush();
    },
    reset() {
      clearTimeout(timer);
      timer = undefined;
      lastSent = -Infinity;
      pending = sent = '';
    },
  };
}
