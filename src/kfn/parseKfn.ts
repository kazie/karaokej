import { ecb } from '@noble/ciphers/aes.js'
import { fileSize } from '../shared/fileSize'
import { decodeText } from './text'

/** Entry types in the KFN directory. */
export const KfnEntryType = {
  SongIni: 1,
  Music: 2,
  Image: 3,
  Font: 4,
  Video: 5,
} as const

export type KfnHeaderValue = number | Uint8Array

/** An entry in the KFN directory. */
export interface KfnDirEntry {
  name: string
  type: number
  /** Real (decrypted) size in bytes. */
  length: number
  /** Offset relative to the end of the directory. */
  offset: number
  /** Stored size; padded to the AES block size when encrypted. */
  storedLength: number
  encrypted: boolean
}

export interface KfnEntry extends KfnDirEntry {
  /** Entry contents, decrypted if needed. */
  data: Uint8Array
}

export interface KfnMeta {
  title: string
  artist: string
  album: string
  composer: string
  /** Raw SORC value, e.g. `1,I,song.mp3`. */
  source: string
}

/** What a KFN file says about its contents, without the contents. */
export interface KfnDirectory {
  header: Map<string, KfnHeaderValue>
  meta: KfnMeta
  /** AES key from the FLID header field, or null when absent or all zero. */
  key: Uint8Array | null
  entries: KfnDirEntry[]
  /** Where the entries' contents start in the file. */
  dataStart: number
}

export interface KfnFile extends KfnDirectory {
  entries: KfnEntry[]
}

export class KfnParseError extends Error {
  override name = 'KfnParseError'
}

/** Thrown when the input ends early; callers reading a file prefix can retry with more bytes. */
export class KfnTruncatedError extends KfnParseError {
  override name = 'KfnTruncatedError'
}

const MAGIC = 'KFNB'
const ENCRYPTED_FLAG = 1

class Reader {
  private readonly view: DataView
  pos = 0

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  private need(n: number, what: string): void {
    if (this.pos + n > this.bytes.byteLength) {
      throw new KfnTruncatedError(`Unexpected end of file while reading ${what} at offset ${this.pos}`)
    }
  }

  u8(what: string): number {
    this.need(1, what)
    return this.view.getUint8(this.pos++)
  }

  u32(what: string): number {
    this.need(4, what)
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v
  }

  i32(what: string): number {
    this.need(4, what)
    const v = this.view.getInt32(this.pos, true)
    this.pos += 4
    return v
  }

  bytesOf(n: number, what: string): Uint8Array {
    this.need(n, what)
    const b = this.bytes.subarray(this.pos, this.pos + n)
    this.pos += n
    return b
  }

  ascii(n: number, what: string): string {
    return String.fromCharCode(...this.bytesOf(n, what))
  }
}

function readHeader(r: Reader): Map<string, KfnHeaderValue> {
  const header = new Map<string, KfnHeaderValue>()
  for (;;) {
    const tag = r.ascii(4, 'header tag')
    const type = r.u8(`type of header tag ${tag}`)
    if (type === 1) {
      header.set(tag, r.i32(`value of header tag ${tag}`))
    } else if (type === 2) {
      const len = r.u32(`length of header tag ${tag}`)
      header.set(tag, r.bytesOf(len, `value of header tag ${tag}`))
    } else {
      throw new KfnParseError(`Unknown type ${type} for header tag ${tag} at offset ${r.pos - 1}`)
    }
    if (tag === 'ENDH') return header
  }
}

function headerString(header: Map<string, KfnHeaderValue>, tag: string): string {
  const v = header.get(tag)
  return v instanceof Uint8Array ? decodeText(v) : ''
}

function headerKey(header: Map<string, KfnHeaderValue>): Uint8Array | null {
  const v = header.get('FLID')
  if (!(v instanceof Uint8Array) || v.length !== 16 || v.every((b) => b === 0)) return null
  return v
}

function metaOf(header: Map<string, KfnHeaderValue>): KfnMeta {
  return {
    title: headerString(header, 'TITL'),
    artist: headerString(header, 'ARTS'),
    album: headerString(header, 'ALBM'),
    composer: headerString(header, 'COMP'),
    source: headerString(header, 'SORC'),
  }
}

