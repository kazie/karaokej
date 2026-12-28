import {
  BACKGROUND_FITS,
  HIGHLIGHT_MODES,
  MAX_BREAK_MS,
  MAX_LEAD_IN_MS,
  MOTION_MODES,
  OUTLINE_WIDTHS,
  SCROLLING_MODES,
  SINGERS_MODES,
  TEXT_WEIGHTS,
  type SessionSettings,
} from './protocol'

export const DEFAULT_SETTINGS: SessionSettings = {
  autoSkipInterludes: false,
  leadInMs: 3000,
  highlight: 'wipe',
  outline: 'normal',
  textWeight: 'song',
  scrolling: 'smooth',
  motion: 'song',
  singers: 'together',
  backgroundFit: 'whole',
  breakMs: 0,
  breakAfterSkip: true,
  showQr: false,
}

const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)
const oneOf =
  <T>(values: readonly T[]) =>
  (v: unknown): T | undefined =>
    values.find((value) => value === v)
const msUpTo =
  (max: number) =>
  (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined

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
  backgroundFit: oneOf(BACKGROUND_FITS),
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
