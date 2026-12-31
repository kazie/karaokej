<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import AddSongDialog from '../components/AddSongDialog.vue'
import BreakBar from '../components/BreakBar.vue'
import ChipFilter from '../components/ChipFilter.vue'
import NowPlayingBar from '../components/NowPlayingBar.vue'
import QueueList from '../components/QueueList.vue'
import RoomRefused from '../components/RoomRefused.vue'
import SettingsPanel from '../components/SettingsPanel.vue'
import SongList from '../components/SongList.vue'
import { rememberSettingsChanges } from '../rememberedSettings'
import { useServices } from '../services'
import type { CategoryCount, ClientCommand, SessionSettings, Song } from '../shared/protocol'
import { formatRoomCode, MAIN_ROOM, roomPath, type RoomCode } from '../shared/rooms'

const props = defineProps<{
  room: RoomCode
  /** Category chip selected at first (`''` = the library root); all categories when omitted. */
  initialCategory?: string
}>()

const { connect, searchSongs, getCategories } = useServices()
const { state, connected, connections, error, refused, send, reconnectNow } = connect('remote', props.room)

const tab = ref<'search' | 'queue'>('search')
const query = ref('')
/** `null` = all categories; `''` = songs in the library root. */
const category = ref<string | null>(props.initialCategory ?? null)
const categories = shallowRef<CategoryCount[]>([])
/** Within `category`: `null` = the whole folder; `''` = songs directly in it. */
const subcategory = ref<string | null>(null)
const categoryOptions = computed(() => categories.value.map((c) => ({ value: c.category, count: c.count })))
/** The selected category's subfolders; empty when it has none (or no category is selected). */
const subcategoryOptions = computed(() =>
  (categories.value.find((c) => c.category === category.value)?.subcategories ?? []).map((s) => ({
    value: s.subcategory,
    count: s.count,
  })),
)
const songs = shallowRef<Song[]>([])
const total = ref(0)
const loading = ref(false)
/** The last request for songs failed. The list asks for no more until another one is made. */
const failed = ref(false)
const selected = shallowRef<Song | null>(null)
const toast = ref<string | null>(null)
const showSettings = ref(false)

const hasMore = computed(() => songs.value.length < total.value)
/** The song a pause between songs leads up to. */
const afterBreak = computed(() => (state.value?.status === 'break' ? state.value.queue[0] : undefined))
const queueCount = computed(() => state.value?.queue.length ?? 0)

let controller: AbortController | undefined
/** Set while a typed search waits to start; the songs on screen are still those of the old one. */
let debounce: ReturnType<typeof setTimeout> | undefined

async function load(reset: boolean): Promise<void> {
  if (!reset && (loading.value || debounce !== undefined || !hasMore.value)) return
  controller?.abort()
  const current = (controller = new AbortController())
  loading.value = true
  failed.value = false
  const connection = connections.value
  try {
    const page = await searchSongs(
      props.room,
      {
        q: query.value,
        category: category.value,
        subcategory: subcategory.value,
        offset: reset ? 0 : songs.value.length,
      },
      current.signal,
    )
    songs.value = reset ? page.songs : [...songs.value, ...page.songs]
    total.value = page.total
  } catch {
    // Aborted for a newer search: how this one ended says nothing.
    if (controller !== current) return
    failed.value = true
    // The songs of an older search must not stay, or the next page of this one would follow them.
    if (reset) {
      songs.value = []
      total.value = 0
    }
  } finally {
    // A newer search may have replaced this one; it owns the loading flag now.
    if (controller === current) loading.value = false
  }
  // The connection opened again while this request was on its way, so no later opening will retry it.
  if (failed.value && connections.value !== connection) retry()
}

/** Makes the request that failed again: a new search left no songs, a next page did. */
function retry(): void {
  void load(!songs.value.length)
}

// A connection that opens again is a good time to try again.
watch(connections, () => {
  if (failed.value) retry()
})

watch(query, () => {
  clearTimeout(debounce)
  debounce = setTimeout(() => {
    debounce = undefined
    void load(true)
  }, 250)
})
// Both change together when picking a category, and load once.
watch([category, subcategory], () => load(true))

function pickCategory(value: string | null): void {
  category.value = value
  subcategory.value = null
}

/**
 * Reload the category chips. A rescan can remove the chosen category or
 * folder; the choice is then dropped rather than filtering on a chip that is
 * gone. Returns whether it was dropped (which reloads the songs).
 */
