import { createRouter, createWebHistory, START_LOCATION, type RouteLocation } from 'vue-router'
import { MAIN_ROOM, parseRoomCode, roomPath } from './shared/rooms'

const roomOf = (to: RouteLocation) => parseRoomCode(String(to.params.room))
/** Hand the view its room; the guard below has checked that the code is well formed. */
const roomProps = (to: RouteLocation) => ({ room: roomOf(to) })
const checkRoom = (to: RouteLocation) => (roomOf(to) ? true : '/')

const HomeView = () => import('./views/HomeView.vue')
const RoomView = () => import('./views/RoomView.vue')
const RemoteView = () => import('./views/RemoteView.vue')
const ScreenView = () => import('./views/ScreenView.vue')

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: HomeView },
    { path: roomPath(MAIN_ROOM, 'remote'), component: RemoteView, props: { room: MAIN_ROOM } },
    { path: roomPath(MAIN_ROOM, 'screen'), component: ScreenView, props: { room: MAIN_ROOM } },
    { path: '/r/:room', component: RoomView, props: roomProps, beforeEnter: checkRoom },
    { path: '/r/:room/remote', component: RemoteView, props: roomProps, beforeEnter: checkRoom },
    { path: '/r/:room/screen', component: ScreenView, props: roomProps, beforeEnter: checkRoom },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

// After an upgrade, a page that was left open can't load the old version's other pages any more.
// Go there with a full page load, which gets the new version. Not for the first page, where that
// could repeat forever.
router.onError((_error, to, from) => {
  if (from !== START_LOCATION) window.location.assign(to.fullPath)
})
