export const ROOMS = [1, 2, 3, 4] as const;
export const ROOM_SIZE = 32;
export type RoomId = typeof ROOMS[number];

export function isRoom(value: number): value is RoomId {
  return ROOMS.some(room => value === room);
}

export function roomSelection(params: URLSearchParams): RoomId | null | 'invalid' {
  const values = params.getAll('room');
  if (!values.length) return null;
  const id = Number(values[0]);
  return values.length === 1 && isRoom(id) && String(id) === values[0] ? id : 'invalid';
}

export function arenaUrl(origin: string, room: RoomId | null) {
  const url = new URL('/ws/snake', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (room !== null) url.searchParams.set('room', String(room));
  return url;
}