async function refreshCategories(): Promise<boolean> {
  const next = await getCategories(props.room).catch(() => null)
  if (!next) return false
  categories.value = next
  const chosen = next.find((c) => c.category === category.value)
  if (category.value !== null && !chosen) {
    pickCategory(null)
    return true
  }
  if (subcategory.value !== null && !chosen?.subcategories.some((s) => s.subcategory === subcategory.value)) {
    subcategory.value = null
    return true
  }
  return false
}

onMounted(() => {
  load(true)
  void refreshCategories()
})

// Refresh the catalog when an index scan finishes.
watch(
  () => state.value?.scan.lastFinishedAt,
  (finished, previous) => {
    // `previous` is undefined until the first state arrives, and null before any scan finished.
    if (finished && previous !== undefined && finished !== previous) {
      void refreshCategories().then((dropped) => {
        if (!dropped) void load(true)
      })
    }
  },
)

watch(error, (message) => {
  if (message) showToast(message)
  error.value = null
})

let toastTimer: ReturnType<typeof setTimeout> | undefined
function showToast(message: string): void {
  toast.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), 2500)
}

/** Commands are never queued: a pause or skip replayed later could hit the wrong song. */
function command(cmd: ClientCommand): boolean {
  if (send(cmd)) return true
  showToast('Reconnecting… try again in a moment')
  reconnectNow()
  return false
}

/** Whether this device has changed settings: guests who only add songs don't take over the room's. */
let changedSettings = false
rememberSettingsChanges(state, () => changedSettings)

function changeSettings(settings: Partial<SessionSettings>): boolean {
  if (!command({ type: 'updateSettings', settings })) return false
  changedSettings = true
  return true
}

function addSelected(singer: string, ball: boolean): void {
  if (!selected.value) return
  // On failure the dialog stays open so the user can retry once reconnected.
  if (!command({ type: 'enqueue', songId: selected.value.id, singer: singer || undefined, ball })) return
  showToast(`Added “${selected.value.title}”`)
  selected.value = null
}
</script>

<template>
  <RoomRefused v-if="refused" :reason="refused" />
  <div v-else class="remote">
    <header class="header">
      <h1>Karaoke<span>j</span></h1>
      <span class="header-right">
        <span v-if="room !== MAIN_ROOM" class="room-code" title="Room code">{{ formatRoomCode(room) }}</span>
        <button
          type="button"
          class="settings-toggle"
          :aria-expanded="showSettings"
          aria-label="Settings"
          @click="showSettings = !showSettings"
        >
          ⚙
        </button>
        <span class="conn" :class="{ on: connected }" :title="connected ? 'Connected' : 'Reconnecting…'" />
      </span>
    </header>
    <SettingsPanel v-if="showSettings && state" :settings="state.settings" :update="changeSettings" />

    <p v-if="room === MAIN_ROOM" class="banner">
      This is the main room, shared by everyone. <a href="/">Create your own room</a> for a private queue.
    </p>
    <p v-if="state && !connected" class="banner warning" role="status">Reconnecting to the karaoke server…</p>
    <p v-if="state && state.screens === 0" class="banner warning">
      No karaoke screen is connected. Open <strong>{{ roomPath(room, 'screen') }}</strong> on the TV or
      computer.
    </p>
    <p v-if="state?.scan.running" class="banner">
      Indexing library… {{ state.scan.done }} / {{ state.scan.total || '?' }}
    </p>
    <p v-if="state?.lastError" class="banner warning">{{ state.lastError }}</p>

    <nav class="tabs" role="tablist">
      <button type="button" role="tab" :aria-selected="tab === 'search'" @click="tab = 'search'">
        Songs
      </button>
      <button type="button" role="tab" :aria-selected="tab === 'queue'" @click="tab = 'queue'">
        Queue <span v-if="queueCount" class="badge">{{ queueCount }}</span>
      </button>
    </nav>

    <main class="content">
      <section v-show="tab === 'search'" class="search">
        <input
          v-model="query"
          type="search"
          class="input query"
          placeholder="Search title, artist, album…"
          aria-label="Search songs"
          enterkeyhint="search"
        />
        <ChipFilter
          :model-value="category"
          label="Category"
          prev-label="Previous categories"
          next-label="Next categories"
          :options="categoryOptions"
          @update:model-value="pickCategory"
        />
        <ChipFilter
          v-if="subcategoryOptions.length"
          v-model="subcategory"
          class="subfolders"
          compact
          :label="`Folders in ${category}`"
          prev-label="Previous folders"
          next-label="Next folders"
          :options="subcategoryOptions"
        />
        <!-- "0 songs" means that nothing matched, not that a search failed or is still on its way. -->
        <p v-if="songs.length || (!failed && !loading)" class="total">{{ total }} songs</p>
        <SongList
          :songs="songs"
          :loading="loading"
          :has-more="hasMore"
          :failed="failed"
          @select="selected = $event"
          @load-more="failed || load(false)"
          @retry="retry"
        />
      </section>

      <section v-show="tab === 'queue'">
        <QueueList
          :queue="state?.queue ?? []"
          @move="(itemId, toIndex) => command({ type: 'move', itemId, toIndex })"
          @remove="(itemId) => command({ type: 'remove', itemId })"
          @play-now="(itemId) => command({ type: 'playNow', itemId })"
          @ball="(itemId, enabled) => command({ type: 'setBall', itemId, enabled })"
        />
      </section>
    </main>

    <footer class="footer">
      <Transition name="fade">
        <p v-if="toast" class="toast" role="status">{{ toast }}</p>
      </Transition>
      <BreakBar
        v-if="state && afterBreak"
        :next="afterBreak"
        :ends-at="state.breakEndsAt"
        @hold="command({ type: 'holdBreak' })"
        @start="command({ type: 'resume' })"
      />
      <NowPlayingBar
        v-else-if="state"
        :state="state"
        @pause="command({ type: 'pause' })"
        @resume="command({ type: 'resume' })"
        @restart="command({ type: 'restart' })"
        @skip="command({ type: 'skip' })"
        @seek="(deltaMs) => command({ type: 'seekBy', deltaMs })"
        @speed="(rate) => command({ type: 'setSpeed', rate })"
        @ball="(enabled) => state?.current && command({ type: 'setBall', itemId: state.current.id, enabled })"
        @skip-interlude="command({ type: 'skipInterlude' })"
      />
    </footer>

    <AddSongDialog :song="selected" @add="addSelected" @close="selected = null" />
  </div>
