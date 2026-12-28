import {
  BACKGROUND_FITS,
  HIGHLIGHT_MODES,
  MAX_BREAK_MS,
  MAX_LEAD_IN_MS,
  MAX_PAUSE_BAR_MS,
  MIN_PAUSE_BAR_MS,
  MOTION_MODES,
  OUTLINE_WIDTHS,
  SCROLLING_MODES,
  SINGERS_MODES,
  SUNG_LINES_MODES,
  TEXT_WEIGHTS,
  type Look,
  type SessionSettings,
} from './protocol'

/**
 * Looks that a room can switch to in one go. "Mafia" is close to KaraFun, for
 * those who are used to that; "Karaokej" is how new rooms look.
 */
export const LOOKS = {
  mafia: {
    leadInMs: 0,
    highlight: 'instant',
    outline: 'normal',
    textWeight: 'song',
    scrolling: 'smooth',
    motion: 'song',
    singers: 'overlap',
    sungLines: 'keep',
    backgroundFit: 'stretch',
    pauseBarMs: 10_000,
  },
  karaokej: {
    leadInMs: 3000,
    highlight: 'wipe',
    outline: 'normal',
    textWeight: 'song',
    scrolling: 'smooth',
    motion: 'song',
    singers: 'together',
    sungLines: 'dim',
    backgroundFit: 'whole',
    pauseBarMs: 6000,
  },
} satisfies Record<string, Look>

export const DEFAULT_SETTINGS: SessionSettings = {
  ...LOOKS.karaokej,
  autoSkipInterludes: false,
  breakMs: 0,
  breakAfterSkip: true,
  showQr: false,
}

const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)
const oneOf =
  <T>(values: readonly T[]) =>
  (v: unknown): T | undefined =>
    values.find((value) => value === v)
/** Milliseconds up to `max`: 0, or at least `min`. */
const msUpTo =
  (max: number, min = 0) =>
  (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) && (v === 0 || v >= min) && v <= max ? v : undefined

/** Reads each setting from untrusted data; `undefined` means the value is invalid. */
const FIELDS: { [K in keyof SessionSettings]: (v: unknown) => SessionSettings[K] | undefined } = {
  autoSkipInterludes: bool,
  leadInMs: msUpTo(MAX_LEAD_IN_MS),
  highlight: oneOf(HIGHLIGHT_MODES),
  outline: oneOf(OUTLINE_WIDTHS),
  textWeight: oneOf(TEXT_WEIGHTS),
  scrolling: oneOf(SCROLLING_MODES),
  motion: oneOf(MOTION_MODES),
  singers: oneOf(SINGERS_MODES),
  sungLines: oneOf(SUNG_LINES_MODES),
  backgroundFit: oneOf(BACKGROUND_FITS),
  pauseBarMs: msUpTo(MAX_PAUSE_BAR_MS, MIN_PAUSE_BAR_MS),
  breakMs: msUpTo(MAX_BREAK_MS),
  breakAfterSkip: bool,
  showQr: bool,
}

const isSettingName = (name: string): name is keyof SessionSettings => Object.hasOwn(FIELDS, name)

/** Splits untrusted data into usable settings and the names of the ones that are unknown or invalid. */
export function readSettings(raw: unknown): { valid: Partial<SessionSettings>; invalid: string[] } {
  const valid: Partial<SessionSettings> = {}
  const invalid: string[] = []
  const read = <K extends keyof SessionSettings>(name: K, v: unknown) => {
    const value = FIELDS[name](v)
    if (value === undefined) invalid.push(name)
    else valid[name] = value
  }
  if (typeof raw !== 'object' || raw === null) return { valid, invalid: ['settings'] }
  for (const [name, v] of Object.entries(raw)) {
    if (isSettingName(name)) read(name, v)
    else invalid.push(name)
  }
  return { valid, invalid }
}

/** Stored settings over the defaults; unknown names and invalid values are ignored. */
export const parseSettings = (stored: unknown): SessionSettings => ({
  ...DEFAULT_SETTINGS,
  ...readSettings(stored).valid,
})

/** Whether the settings already have all of these values. */
export const hasSettings = (settings: SessionSettings, wanted: Partial<SessionSettings>): boolean =>
  (Object.keys(wanted) as (keyof SessionSettings)[]).every((name) => settings[name] === wanted[name])
