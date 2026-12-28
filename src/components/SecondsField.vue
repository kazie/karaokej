<script setup lang="ts">
/** A number of seconds typed by hand, for a value in milliseconds. */
const props = withDefaults(
  defineProps<{ maxMs: number; /** The least above 0. */ minMs?: number; stepMs?: number }>(),
  { minMs: 0, stepMs: 1000 },
)
const model = defineModel<number>({ required: true })

/** Rounds to the step and keeps within range, showing the result; an empty field keeps the current value. */
function change(event: Event): void {
  const input = event.target as HTMLInputElement
  const typed = input.valueAsNumber * 1000
  const rounded = Math.round(typed / props.stepMs) * props.stepMs
  const ms = Number.isNaN(typed)
    ? model.value
    : Math.max(rounded > 0 ? props.minMs : 0, Math.min(props.maxMs, rounded))
  input.value = String(ms / 1000)
  if (ms !== model.value) model.value = ms
}
</script>

<template>
  <span class="seconds">
    <input
      class="input-compact"
      type="number"
      :inputmode="stepMs % 1000 ? 'decimal' : 'numeric'"
      min="0"
      :max="maxMs / 1000"
      :step="stepMs / 1000"
      :value="model / 1000"
      @change="change"
    />
    seconds
  </span>
</template>

<style scoped>
.seconds {
  flex: none;
  margin-left: auto;
}

input {
  width: 5rem;
}
</style>
