<script setup lang="ts">
import { useCountdown } from '../composables/useNow'
import { queuedDetails } from '../format'
import type { QueueItem } from '../shared/protocol'

const props = defineProps<{
  next: QueueItem
  /** When the next song starts; null while on hold. */
  endsAt: number | null
}>()
const emit = defineEmits<{ hold: []; start: [] }>()

const countdown = useCountdown(() => props.endsAt)
</script>

<template>
  <section class="bar" aria-label="Pause between songs">
    <div class="info">
      <span class="status">{{ countdown ? `Next song in ${countdown}` : 'On hold' }}</span>
      <span class="title">{{ next.song.title }}</span>
      <span class="meta">{{ queuedDetails(next.song, next.singer) }}</span>
    </div>
    <button v-if="countdown" type="button" class="btn-secondary" @click="emit('hold')">Hold</button>
    <button type="button" class="btn-primary" @click="emit('start')">Start now</button>
  </section>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem 1rem calc(0.75rem + env(safe-area-inset-bottom, 0px));
  background: var(--surface);
  border-top: 1px solid var(--surface-2);
}

.info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.status {
  color: var(--accent);
  font-size: 0.85em;
  font-variant-numeric: tabular-nums;
}

.title,
.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title {
  font-weight: 600;
}

.meta {
  font-size: 0.8em;
  color: var(--muted);
}

button {
  flex: none;
}
</style>
