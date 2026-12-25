<template>
  <!-- A view belongs to one room: another room gets a fresh view and connection. -->
  <RouterView :key="$route.path" />
</template>
