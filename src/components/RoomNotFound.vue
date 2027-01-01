<template>
  <main class="not-found">
    <h1>This room doesn't exist</h1>
    <p>The code may be mistyped, or the room was removed because nobody was using it.</p>
    <a class="btn-primary" href="/">Create or join a room</a>
  </main>
</template>

<style scoped>
.not-found {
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
