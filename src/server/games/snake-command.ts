type SnakeCommand =
  | { type: 'join'; name: unknown; look?: number; compact?: boolean }
  | { type: 'turn'; angle: number; boost: boolean }
  | { type: 'respawn' | 'leave' };

// Only input intent crosses this boundary. Identity and world state belong to the arena.
export function parseSnakeCommand(message: string): SnakeCommand | null {
  let data: Record<string, unknown>;
  try { data = JSON.parse(message); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const keys = Object.keys(data);
  const { type, name, look, compact, angle, boost } = data;
  switch (type) {
    case 'join':
      if (keys.some(key => !['type', 'name', 'look', 'compact'].includes(key))) return null;
      if (look !== undefined && (typeof look !== 'number' || !Number.isSafeInteger(look))) return null;
      if (compact !== undefined && typeof compact !== 'boolean') return null;
      return { type, name, look, compact };
    case 'turn':
      if (keys.length !== 3 || typeof angle !== 'number' || !Number.isFinite(angle) || typeof boost !== 'boolean') return null;
      return { type, angle, boost };
    case 'leave':
    case 'respawn':
      return keys.length === 1 ? { type } : null;
    default:
      return null;
  }
}
