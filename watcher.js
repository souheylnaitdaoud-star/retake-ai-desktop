// Surveille si Valorant tourne, en lisant simplement la liste des programmes ouverts
// (même chose que le Gestionnaire des tâches). On ne touche jamais au jeu lui-même.
const { execFile } = require('child_process')

const GAME_EXE = 'VALORANT-Win64-Shipping.exe'
const CHECK_EVERY_MS = 20_000

function isGameRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${GAME_EXE}`, '/NH', '/FO', 'CSV'], { windowsHide: true }, (err, stdout) => {
      resolve(!err && stdout.toLowerCase().includes(GAME_EXE.toLowerCase()))
    })
  })
}

/**
 * Appelle onChange(running, sessionMs) à chaque lancement (running = true)
 * ou fermeture (running = false, avec la durée de la session) de Valorant.
 */
function watchValorant(onChange) {
  let startedAt = null
  const tick = async () => {
    const running = await isGameRunning()
    if (running && startedAt === null) {
      startedAt = Date.now()
      onChange(true, 0)
    } else if (!running && startedAt !== null) {
      const duration = Date.now() - startedAt
      startedAt = null
      onChange(false, duration)
    }
  }
  tick()
  const timer = setInterval(tick, CHECK_EVERY_MS)
  return {
    stop: () => clearInterval(timer),
    isRunning: () => startedAt !== null,
  }
}

module.exports = { watchValorant }
