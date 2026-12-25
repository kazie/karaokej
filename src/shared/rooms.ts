/** A validated room code, as it appears in URLs: upper-case, without the display hyphens. */
export type RoomCode = string & { readonly __brand: 'RoomCode' }

/** No 0/O or 1/I/L; the `.room-code` font keeps the rest apart (2/Z, 5/S, 8/B). */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
/** The code is what keeps strangers out of a room: 31^8 is too many to guess over a network. */
export const ROOM_CODE_LENGTH = 8

const GENERATED_CODE = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`)

/** The permanent room behind `/screen` and `/remote`, shared by everyone who may use it. */
export const MAIN_ROOM = 'main' as RoomCode

export const isRoomCode = (v: string): v is RoomCode => v === MAIN_ROOM || GENERATED_CODE.test(v)

/** Read a code as typed by a person (any case, with or without hyphens and spaces) or taken from a URL. */
export function parseRoomCode(input: string): RoomCode | null {
  const code = input.replace(/[\s-]/g, '').toUpperCase()
  if (code === MAIN_ROOM.toUpperCase()) return MAIN_ROOM
  return isRoomCode(code) ? code : null
}

/** How a code is shown to people: `ABCD-EFGH`. */
export const formatRoomCode = (room: RoomCode): string =>
  room === MAIN_ROOM ? room : `${room.slice(0, 4)}-${room.slice(4)}`

/** Where a view of a room is; without a view, where people who just got the code start. */
export function roomPath(room: RoomCode, view?: 'screen' | 'remote'): string {
  if (room === MAIN_ROOM) return `/${view ?? 'remote'}`
  return view ? `/r/${room}/${view}` : `/r/${room}`
}

/** Why the server lets nobody into a room: it doesn't exist (any more), or it needs the site password. */
const ROOM_REFUSALS = ['not-found', 'password'] as const
export type RoomRefusal = (typeof ROOM_REFUSALS)[number]

/** The WebSocket close code for each refusal. */
export const REFUSAL_CLOSE_CODES: Readonly<Record<RoomRefusal, number>> = {
  'not-found': 4404,
  password: 4401,
}

/** The refusal a closed connection stands for, or null when it was closed for another reason. */
export function refusalOf(closeCode: number): RoomRefusal | null {
  return ROOM_REFUSALS.find((reason) => REFUSAL_CLOSE_CODES[reason] === closeCode) ?? null
}

/** Sent with song requests: being in a room gives access to the library when the site has a password. */
export const ROOM_HEADER = 'X-Karaokej-Room'
