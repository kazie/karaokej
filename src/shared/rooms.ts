/** A validated room code, as it appears in URLs: upper-case, without the display hyphens. */
export type RoomCode = string & { readonly __brand: 'RoomCode' }

/** No 0/O or 1/I/L; the `.room-code` font keeps the rest apart (2/Z, 5/S, 8/B). */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
/** The code is what keeps strangers out of a room: 31^8 is too many to guess over a network. */
export const ROOM_CODE_LENGTH = 8

const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`)

export const isRoomCode = (v: string): v is RoomCode => ROOM_CODE_PATTERN.test(v)

/** Read a code as typed by a person (any case, with or without hyphens and spaces) or taken from a URL. */
export function parseRoomCode(input: string): RoomCode | null {
  const code = input.replace(/[\s-]/g, '').toUpperCase()
  return isRoomCode(code) ? code : null
}

/** How a code is shown to people: `ABCD-EFGH`. */
export const formatRoomCode = (room: RoomCode): string => `${room.slice(0, 4)}-${room.slice(4)}`

/** Where a view of a room is; without a view, where people who just got the code start. */
export function roomPath(room: RoomCode, view?: 'screen' | 'remote'): string {
  return view ? `/r/${room}/${view}` : `/r/${room}`
}

export const ROOM_NOT_FOUND_CLOSE_CODE = 4404

/** Sent with song requests: being in a room gives access to the library when the site has a password. */
export const ROOM_HEADER = 'X-Karaokej-Room'
