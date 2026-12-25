import { watch, type Ref } from 'vue'
import type { SessionSettings, SessionState } from './shared/protocol'
import { parseSettings } from './shared/settings'

const KEY = 'karaokej.settings'

/** Keep a room's settings in this browser, for the next room created here. */
function remember(settings: SessionSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    /* Storage is full or blocked: the next room starts with the defaults. */
  }
}

/**
 * Remember the room's settings whenever they change while `when` allows it.
 * Only changes, as confirmed by the server: just opening a room must not
 * replace what this device remembers.
 */
export function rememberSettingsChanges(
  state: Readonly<Ref<SessionState | null>>,
  when: () => boolean = () => true,
): void {
  watch(
    () => state.value && JSON.stringify(state.value.settings),
    (_, before) => {
      if (before && state.value && when()) remember(state.value.settings)
    },
  )
}

/** The settings remembered in this browser, if any. */
export function recallSettings(): SessionSettings | undefined {
  try {
    const text = localStorage.getItem(KEY)
    return text === null ? undefined : parseSettings(JSON.parse(text))
  } catch {
    return undefined
  }
}
