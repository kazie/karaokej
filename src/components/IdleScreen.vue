<script setup lang="ts">
import { computed } from 'vue'
import QrCode from './QrCode.vue'
import { useCountdown } from '../composables/useNow'
import { LIBRARY_WAIT_MESSAGE, queuedDetails } from '../format'
import type { QueueItem, ScanStatus } from '../shared/protocol'
import { formatRoomCode, MAIN_ROOM, type RoomCode } from '../shared/rooms'

const props = defineProps<{
  url: string
  room: RoomCode
  /** Where people can create a room of their own. */
  homeUrl: string
  queue: QueueItem[]
  scan?: ScanStatus | null
  loading?: string | null
  /** The song whose turn it is waits for the song library. */
  waiting?: boolean
  /** During a break: when the first song in the queue starts, or null while on hold. */
  breakEndsAt?: number | null
}>()

const afterBreak = computed(() => (props.breakEndsAt === undefined ? undefined : props.queue[0]))
/** The song after the break is shown large, not in the list. */
const upNext = computed(() => (afterBreak.value ? props.queue.slice(1) : props.queue))
const countdown = useCountdown(() => props.breakEndsAt)
</script>

<template>
  <div class="idle">
    <div class="qr-card">
      <QrCode :value="url" />
    </div>
    <div class="text">
      <h1>Karaoke<span>j</span></h1>
      <p v-if="waiting" class="lead">{{ LIBRARY_WAIT_MESSAGE }}</p>
      <p v-else-if="loading" class="lead">
        Loading <strong>{{ loading }}</strong>…
      </p>
      <div v-else-if="afterBreak" class="break">
        <p class="status">
          {{ countdown ? `Next song in ${countdown}` : 'On hold: press Start on a phone' }}
        </p>
        <p class="lead">{{ afterBreak.song.title }}</p>
        <p>{{ queuedDetails(afterBreak.song, afterBreak.singer) }}</p>
      </div>
      <p v-else class="lead">Scan the code to pick a song</p>
      <p class="url">{{ url }}</p>
      <p v-if="room === MAIN_ROOM" class="room">
        This is the main room, shared by everyone. For your own party, create a room at
        <strong>{{ homeUrl }}</strong>
      </p>
      <p v-else class="room">
        Room code <strong class="room-code">{{ formatRoomCode(room) }}</strong>
      </p>
      <p v-if="scan?.running" class="scan">Indexing library… {{ scan.done }} / {{ scan.total || '?' }}</p>
      <section v-if="upNext.length" class="next">
        <h2>{{ afterBreak ? 'After that' : 'Up next' }}</h2>
        <ol>
          <li v-for="item in upNext.slice(0, 5)" :key="item.id">
            <span class="title">{{ item.song.title }}</span>
            <span class="meta">{{ queuedDetails(item.song, item.singer) }}</span>
          </li>
        </ol>
        <p v-if="upNext.length > 5" class="more">+ {{ upNext.length - 5 }} more</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.idle {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: clamp(1.5rem, 5vmin, 5rem);
  padding: clamp(1rem, 5vmin, 4rem);
  background:
    radial-gradient(ellipse at top left, #2a3553, transparent 60%),
    radial-gradient(ellipse at bottom right, #4a2350, transparent 60%), var(--bg);
  overflow: hidden;
}

.qr-card {
  flex: none;
  width: min(60vh, 42vw);
  padding: clamp(0.5rem, 1.5vmin, 1.25rem);
  border-radius: calc(var(--radius) * 1.5);
  background: #fff;
  color: #1b2036;
  box-shadow: 0 1rem 3rem rgb(0 0 0 / 0.45);
}

.text {
  min-width: 0;
  max-width: 40rem;
}

h1 {
  margin: 0;
  font-size: clamp(2rem, 8vmin, 6rem);
  letter-spacing: -0.03em;
  line-height: 1;
}

h1 span {
  color: var(--accent);
}

.lead {
  margin: 0.5em 0 0.25em;
  font-size: clamp(1.1rem, 4vmin, 2.6rem);
  font-weight: 600;
}

.break {
  margin: 1em 0;
  font-size: clamp(1.1rem, 3.2vmin, 2.2rem);
}

.break p {
  margin: 0;
}

.break .lead {
  font-size: 1.6em;
}

.status {
  color: var(--accent);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.url {
  margin: 0;
  font-size: clamp(0.9rem, 2.2vmin, 1.4rem);
  color: var(--muted);
  word-break: break-all;
}

.room {
  margin: 0.75em 0 0;
  font-size: clamp(0.9rem, 2.2vmin, 1.4rem);
  color: var(--muted);
}

.room strong {
  color: var(--text);
}

.room .room-code {
  font-size: 1.6em;
}

.scan {
  color: var(--warning);
  font-size: clamp(0.8rem, 2vmin, 1.2rem);
}

.next {
  margin-top: clamp(1rem, 4vmin, 3rem);
}

h2 {
  margin: 0 0 0.4em;
  font-size: clamp(0.9rem, 2.4vmin, 1.5rem);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--accent);
}

ol {
  margin: 0;
  padding-left: 1.4em;
  font-size: clamp(0.9rem, 2.6vmin, 1.7rem);
}

li + li {
  margin-top: 0.35em;
}

.title {
  font-weight: 600;
}

.meta {
  display: block;
  font-size: 0.75em;
  color: var(--muted);
}

.more {
  color: var(--muted);
  font-size: clamp(0.8rem, 2vmin, 1.2rem);
}

@media (orientation: portrait) {
  .idle {
    flex-direction: column;
    text-align: center;
  }

  .qr-card {
    width: min(70vw, 45vh);
  }

  ol {
    display: inline-block;
    text-align: left;
  }
}
</style>
