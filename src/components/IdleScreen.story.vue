<script setup lang="ts">
import IdleScreen from './IdleScreen.vue'
import { DEMO_ROOM } from '../demo/fakeBackend'
import type { QueueItem, ScanStatus } from '../shared/protocol'
import { MAIN_ROOM, roomPath } from '../shared/rooms'

const song = (id: string, title: string, artist: string) => ({
  id,
  title,
  artist,
  album: '',
  category: 'Demo',
  subcategory: '',
  path: '',
})
const queue: QueueItem[] = [
  { id: '1', song: song('a', 'First Song', 'Some Artist'), singer: 'Alex', addedAt: 0, ball: true },
  { id: '2', song: song('b', 'Second Song', 'Another Artist'), addedAt: 0, ball: true },
  { id: '3', song: song('c', 'Third Song', 'Band'), singer: 'Sam', addedAt: 0, ball: true },
]
const scan: ScanStatus = {
  running: true,
  done: 812,
  total: 2228,
  songCount: 812,
  lastFinishedAt: null,
  lastError: null,
}
const homeUrl = 'http://karaokej.local:3000'
const room = { room: DEMO_ROOM, homeUrl, url: homeUrl + roomPath(DEMO_ROOM, 'remote') }
const mainRoom = { room: MAIN_ROOM, homeUrl, url: homeUrl + roomPath(MAIN_ROOM, 'remote') }
</script>

<template>
  <Story title="Screen/IdleScreen" :layout="{ type: 'single', iframe: true }">
    <Variant title="Empty">
      <div class="frame"><IdleScreen v-bind="room" :queue="[]" /></div>
    </Variant>
    <Variant title="Main room">
      <div class="frame"><IdleScreen v-bind="mainRoom" :queue="[]" /></div>
    </Variant>
    <Variant title="With queue">
      <div class="frame"><IdleScreen v-bind="room" :queue="queue" /></div>
    </Variant>
    <Variant title="Waiting for the library">
      <div class="frame"><IdleScreen v-bind="room" :queue="queue" loading="First Song" waiting /></div>
    </Variant>
    <Variant title="Indexing and loading">
      <div class="frame"><IdleScreen v-bind="room" :queue="queue" :scan="scan" loading="First Song" /></div>
    </Variant>
  </Story>
</template>

<style scoped>
.frame {
  position: relative;
  height: 100vh;
}
</style>
