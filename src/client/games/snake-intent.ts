import { TICK_MS } from '../../shared/snake.ts';

type Channel = Pick<WebSocket, 'bufferedAmount' | 'send'>;

// Keep just the newest pending turn while the network drains. WebSockets
// deliver in order. Repeating unchanged input only creates a longer queue.
export function createIntentSender(channel: () => Channel | null) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = -Infinity;
  let sent = '';
  let pending = '';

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
  }

  return {
    turn(angle: number, boost: boolean) {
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