</template>

<style scoped>
.remote {
  --fade-duration: 0.2s;
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
  max-width: 40rem;
  margin: 0 auto;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(0.75rem + env(safe-area-inset-top, 0px)) 1rem 0.5rem;
}

h1 {
  margin: 0;
  font-size: 1.5rem;
  letter-spacing: -0.02em;
}

h1 span {
  color: var(--accent);
}

.header-right {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.room-code {
  color: var(--muted);
}

.settings-toggle {
  border: none;
  background: none;
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
}

.settings-toggle[aria-expanded='true'] {
  opacity: 1;
  color: var(--accent);
}

.conn {
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 50%;
  background: var(--danger);
}

.conn.on {
  background: var(--accent);
}

.banner {
  margin: 0.25rem 1rem;
  padding: 0.6rem 0.8rem;
  border-radius: var(--radius);
  background: var(--surface);
  font-size: 0.9em;
}

.banner.warning {
  color: var(--warning);
}

.tabs {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  background: var(--bg);
}

.tabs button {
  flex: 1;
  padding: 0.6rem;
  border: none;
  border-radius: var(--radius);
  background: var(--surface);
  cursor: pointer;
  font-weight: 600;
}

.tabs button[aria-selected='true'] {
  background: var(--accent);
  color: var(--accent-text);
}

.badge {
  display: inline-block;
  min-width: 1.4em;
  padding: 0 0.35em;
  border-radius: 1em;
  background: var(--bg);
  color: var(--text);
  font-size: 0.8em;
}

.content {
  flex: 1;
  padding: 0.25rem 1rem 1rem;
}

.query {
  width: 100%;
  padding: 0.75rem 0.9rem;
  border-radius: var(--radius);
  background: var(--surface);
}

/* The folder row sits close under the category row it narrows down. */
.subfolders {
  margin-top: -0.35rem;
}

.total {
  margin: 0.4rem 0;
  color: var(--muted);
  font-size: 0.85em;
}

.footer {
  position: sticky;
  bottom: 0;
}

.toast {
  position: absolute;
  bottom: calc(100% + 0.5rem);
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  padding: 0.55rem 0.9rem;
  border-radius: 999px;
  background: var(--text);
  color: var(--bg);
  font-size: 0.9em;
  white-space: nowrap;
  max-width: calc(100vw - 2rem);
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
