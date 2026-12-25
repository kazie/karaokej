<script setup lang="ts">
import RemoteView from './RemoteView.vue'
import ServicesProvider from '../demo/ServicesProvider.vue'
import { createFakeBackend, DEMO_ROOM } from '../demo/fakeBackend'
import { MAIN_ROOM } from '../shared/rooms'

const busy = createFakeBackend({ queued: [3, 10, 21, 30] })
const folders = createFakeBackend({ queued: [3] })
const empty = createFakeBackend()
const noScreen = createFakeBackend({ screens: 0, queued: [5] })
const offline = createFakeBackend({ queued: [3, 10], connected: false })
const indexing = createFakeBackend({ scan: { running: true, done: 812, total: 2228 } })
</script>

<template>
  <Story title="Remote/RemoteView" :layout="{ type: 'single', iframe: true }">
    <Variant title="Search and queue">
      <div class="phone">
        <ServicesProvider :services="busy.services"><RemoteView :room="DEMO_ROOM" /></ServicesProvider>
      </div>
      <template #controls>
        <p class="note">
          Search (try “cafe”, “&amp;” or “mika &amp;”), filter by category (pick Anime, then a folder such as
          Ghibli), tap a song to queue it, then check the Queue tab. Playback buttons act on the shared queue.
        </p>
        <HstCheckbox v-model="busy.connected.value" title="Connected" />
      </template>
    </Variant>
    <Variant title="Category with subfolders">
      <div class="phone">
        <ServicesProvider :services="folders.services"
          ><RemoteView :room="DEMO_ROOM" initial-category="Anime"
        /></ServicesProvider>
      </div>
      <template #controls>
        <p class="note">
          Anime has the folders Ghibli and Shows, plus songs directly in it (“Other”). The folder row only
          shows for categories that have folders; try Pop to see it go away.
        </p>
      </template>
    </Variant>
    <Variant title="Nothing queued yet">
      <div class="phone">
        <ServicesProvider :services="empty.services"><RemoteView :room="DEMO_ROOM" /></ServicesProvider>
      </div>
    </Variant>
    <Variant title="Main room">
      <div class="phone">
        <ServicesProvider :services="empty.services"><RemoteView :room="MAIN_ROOM" /></ServicesProvider>
      </div>
    </Variant>
    <Variant title="No screen device connected">
      <div class="phone">
        <ServicesProvider :services="noScreen.services"><RemoteView :room="DEMO_ROOM" /></ServicesProvider>
      </div>
    </Variant>
    <Variant title="Reconnecting (phone woke from sleep)">
      <div class="phone">
        <ServicesProvider :services="offline.services"><RemoteView :room="DEMO_ROOM" /></ServicesProvider>
      </div>
      <template #controls>
        <HstCheckbox v-model="offline.connected.value" title="Connected" />
      </template>
    </Variant>
    <Variant title="Indexing the library">
      <div class="phone">
        <ServicesProvider :services="indexing.services"><RemoteView :room="DEMO_ROOM" /></ServicesProvider>
      </div>
    </Variant>
  </Story>
</template>

<style scoped>
.phone {
  width: 390px;
  height: 780px;
  overflow: auto;
  background: var(--bg);
  border-radius: 1.5rem;
  outline: 1px solid var(--surface-2);
}

.note {
  margin: 0 0 0.5rem;
  font-size: 0.85em;
  line-height: 1.4;
}
</style>
