// Mise à jour automatique de l'app PC (pas du site, qui se met à jour tout seul).
// L'app vérifie au démarrage puis toutes les 6 h ; la nouvelle version se télécharge
// en arrière-plan, puis s'installe en un clic sur la notification ou à la prochaine fermeture de l'app.
const { app } = require('electron')

const CHECK_EVERY_MS = 6 * 60 * 60_000

function startAutoUpdate(onReady) {
  if (!app.isPackaged) return // pas en mode développement
  if (process.windowsStore) return // version Microsoft Store : c'est le Store qui met l'app à jour
  let autoUpdater
  try {
    ({ autoUpdater } = require('electron-updater'))
  } catch {
    return
  }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // onReady(version, installNow) : installNow redémarre l'app sur la nouvelle version, sans fenêtre d'installation.
  autoUpdater.on('update-downloaded', (info) => onReady(info.version, () => autoUpdater.quitAndInstall(true, true)))
  // Pas d'internet ou serveur de mises à jour pas encore prêt : on réessaiera plus tard.
  autoUpdater.on('error', () => {})
  const check = () => autoUpdater.checkForUpdates().catch(() => {})
  check()
  setInterval(check, CHECK_EVERY_MS)
}

module.exports = { startAutoUpdate }
