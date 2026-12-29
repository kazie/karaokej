<script setup lang="ts">
const date = __BUILD_DATE__
const commit = __COMMIT__
</script>

<template>
  <p class="build-version">Built {{ date }} · {{ commit }}</p>
</template>

<style scoped>
.build-version {
  margin: 0.6rem 0 0;
  color: var(--muted);
  font-size: 0.8em;
}
</style>
