<script setup lang="ts">
import { computed, ref } from 'vue'
import BuildVersion from './BuildVersion.vue'
import SecondsField from './SecondsField.vue'
import { REACH } from '../kfn/placement'
import {
  MAX_BREAK_MS,
  MAX_LEAD_IN_MS,
  MAX_PAUSE_BAR_MS,
  MIN_PAUSE_BAR_MS,
  type BackgroundFit,
  type HighlightMode,
  type MotionMode,
  type OutlineWidth,
  type ScrollingMode,
  type SessionSettings,
  type SingersMode,
  type SungLinesMode,
  type TextWeight,
} from '../shared/protocol'
import { hasSettings, LOOKS } from '../shared/settings'

const props = defineProps<{
  settings: SessionSettings
  /** Send a change; returns false when it could not be sent. */
  update: (change: Partial<SessionSettings>) => boolean
}>()

const HIGHLIGHT_LABELS: Record<HighlightMode, string> = { wipe: 'Sliding', instant: 'Whole syllables' }
const OUTLINE_LABELS: Record<OutlineWidth, string> = {
  thin: 'Thin',
  normal: 'Normal',
  thick: 'Thick',
  extra: 'Extra thick',
}
const WEIGHT_LABELS: Record<TextWeight, string> = { song: 'Follow the song', bold: 'Always bold' }
const SCROLLING_LABELS: Record<ScrollingMode, string> = { smooth: 'Smooth', lines: 'Line by line' }
const MOTION_LABELS: Record<MotionMode, string> = { song: 'Follow the song', up: 'Always scroll up' }
const SINGERS_LABELS: Record<SingersMode, string> = {
  together: 'Together',
  overlap: 'Together, may overlap',
  apart: 'One part each',
}
const SUNG_LABELS: Record<SungLinesMode, string> = { dim: 'Fade', keep: 'Keep color' }
const LOOK_LABELS: Record<keyof typeof LOOKS, string> = {
  mafia: 'Mafia defaults',
  karaokej: 'Karaokej defaults',
}
const FIT_LABELS: Record<BackgroundFit, string> = {
  whole: 'Whole picture',
  fill: 'Fill screen',
  stretch: 'Stretch to fill',
}
/** Bumped to draw the controls afresh when a change was not sent, so they show the settings as they are. */
const redraw = ref(0)

function send(change: Partial<SessionSettings>): void {
  if (!props.update(change)) redraw.value++
}

/** One setting for `v-model`: reads it from the session, and sends changes. */
function setting<K extends keyof SessionSettings>(name: K) {
  return computed({
    get: () => props.settings[name],
    set(value: SessionSettings[K]) {
      const change: Partial<SessionSettings> = {}
      change[name] = value
      send(change)
    },
  })
}

const autoSkipInterludes = setting('autoSkipInterludes')
const leadInMs = setting('leadInMs')
const highlight = setting('highlight')
const outline = setting('outline')
const textWeight = setting('textWeight')
const scrolling = setting('scrolling')
/** Smooth scrolling can't show lyrics as early as the room asks for. */
const lateLyrics = computed(
  () => scrolling.value === 'smooth' && (leadInMs.value <= 0 || leadInMs.value > REACH * 1000),
)
const motion = setting('motion')
const singers = setting('singers')
const sungLines = setting('sungLines')
const backgroundFit = setting('backgroundFit')
const pauseBarMs = setting('pauseBarMs')
const breakMs = setting('breakMs')
const breakAfterSkip = setting('breakAfterSkip')
const showQr = setting('showQr')
</script>

