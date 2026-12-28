<script setup lang="ts">
import { computed } from 'vue'
import LyricsView from './LyricsView.vue'
import type { Clock } from '../composables/useValue'
import type { LyricsTrack } from '../kfn/song'
import { layOutTracks } from '../kfn/placement'
import { activeTracks, trackWindows } from '../kfn/timeline'
import type {
  HighlightMode,
  MotionMode,
  OutlineWidth,
  ScrollingMode,
  SingersMode,
  SungLinesMode,
  TextWeight,
} from '../shared/protocol'

/**
 * A song's lyric tracks, in one column for all singers or in a band each.
 * Duets keep a band per singer for the whole song; with more tracks (some
 * songs have one per character, up to 25) only the tracks with lines on
 * screen get a band.
 */
const props = withDefaults(
  defineProps<{
    tracks: LyricsTrack[]
    clock: Clock
    fontScale?: number
    /** Compact lyrics even with a single track. */
    compact?: boolean
    ball?: boolean
    /** Show a verse this long (ms) before it is sung; 0 shows the lyrics all the time. */
    leadInMs?: number
    highlight?: HighlightMode
    outline?: OutlineWidth
    textWeight?: TextWeight
    scrolling?: ScrollingMode
    motion?: MotionMode
    singers?: SingersMode
    sungLines?: SungLinesMode
  }>(),
  {
    fontScale: 0.3,
    compact: false,
    ball: false,
    leadInMs: 0,
    highlight: 'wipe',
    outline: 'normal',
    textWeight: 'song',
    scrolling: 'smooth',
    motion: 'song',
    singers: 'together',
    sungLines: 'dim',
  },
)

/** Songs with more tracks than this only show the active ones. */
const MAX_FIXED_TRACKS = 2

const layout = computed(() =>
  layOutTracks(props.tracks, {
    singers: props.singers,
    scrolling: props.scrolling,
    motion: props.motion,
    fontScale: props.fontScale,
    leadInMs: props.leadInMs,
  }),
)

const everyone = computed(() => props.tracks.map((_, i) => i))

/** Whether singers come and go: their bands, or their names over the shared column. */
const dynamic = computed(() => props.tracks.length > MAX_FIXED_TRACKS)
/** When each track is sung. */
const turns = computed(() => props.tracks.map((t) => trackWindows(t.timeline, props.leadInMs)))

/** The tracks being sung. The same array while the set is unchanged, so bands don't re-render every frame. */
const active = computed<number[]>((previous) => {
  const next = dynamic.value ? activeTracks(turns.value, props.clock(), props.leadInMs <= 0) : everyone.value
  return previous && previous.join() === next.join() ? previous : next
})

/** The parts of the screen: one with every track, or a band for each active one. */
const areas = computed(() => {
  if (!layout.value.apart) return [{ key: 'all', tracks: everyone.value, top: 0, height: 100 }]
  const height = 100 / active.value.length
  return active.value.map((i, slot) => ({ key: String(i), tracks: [i], top: slot * height, height }))
})

/** The names of the singers in `area`, in their colors. */
const captions = (area: { tracks: number[] }) =>
  props.tracks.length > 1
    ? area.tracks.filter((i) => active.value.includes(i) && props.tracks[i]!.caption)
    : []
</script>

<template>
  <TransitionGroup name="band">
    <div
      v-for="area in areas"
      :key="area.key"
      class="band"
      :style="{ top: `${area.top}%`, height: `${area.height}%` }"
    >
      <LyricsView
        v-for="i in area.tracks"
        :key="i"
        :track="tracks[i]!"
        :clock="clock"
        :layout="layout.tracks[i]!"
        :apart="layout.apart"
        :font-scale="fontScale"
        :compact="compact || layout.apart"
        :ball="ball"
        :highlight="highlight"
        :outline="outline"
        :text-weight="textWeight"
        :scrolling="scrolling"
        :motion="motion"
        :sung-lines="sungLines"
      />
      <div class="captions">
        <span
          v-for="i in captions(area)"
          :key="i"
          class="caption"
          :style="{ color: tracks[i]!.style.activeColor, '--frame': tracks[i]!.style.frameColor }"
          >{{ tracks[i]!.caption }}</span
        >
      </div>
    </div>
  </TransitionGroup>
</template>

<style scoped>
.band {
  position: absolute;
  inset-inline: 0;
  transition:
    top 0.4s ease-out,
    height 0.4s ease-out,
    opacity 0.4s;
}

.band-enter-from,
.band-leave-to {
  opacity: 0;
}

/* A leaving band no longer takes a slot; it fades where it was. */
.band-leave-active {
  position: absolute;
}

/* Who sings here, sized from the stage like the lyrics. */
.captions {
  position: absolute;
  top: 4%;
  left: 3%;
  /* Five names below each other, and more next to them: they stay above the line being sung. */
  display: grid;
  grid-template-rows: repeat(5, auto);
  grid-auto-flow: column;
  column-gap: min(3cqh, 2cqw);
}

.caption {
  font-family: Arial, sans-serif;
  font-size: min(4cqh, 3cqw);
  font-weight: bold;
  -webkit-text-stroke: 0.12em var(--frame);
  paint-order: stroke fill;
  pointer-events: none;
}
</style>
