import { ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { useKeyframe } from '../src/composables/useKeyframe'

describe('useKeyframe', () => {
  const frames = [
    { startMs: 0, value: 'a', transitionMs: 0, easing: 'linear' },
    { startMs: 1000, value: 'b', transitionMs: 500, easing: 'linear' },
  ]

  it('gives the same keyframe until the next one starts', () => {
    const time = ref(1010)
    const frame = useKeyframe(
      () => frames,
      () => time.value,
    )
    const first = frame.value
    expect(first).toMatchObject({ value: 'b', lateMs: 10 })
    time.value = 1400
    expect(frame.value).toBe(first)
  })

  it('knows how late a seek came into a keyframe', () => {
    const time = ref(0)
    const frame = useKeyframe(
      () => frames,
      () => time.value,
    )
    expect(frame.value).toMatchObject({ value: 'a', lateMs: 0 })
    time.value = 61_000
    expect(frame.value).toMatchObject({ value: 'b', lateMs: 60_000 })
  })
})
