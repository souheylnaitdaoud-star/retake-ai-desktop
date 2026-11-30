// Pont entre l'app PC et le site : expose `window.vacDesktop` (voir src/lib/desktop.ts).
// Uniquement sur le site Retake AI, jamais sur Google, Stripe, etc.
const { contextBridge, ipcRenderer } = require('electron')

const SITE_ORIGIN = 'https://valorant-ai-coach.vercel.app'

if (location.origin === SITE_ORIGIN) {
  contextBridge.exposeInMainWorld('vacDesktop', {
    version: ipcRenderer.sendSync('vac:version'),
    onGameState(cb) {
      const listener = (_e, state) => cb(state)
      ipcRenderer.on('vac:game-state', listener)
      ipcRenderer.send('vac:game-state?') // demande l'état actuel
      return () => ipcRenderer.removeListener('vac:game-state', listener)
    },
    notify(n) {
      ipcRenderer.send('vac:notify', {
        title: String(n?.title ?? '').slice(0, 120),
        body: String(n?.body ?? '').slice(0, 300),
        route: typeof n?.route === 'string' && n.route.startsWith('/app/') ? n.route : undefined,
      })
    },
  })
}
