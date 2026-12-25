<script setup lang="ts">
import { formatRoomCode, roomPath, type RoomCode } from '../shared/rooms'

defineProps<{ room: RoomCode }>()
</script>

<template>
  <main class="room">
    <p class="label">Room code</p>
    <h1 class="room-code">{{ formatRoomCode(room) }}</h1>
    <p>What is this device?</p>
    <a class="btn-primary" :href="roomPath(room, 'screen')">The karaoke screen (shows lyrics, plays sound)</a>
    <a class="btn-secondary" :href="roomPath(room, 'remote')">A remote (picks songs)</a>
    <p class="hint">
      The screen shows a QR code that others can scan to join. To set up the screen on another device, open
      this site there and enter the room code.
    </p>
  </main>
</template>

<style scoped>
.room {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  max-width: 28rem;
  margin: 0 auto;
  padding: 2rem 1rem;
  text-align: center;
}

.label,
.hint {
  color: var(--muted);
}

p,
h1 {
  margin: 0;
}

h1 {
  font-size: 2.5rem;
}

.hint {
  font-size: 0.9em;
}
</style>
