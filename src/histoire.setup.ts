// Histoire runs this file in its own UI and in each story preview. Only the
// previews get the app's dark page styles; the UI just needs the tokens.
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import './tokens.css'

if (location.pathname.includes('__sandbox')) {
  void import('./style.css')
}

/** Lets views navigate in stories, without leaving the story. */
export function setupVue3({ app }: { app: App }): void {
  const nowhere = { path: '/:path(.*)*', component: { render: () => null } }
  app.use(createRouter({ history: createMemoryHistory(), routes: [nowhere] }))
}
