import { computed, onScopeDispose, readonly, ref } from 'vue'
import { clockTime } from '../format'

/** The current time, updated a few times a second. */
export function useNow() {
  const now = ref(Date.now())
  const timer = setInterval(() => (now.value = Date.now()), 250)
  onScopeDispose(() => clearInterval(timer))
  return readonly(now)
}

/** Time left until `endsAt` as `0:12`, or null when there is no end time. */
export function useCountdown(endsAt: () => number | null | undefined) {
  const now = useNow()
  return computed(() => {
    const end = endsAt()
    // Rounded up, so it reaches 0:00 when the time is up and not a second before.
    return end == null ? null : clockTime(Math.ceil((end - now.value) / 1000) * 1000)
  })
}
