<script setup lang="ts">
import HomeView from './HomeView.vue'
import RoomView from './RoomView.vue'
import RoomNotFound from '../components/RoomNotFound.vue'
import ServicesProvider from '../demo/ServicesProvider.vue'
import { createFakeBackend, DEMO_ROOM } from '../demo/fakeBackend'

const { services } = createFakeBackend()
const locked = createFakeBackend({ password: 'demo' })
</script>

<template>
  <Story title="Home/HomeView" :layout="{ type: 'single', iframe: true }">
    <Variant title="Create or join">
      <ServicesProvider :services="services"><HomeView /></ServicesProvider>
    </Variant>
    <Variant title="Site with a password (it is “demo”)">
      <ServicesProvider :services="locked.services"><HomeView /></ServicesProvider>
    </Variant>
    <Variant title="Room created">
      <RoomView :room="DEMO_ROOM" />
    </Variant>
    <Variant title="Room doesn't exist">
      <RoomNotFound />
    </Variant>
  </Story>
</template>
