// Réglages de l'app PC, enregistrés dans un petit fichier JSON du dossier utilisateur.
const fs = require('fs')
const path = require('path')
const { app } = require('electron')

const DEFAULTS = {
  openAtLogin: true, // se lancer avec Windows (en arrière-plan)
  notifySessionEnd: true, // notification quand Valorant se ferme
  closeHintShown: false, // message « l'app reste près de l'horloge » déjà affiché
  miniWindow: true, // mini-fenêtre « session du jour » pendant que Valorant tourne
  miniOnTop: false, // mini-fenêtre toujours au premier plan (par-dessus le jeu en plein écran fenêtré)
  miniBounds: null, // dernière position de la mini-fenêtre { x, y }
}

const file = () => path.join(app.getPath('userData'), 'settings.json')

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }
  } catch {
    return { ...DEFAULTS }
  }
}

function save(settings) {
  try {
    fs.writeFileSync(file(), JSON.stringify(settings, null, 2))
  } catch { /* disque plein ou protégé : on garde les réglages en mémoire */ }
}

module.exports = { load, save }
