<script setup lang="ts">
import { computed, ref, shallowRef, watch, watchEffect } from 'vue'
import { useKeyframe, type Clock } from '../composables/useKeyframe'
import { useObjectUrl } from '../composables/useObjectUrl'
import { canvasTranslate, cssTransition, latestFrame } from '../kfn/effects'
import type { KfnEntry } from '../kfn/parseKfn'
import { changeTime, pictureLayers } from '../kfn/pictureChange'
import { entryBlob, sniffMime, type Backdrop, type VideoBackground } from '../kfn/song'
import type { BackgroundFit } from '../shared/protocol'

/**
 * The song's background: timed pictures (with crossfades, tint, position and
 * zoom) and optionally a video that follows the audio clock.
 */
const props = withDefaults(
  defineProps<{
    backdrop: Backdrop
    video?: VideoBackground | null
    /** How pictures fit the screen; a video always shows whole. */
    fit?: BackgroundFit
    /** Current song position (ms). */
    clock: Clock
    playing?: boolean
    playbackRate?: number
  }>(),
  { video: null, fit: 'whole', playing: false, playbackRate: 1 },
)

/** Re-seek the video when it drifts further than this from the audio. */
const MAX_VIDEO_DRIFT_S = 0.3

// --- pictures ---------------------------------------------------------------

const imageUrls = shallowRef(new Map<KfnEntry, string>())
watchEffect((onCleanup) => {
  const urls = new Map<KfnEntry, string>()
  for (const frame of props.backdrop.image) {
    const entry = frame.value?.entry
    if (entry && !urls.has(entry)) urls.set(entry, URL.createObjectURL(entryBlob(entry)))
  }
  imageUrls.value = urls
  onCleanup(() => urls.forEach((url) => URL.revokeObjectURL(url)))
})

// Each track's keyframe now; the styles below only change at keyframes (see useKeyframe).
const color = useKeyframe(() => props.backdrop.color, props.clock)
const tint = useKeyframe(() => props.backdrop.imageColor, props.clock)
const offsetX = useKeyframe(() => props.backdrop.offsetX, props.clock)
const offsetY = useKeyframe(() => props.backdrop.offsetY, props.clock)
const depth = useKeyframe(() => props.backdrop.depth, props.clock)

const index = computed(() => {
  const time = props.clock()
  return props.backdrop.image.findLastIndex((frame) => frame.startMs <= time)
})
// Stays 1 between changes, so the layers below only change every frame during one.
const time = computed(() => changeTime(props.backdrop.image, index.value, props.clock()))
const layers = computed(() => pictureLayers(props.backdrop.image, index.value, time.value))

const pictureStyle = computed(() => {
  const scale = Math.max(0.2, 1 - 0.08 * (depth.value?.value ?? 0))
  // Offset and depth share one transform; animate it the way the most recent change asks.
  const move = latestFrame(offsetX.value, offsetY.value, depth.value)
  return {
    transform: `${canvasTranslate(offsetX.value?.value, offsetY.value?.value)} scale(${scale})`,
    transition: `${cssTransition(move, 'transform')}, ${cssTransition(tint.value, 'opacity')}`,
    opacity: tint.value?.value.opacity ?? 1,
  }
})

// --- video ------------------------------------------------------------------

const videoEl = ref<HTMLVideoElement>()
const videoEnded = ref(false)
const videoFailed = ref(false)
watch(
  () => props.video,
  () => {
    videoEnded.value = false
    videoFailed.value = false
  },
)

/** The video's blob, unless this browser can't play it (then the pictures show instead). */
const videoUrl = useObjectUrl(() => {
  const v = props.video
  if (!v || videoFailed.value) return null
  const type = sniffMime(v.entry)
  if (!document.createElement('video').canPlayType(type)) {
    console.warn(`Video background ${v.entry.name} (${type}) can't be played in this browser`)
    return null
  }
  return entryBlob(v.entry)
})

function onVideoError(): void {
  console.warn(`Video background ${props.video?.entry.name} failed to play`)
  videoFailed.value = true
}

/** Keep the video on the audio clock: follow seeks and correct drift. */
function syncVideo(): void {
  const el = videoEl.value
  const v = props.video
  if (!el || !v || !Number.isFinite(el.duration)) return
  let target = (v.seekMs + props.clock()) / 1000
  if (v.loop) target %= el.duration
  videoEnded.value = !v.loop && target >= el.duration
  // `seeking` means a correction is already under way; don't pile up seeks.
  if (!videoEnded.value && !el.seeking && Math.abs(el.currentTime - target) > MAX_VIDEO_DRIFT_S) {
    el.currentTime = target
  }
}

watch(props.clock, syncVideo)
// Play whenever the song plays and the video hasn't run out (also after seeking back into it).
watch([() => props.playing, videoEnded, videoEl], ([playing, ended, el]) => {
  if (!el) return
  if (playing && !ended) el.play().catch(() => {})
  else el.pause()
})
watch(
  [() => props.playbackRate, videoEl],
  ([rate, el]) => {
    if (el) el.playbackRate = rate
  },
  { immediate: true },
)

const showVideo = computed(() => !videoEnded.value || !!props.video?.displayLastFrame)
</script>

<template>
  <div
    class="background"
    :style="{ backgroundColor: color?.value, transition: cssTransition(color, 'background-color') }"
  >
    <div class="pictures" :class="fit" :style="pictureStyle">
      <div
        v-for="layer in layers"
        :key="layer.index"
        class="picture"
        :style="{ backgroundImage: `url(${imageUrls.get(layer.entry)})`, ...layer.style }"
      />
      <div
        v-if="tint?.value.tint"
        class="tint"
        :style="{ backgroundColor: tint.value.tint, transition: cssTransition(tint, 'background-color') }"
      />
    </div>
    <video
      v-if="videoUrl"
      v-show="showVideo"
      ref="videoEl"
      class="video"
      :src="videoUrl"
      :loop="video?.loop"
      muted
      playsinline
      preload="auto"
      @loadedmetadata="syncVideo"
      @error="onVideoError"
    />
  </div>
</template>

<style scoped>
.background {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.pictures,
.picture,
.tint,
.video {
  position: absolute;
  inset: 0;
}

.picture {
  background-position: center;
  background-size: cover;
}

/* The whole picture, over a blurred copy that fills the screen. Both are inside the layer, so transitions move them as one. */
.whole .picture {
  overflow: hidden;
}

.whole .picture::before,
.whole .picture::after {
  content: '';
  position: absolute;
  inset: 0;
  background: inherit;
}

.whole .picture::before {
  display: var(--sides, block);
  /* Reaches past the edges, where the blur fades out. */
  inset: -8cqmin;
  filter: blur(4cqmin);
}

.whole .picture::after {
  background-size: contain;
  background-repeat: no-repeat;
}

.tint {
  mix-blend-mode: multiply;
}

.video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}
</style>
