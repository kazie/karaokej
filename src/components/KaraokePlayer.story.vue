<script setup lang="ts">
import { reactive, shallowRef } from 'vue'
import PlayerDemo from '../demo/PlayerDemo.vue'
import { speedLabel } from '../format'
import { nextRequest } from '../shared/session'
import { DEFAULT_SETTINGS } from '../shared/settings'
import {
  BACKGROUND_FITS,
  HIGHLIGHT_MODES,
  OUTLINE_WIDTHS,
  SEEK_STEP_MS,
  SPEED_STEPS,
  type BackgroundFit,
  type HighlightMode,
  type NewPlaybackRequest,
  type OutlineWidth,
  type PlaybackRequest,
} from '../shared/protocol'

// No songs here: Histoire deep-walks every binding on each change, so PlayerDemo loads them (see there).
const local = shallowRef<File | null>(null)
const state = reactive({
  paused: true,
  ball: true,
  autoSkip: false,
  leadInMs: DEFAULT_SETTINGS.leadInMs,
  highlight: 'wipe' as HighlightMode,
  outline: DEFAULT_SETTINGS.outline as OutlineWidth,
  backgroundFit: DEFAULT_SETTINGS.backgroundFit as BackgroundFit,
  pauseBarMs: DEFAULT_SETTINGS.pauseBarMs,
  playbackRate: 1,
  request: null as PlaybackRequest | null,
})
const highlights = HIGHLIGHT_MODES.map((m) => ({ label: m, value: m }))
const outlines = OUTLINE_WIDTHS.map((w) => ({ label: w, value: w }))
const fits = BACKGROUND_FITS.map((f) => ({ label: f, value: f }))
const speeds = SPEED_STEPS.map((s) => ({ label: speedLabel(s), value: s }))

/** Mimic the session: each request gets the next sequence number. */
function send(req: NewPlaybackRequest): void {
  state.request = nextRequest(state.request, req)
}

function onFile(event: Event): void {
  local.value = (event.target as HTMLInputElement).files?.[0] ?? null
}
</script>

<template>
  <Story title="Screen/KaraokePlayer" :layout="{ type: 'single', iframe: true }">
    <Variant title="Landscape (16:9)">
      <div class="frame landscape">
        <PlayerDemo demo="solo" v-bind="state" controls />
      </div>
      <template #controls>
        <p class="note">
          The demo has a countdown before the first line, an interlude with a progress bar, background changes
          (crossfade, cut and slide), a zoom pulse, a color change and a shaking last line.
        </p>
        <HstCheckbox v-model="state.paused" title="Paused" />
        <HstCheckbox v-model="state.ball" title="Bouncing ball" />
        <HstCheckbox v-model="state.autoSkip" title="Auto-skip long interludes" />
        <HstNumber v-model="state.leadInMs" title="Show lyrics ahead (ms, 0 = always)" :step="500" />
        <HstNumber v-model="state.pauseBarMs" title="Bar in pauses of (ms, 0 = never)" :step="500" />
        <HstButtonGroup v-model="state.highlight" title="Highlight" :options="highlights" />
        <HstButtonGroup v-model="state.outline" title="Outline" :options="outlines" />
        <HstButtonGroup v-model="state.backgroundFit" title="Background picture" :options="fits" />
        <HstSelect v-model="state.playbackRate" title="Speed" :options="speeds" />
        <HstButton @click="send({ kind: 'restart' })">Restart</HstButton>
        <HstButton @click="send({ kind: 'seekBy', deltaMs: -SEEK_STEP_MS })">−10 s</HstButton>
        <HstButton @click="send({ kind: 'seekBy', deltaMs: SEEK_STEP_MS })">+10 s</HstButton>
        <HstButton @click="send({ kind: 'skipGap' })">Skip to next verse</HstButton>
      </template>
    </Variant>
    <Variant title="Portrait phone">
      <div class="frame portrait">
        <PlayerDemo demo="solo" v-bind="state" controls />
      </div>
      <template #controls>
        <HstCheckbox v-model="state.paused" title="Paused" />
        <HstCheckbox v-model="state.ball" title="Bouncing ball" />
      </template>
    </Variant>
    <Variant title="Duet: one singer waits">
      <div class="frame landscape">
        <PlayerDemo demo="duet" v-bind="state" controls />
      </div>
      <template #controls>
        <p class="note">
          A 6 s intro, a verse for each singer, then the last line together. With a lead-in, the lyrics show
          up with the countdown, and each singer's band stays empty until shortly before their turn.
        </p>
        <HstCheckbox v-model="state.paused" title="Paused" />
        <HstNumber v-model="state.leadInMs" title="Show lyrics ahead (ms, 0 = always)" :step="500" />
        <HstButtonGroup v-model="state.highlight" title="Highlight" :options="highlights" />
        <HstButtonGroup v-model="state.outline" title="Outline" :options="outlines" />
        <HstCheckbox v-model="state.ball" title="Bouncing ball" />
        <HstButton @click="send({ kind: 'restart' })">Restart</HstButton>
      </template>
    </Variant>
    <Variant title="Group: a track per singer">
      <div class="frame landscape">
        <PlayerDemo demo="group" v-bind="state" controls />
      </div>
      <template #controls>
        <p class="note">
          Five singers with a lyrics track each, like group songs that have one per character. Only the
          singers with lines on screen get a band, labelled with their name.
        </p>
        <HstCheckbox v-model="state.paused" title="Paused" />
        <HstNumber v-model="state.leadInMs" title="Show lyrics ahead (ms, 0 = always)" :step="500" />
        <HstButtonGroup v-model="state.outline" title="Outline" :options="outlines" />
        <HstButton @click="send({ kind: 'restart' })">Restart</HstButton>
      </template>
    </Variant>
    <Variant title="Encrypted demo song">
      <div class="frame landscape">
        <PlayerDemo demo="encrypted" paused controls />
      </div>
    </Variant>
    <Variant title="Local .kfn file">
      <input type="file" accept=".kfn" @change="onFile" />
      <div v-if="local" class="frame landscape">
        <PlayerDemo :file="local" paused controls :outline="state.outline" />
      </div>
      <template #controls>
        <p class="note">
          Pick a real KaraFun file to check its colors (including transparency), outline and syllables.
        </p>
        <HstButtonGroup v-model="state.outline" title="Outline" :options="outlines" />
      </template>
    </Variant>
  </Story>
</template>

<style scoped>
.frame {
  position: relative;
  margin-top: 0.5rem;
  background: #000;
}

.landscape {
  aspect-ratio: 16 / 9;
  max-width: 60rem;
}

.portrait {
  width: 360px;
  height: 740px;
}

.note {
  margin: 0 0 0.5rem;
  font-size: 0.85em;
  line-height: 1.4;
}
</style>
