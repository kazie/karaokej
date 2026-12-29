<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { HttpError } from '../api'
import BuildVersion from '../components/BuildVersion.vue'
import PasswordForm from '../components/PasswordForm.vue'
import { recallSettings } from '../rememberedSettings'
import { useServices } from '../services'
import { errorMessage } from '../shared/errors'
import { MAIN_ROOM, parseRoomCode, roomPath } from '../shared/rooms'

const { createRoom, getInfo } = useServices()
const router = useRouter()

const settings = recallSettings()
const code = ref('')
const creating = ref(false)
const problem = ref<string | null>(null)
/** The site has a password and this browser hasn't entered it yet. */
const needsPassword = ref(false)

onMounted(async () => {
  // Unreachable server: creating a room will say so.
  needsPassword.value = (await getInfo().catch(() => null))?.needsPassword ?? false
})

async function create(): Promise<void> {
  creating.value = true
  problem.value = null
  try {
    await router.push(roomPath(await createRoom({ settings })))
  } catch (e) {
    // The password can have been set or changed since this page was opened.
    if (e instanceof HttpError && e.status === 401) needsPassword.value = true
    else problem.value = `Could not create a room: ${errorMessage(e)}`
    creating.value = false
  }
}

function join(): void {
  const room = parseRoomCode(code.value)
  if (room) void router.push(roomPath(room))
  else problem.value = 'That is not a room code. It has 8 letters and digits, like ABCD-EFGH.'
}
</script>

<template>
  <main class="home">
    <h1>Karaoke<span>j</span></h1>

    <section>
      <h2>Start a party</h2>
      <p>
        Create a room with its own queue and screen. Only people with its code or QR code can join.
        <template v-if="settings">It starts with the settings from your last room.</template>
      </p>
      <PasswordForm v-if="needsPassword" @done="needsPassword = false" />
      <button v-else type="button" class="btn-primary" :disabled="creating" @click="create">
        Create a room
      </button>
    </section>

    <section>
      <h2>Join a party</h2>
      <form @submit.prevent="join">
        <input
          v-model="code"
          placeholder="ABCD-EFGH"
          class="input room-code"
          aria-label="Room code"
          autocapitalize="characters"
          autocomplete="off"
          spellcheck="false"
        />
        <button type="submit" class="btn-secondary">Join</button>
      </form>
    </section>

    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>

    <p class="main-room">
      There is also a main room, shared by everyone on this server:
      <a :href="roomPath(MAIN_ROOM, 'remote')">remote</a> or
      <a :href="roomPath(MAIN_ROOM, 'screen')">screen</a>.
    </p>
    <BuildVersion />
  </main>
</template>

<style scoped>
.home {
  max-width: 28rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}

h1 {
  margin: 0 0 1.5rem;
  font-size: 2.5rem;
  letter-spacing: -0.03em;
}

h1 span {
  color: var(--accent);
}

section {
  margin-bottom: 1rem;
  padding: 1.25rem;
  border-radius: var(--radius);
  background: var(--surface);
}

h2 {
  margin: 0 0 0.5rem;
  font-size: 1.2rem;
}

section p {
  margin: 0 0 1rem;
  color: var(--muted);
}

form {
  display: flex;
  gap: 0.5rem;
}

input {
  flex: 1;
  min-width: 0;
  text-transform: uppercase;
}

.problem {
  color: var(--warning);
}

.main-room {
  color: var(--muted);
  font-size: 0.9em;
}
</style>
