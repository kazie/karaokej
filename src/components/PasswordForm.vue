<script setup lang="ts">
import { ref } from 'vue'
import { useServices } from '../services'
import { errorMessage } from '../shared/errors'

/** Asks for the site password; `done` once it was right (the browser then remembers it). */
const emit = defineEmits<{ done: [] }>()
const { login } = useServices()

const password = ref('')
const busy = ref(false)
const problem = ref<string | null>(null)

async function submit(): Promise<void> {
  busy.value = true
  problem.value = null
  try {
    if (await login(password.value)) emit('done')
    else problem.value = 'Wrong password.'
  } catch (e) {
    problem.value = `Could not check the password: ${errorMessage(e)}`
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form @submit.prevent="submit">
    <input
      v-model="password"
      class="input"
      type="password"
      placeholder="Site password"
      aria-label="Site password"
      autocomplete="current-password"
      required
    />
    <button type="submit" class="btn-primary" :disabled="busy">Continue</button>
    <p v-if="problem" role="alert">{{ problem }}</p>
  </form>
</template>

<style scoped>
form {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

input {
  flex: 1;
  min-width: 0;
}

p {
  flex-basis: 100%;
  margin: 0;
  color: var(--warning);
}
</style>