<template>
  <section :key="redraw" class="settings" aria-label="Settings">
    <div class="looks" role="group" aria-label="How songs look">
      <button
        v-for="(label, name) in LOOK_LABELS"
        :key="name"
        type="button"
        class="btn-secondary"
        :aria-pressed="hasSettings(settings, LOOKS[name])"
        @click="send(LOOKS[name])"
      >
        {{ label }}
      </button>
    </div>
    <label>
      Pause between songs (0 = off)
      <SecondsField v-model="breakMs" :max-ms="MAX_BREAK_MS" />
    </label>
    <label v-if="breakMs">
      <input v-model="breakAfterSkip" type="checkbox" />
      Also pause after skipping a song
    </label>
    <label>
      <input v-model="showQr" type="checkbox" />
      Show the QR code during songs
    </label>
    <label>
      <input v-model="autoSkipInterludes" type="checkbox" />
      Auto-skip long intros and interludes
    </label>
    <label>
      Show lyrics before they are sung (0 = always)
      <SecondsField v-model="leadInMs" :max-ms="MAX_LEAD_IN_MS" :step-ms="500" />
    </label>
    <p v-if="lateLyrics" class="settings-note">
      With smooth scrolling, lines come in about 5 seconds ahead at most. Line by line can show them earlier.
    </p>
    <label>
      Show a progress bar in pauses of at least (0 = never)
      <SecondsField v-model="pauseBarMs" :min-ms="MIN_PAUSE_BAR_MS" :max-ms="MAX_PAUSE_BAR_MS" />
    </label>
    <label>
      Highlight
      <select v-model="highlight" class="input-compact">
        <option v-for="(label, mode) in HIGHLIGHT_LABELS" :key="mode" :value="mode">{{ label }}</option>
      </select>
    </label>
    <label>
      Text outline
      <select v-model="outline" class="input-compact">
        <option v-for="(label, width) in OUTLINE_LABELS" :key="width" :value="width">{{ label }}</option>
      </select>
    </label>
    <label>
      Bold text
      <select v-model="textWeight" class="input-compact">
        <option v-for="(label, weight) in WEIGHT_LABELS" :key="weight" :value="weight">{{ label }}</option>
      </select>
    </label>
    <label>
      Scrolling
      <select v-model="scrolling" class="input-compact">
        <option v-for="(label, mode) in SCROLLING_LABELS" :key="mode" :value="mode">{{ label }}</option>
      </select>
    </label>
    <label>
      Song's own motion
      <select v-model="motion" class="input-compact">
        <option v-for="(label, mode) in MOTION_LABELS" :key="mode" :value="mode">{{ label }}</option>
      </select>
    </label>
    <label>
      Several singers
      <select v-model="singers" class="input-compact">
        <option v-for="(label, mode) in SINGERS_LABELS" :key="mode" :value="mode">{{ label }}</option>
      </select>
    </label>
    <label>
      Sung lines
      <select v-model="sungLines" class="input-compact">
        <option v-for="(label, mode) in SUNG_LABELS" :key="mode" :value="mode">{{ label }}</option>
      </select>
    </label>
    <label>
      Background picture
      <select v-model="backgroundFit" class="input-compact">
        <option v-for="(label, fit) in FIT_LABELS" :key="fit" :value="fit">{{ label }}</option>
      </select>
    </label>
    <p class="settings-note">These settings apply for everyone in this room.</p>
    <BuildVersion />
  </section>
</template>

<style scoped>
.settings {
  margin: 0.25rem 1rem;
  padding: 0.7rem 0.8rem;
  border-radius: var(--radius);
  background: var(--surface);
  font-size: 0.9em;
}

.looks {
  display: flex;
  gap: 0.6rem;
  margin-bottom: 0.8rem;
}

.looks button {
  flex: 1;
  padding: 0.5rem;
}

.looks button[aria-pressed='true'] {
  box-shadow: inset 0 0 0 2px var(--accent);
}

.settings label {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  cursor: pointer;
}

.settings label + label,
.settings-note + label {
  margin-top: 0.6rem;
}

.settings input[type='checkbox'] {
  width: 1.1rem;
  height: 1.1rem;
  accent-color: var(--accent);
}

.settings select {
  margin-left: auto;
}

.settings-note {
  margin: 0.6rem 0 0;
  color: var(--muted);
  font-size: 0.9em;
}
</style>