function readMagicAndHeader(r: Reader): Map<string, KfnHeaderValue> {
  const magic = r.bytes.byteLength >= 4 ? r.ascii(4, 'magic') : ''
  if (magic !== MAGIC) throw new KfnParseError('Not a KFN file (missing KFNB signature)')
  return readHeader(r)
}

/**
 * Parse only the KFN header (metadata tags). Works on a prefix of the file;
 * throws {@link KfnTruncatedError} if the prefix is too short.
 */
export function parseKfnHeader(input: ArrayBuffer | Uint8Array): Pick<KfnFile, 'header' | 'meta'> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const header = readMagicAndHeader(new Reader(bytes))
  return { header, meta: metaOf(header) }
}

/** Parse the header and the directory; like {@link parseKfnHeader}, a prefix of the file is enough. */
export function parseKfnDirectory(bytes: Uint8Array): KfnDirectory {
  const r = new Reader(bytes)
  const header = readMagicAndHeader(r)

  const count = r.u32('directory entry count')
  const entries: KfnDirEntry[] = []
  for (let i = 0; i < count; i++) {
    const nameLen = r.u32(`name length of entry ${i}`)
    const name = decodeText(r.bytesOf(nameLen, `name of entry ${i}`))
    const type = r.u32(`type of entry ${name}`)
    const length = r.u32(`length of entry ${name}`)
    const offset = r.u32(`offset of entry ${name}`)
    const storedLength = r.u32(`stored length of entry ${name}`)
    const encrypted = (r.u32(`flags of entry ${name}`) & ENCRYPTED_FLAG) !== 0
    entries.push({ name, type, length, offset, storedLength, encrypted })
  }
  return { header, meta: metaOf(header), key: headerKey(header), entries, dataStart: r.pos }
}

/** What is wrong with a file that ends before its list of contents does. */
export const CUT_IN_LIST = 'The file is incomplete: it ends before its list of contents does'

/** Why a file of `size` bytes is too short to hold what its list of contents says, or null if it isn't. */
export function incompleteReason(dir: KfnDirectory, size: number): string | null {
  const end = dir.entries.reduce((max, e) => Math.max(max, dir.dataStart + e.offset + e.storedLength), 0)
  return end > size ? `The file is incomplete: ${fileSize(size)} of ${fileSize(end)}` : null
}

/** The contents of an entry, or only their start, from as many of its stored bytes. */
export function entryData(entry: KfnDirEntry, stored: Uint8Array, key: Uint8Array | null): Uint8Array {
  let data = stored
  if (entry.encrypted) {
    if (!key) throw new KfnParseError(`Entry ${entry.name} is encrypted but the file has no key`)
    if (stored.byteLength % 16 !== 0) {
      throw new KfnParseError(`Encrypted entry ${entry.name} is not a multiple of the AES block size`)
    }
    data = ecb(key, { disablePadding: true }).decrypt(stored)
  }
  return data.subarray(0, entry.length)
}

/** Parse a KaraFun `.kfn` file. */
export function parseKfn(input: ArrayBuffer | Uint8Array): KfnFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let dir: KfnDirectory
  try {
    dir = parseKfnDirectory(bytes)
  } catch (e) {
    // This is the whole file, so there is nothing more to read.
    if (e instanceof KfnTruncatedError) throw new KfnParseError(CUT_IN_LIST)
    throw e
  }
  const incomplete = incompleteReason(dir, bytes.byteLength)
  if (incomplete) throw new KfnParseError(incomplete)
  const entries = dir.entries.map((e): KfnEntry => {
    const start = dir.dataStart + e.offset
    const data = entryData(e, bytes.subarray(start, start + e.storedLength), dir.key)
    if (data.byteLength < e.length) {
      throw new KfnParseError(`Entry ${e.name} is shorter than its declared length`)
    }
    return { ...e, data }
  })
  return { ...dir, entries }
}

export function findEntry<T extends KfnDirEntry>(kfn: { entries: T[] }, name: string): T | undefined {
  const lower = name.toLowerCase()
  return kfn.entries.find((e) => e.name.toLowerCase() === lower)
}
