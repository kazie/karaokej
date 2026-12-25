<script setup lang="ts">
import PasswordForm from './PasswordForm.vue'
import type { RoomRefusal } from '../shared/rooms'

defineProps<{ reason: RoomRefusal }>()

/** Start over, now as a host. */
const reload = () => window.location.reload()
</script>

<template>
  <main class="refused">
    <template v-if="reason === 'password'">
      <h1>The main room needs a password</h1>
      <p>Enter this site's password, or join a room with its code instead.</p>
      <PasswordForm @done="reload" />
      <a href="/">Join with a room code</a>
    </template>
    <template v-else>
      <h1>This room doesn't exist</h1>
      <p>The code may be mistyped, or the room was removed because nobody was using it.</p>
      <a class="btn-primary" href="/">Create or join a room</a>
    </template>
  </main>
</template>

<style scoped>
.refused {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  min-height: 100dvh;
  padding: 1.5rem;
  text-align: center;
}

h1,
p {
  margin: 0;
}

p {
  max-width: 28rem;
  color: var(--muted);
}
</style>
