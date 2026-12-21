// App PC de Retake AI.
// C'est une « coquille » : elle affiche le site en ligne, donc toute modification du site
// apparaît ici sans réinstaller. Elle ajoute seulement ce qu'un site ne sait pas faire :
// démarrage avec Windows, icône près de l'horloge, notifications après les parties,
// mise à jour automatique de l'app elle-même.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, shell, ipcMain, screen } = require('electron')
const settingsStore = require('./settings')
const { watchValorant } = require('./watcher')
const { startAutoUpdate } = require('./updater')

const SITE_URL = 'https://valorant-ai-coach.vercel.app'
const SITE_ORIGIN = new URL(SITE_URL).origin
// Sites qui doivent s'ouvrir DANS l'app (connexion Google, paiement Stripe, retour Supabase).
// Tout autre lien s'ouvre dans le navigateur habituel.
const IN_APP_HOSTS = [/^accounts\.google\.com$/, /\.supabase\.co$/, /^checkout\.stripe\.com$/, /^billing\.stripe\.com$/]
const HIDDEN_ARG = '--hidden'
const ICON = path.join(__dirname, 'icon.png')
// En dessous de cette durée, pas de notification de fin de session (jeu lancé puis fermé tout de suite).
const MIN_SESSION_MS = 5 * 60_000

// Identifiant Windows de l'app (notifications, épinglage). Doit rester égal à build.appId du package.json.
// La version Store a déjà l'identité de son paquet.
const APP_ID = 'app.retakeai.desktop'
const OLD_APP_ID = 'app.valorantaicoach.desktop' // ancien identifiant, encore présent chez les anciens utilisateurs
const SHORTCUT_NAMES = ['Retake AI.lnk', 'Valorant AI Coach.lnk']
if (!process.windowsStore) app.setAppUserModelId(APP_ID)
if (!process.windowsStore) app.setPath('userData', userDataDir())

// Dossier des réglages et de la session. Ancien nom : « Valorant AI Coach ».
// On le renomme une seule fois en « Retake AI » ; si c'est impossible (dossier occupé),
// on continue avec l'ancien : rien n'est perdu, et on réessaiera au prochain lancement.
function userDataDir() {
  const appData = app.getPath('appData')
  const oldDir = path.join(appData, 'Valorant AI Coach')
  const newDir = path.join(appData, 'Retake AI')
  if (!fs.existsSync(oldDir)) return newDir
  if (!fs.existsSync(newDir)) {
    try { fs.renameSync(oldDir, newDir); return newDir } catch { return oldDir }
  }
  // Les deux existent : on garde celui qui contient vraiment une session.
  return fs.existsSync(path.join(newDir, 'Local State')) ? newDir : oldDir
}

// Après la mise à jour, les raccourcis déjà créés gardent l'ancien identifiant Windows :
// on les met à jour, sinon les notifications et l'icône épinglée ne seraient plus reliées à l'app.
function fixShortcutIds() {
  if (!app.isPackaged || process.windowsStore) return
  const roaming = app.getPath('appData')
  const dirs = [
    path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    app.getPath('desktop'),
    path.join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
  ]
  for (const dir of dirs) {
    for (const name of SHORTCUT_NAMES) {
      const link = path.join(dir, name)
      try {
        if (!fs.existsSync(link)) continue
        const s = shell.readShortcutLink(link)
        if (path.resolve(s.target).toLowerCase() !== process.execPath.toLowerCase()) continue
        if (s.appUserModelId === APP_ID) continue
        shell.writeShortcutLink(link, 'update', { appUserModelId: APP_ID })
      } catch { /* raccourci illisible : on n'y touche pas */ }
    }
  }
}

let win = null
let tray = null
let quitting = false
let settings = null
let game = null
// Vrai quand le site (connecté, avec un Riot ID) surveille lui-même les parties :
// il envoie alors une notification par partie et on n'a pas besoin de celle de fin de session.
let siteWatching = false
const liveNotifications = new Set() // garde les notifications en vie jusqu'au clic

// Une seule app ouverte à la fois : un 2e lancement remet simplement la fenêtre au premier plan.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())
  app.whenReady().then(start)
}

function start() {
  settings = settingsStore.load()
  fixShortcutIds()
  applyOpenAtLogin()
  setupBridge()
  createWindow(!launchedAtLogin())
  createTray()
  game = watchValorant(onGameChange)
  startAutoUpdate((version, installNow) => {
    // Pas d'interruption en pleine session de jeu : la mise à jour attendra la fermeture de l'app.
    if (game && game.isRunning()) return
    notify('Mise à jour de l\'app prête', `Version ${version} : clique ici pour l'installer (quelques secondes). Sinon, elle s'installera à la prochaine fermeture de l'app.`, installNow)
  })
}

// Lancée par Windows à l'ouverture de session → reste discrète près de l'horloge.
// Version classique : argument --hidden. Version Store : Windows ne transmet pas d'argument,
// on considère donc qu'un lancement dans les 3 premières minutes après le démarrage du PC est automatique.
function launchedAtLogin() {
  if (process.argv.includes(HIDDEN_ARG)) return true
  return Boolean(process.windowsStore) && os.uptime() < 180
}

function isInApp(url) {
  try {
    const u = new URL(url)
    if (u.origin === SITE_ORIGIN || u.protocol === 'file:') return true
    return IN_APP_HOSTS.some((re) => re.test(u.hostname))
  } catch {
    return false
  }
}

// Échanges avec le site (preload.js) — uniquement depuis une page du site lui-même.
function setupBridge() {
  const fromSite = (e) => {
    try { return new URL(e.senderFrame.url).origin === SITE_ORIGIN } catch { return false }
  }
  ipcMain.on('vac:version', (e) => { e.returnValue = app.getVersion() })
  ipcMain.on('vac:game-state?', (e) => {
    if (!fromSite(e)) return
    siteWatching = true
    e.sender.send('vac:game-state', { running: game ? game.isRunning() : false })
  })
  ipcMain.on('vac:notify', (e, n) => {
    if (!fromSite(e) || !settings.notifySessionEnd) return
    notify(n.title, n.body, () => showWindow(n.route))
  })
}

function createWindow(visible) {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0F1923',
    icon: ICON,
    autoHideMenuBar: true,
    title: 'Retake AI',
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js') },
  })

  // Google refuse la connexion depuis une app qui se présente comme « Electron » :
  // on se présente comme le navigateur Chrome standard qu'il y a dedans.
  win.webContents.setUserAgent(app.userAgentFallback.replace(/\s(Electron|valorant-ai-coach-desktop|retake-ai-desktop|Retake\s?AI)\/\S+/g, ''))

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isInApp(url)) win.loadURL(url)
    else shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!isInApp(url)) {
      e.preventDefault()
      shell.openExternal(url)
    }
  })
  // Nouvelle page chargée : le site redira lui-même s'il surveille les parties.
  win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) siteWatching = false
  })

  // Pas d'internet : petite page locale qui réessaie toute seule.
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return // -3 = chargement annulé, pas une vraie erreur
    const offline = pathToFileURL(path.join(__dirname, 'offline.html'))
    offline.searchParams.set('retry', url.startsWith(SITE_ORIGIN) ? url : `${SITE_URL}/app/dashboard`)
    win.loadURL(offline.toString())
  })

  win.once('ready-to-show', () => { if (visible) win.show() })

  // Fermer la fenêtre = la cacher ; l'app reste près de l'horloge pour les notifications.
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
    if (!settings.closeHintShown) {
      notify('Retake AI reste ouvert', "L'app continue près de l'horloge pour te prévenir après tes parties. Clic droit sur l'icône pour quitter.")
      settings.closeHintShown = true
      settingsStore.save(settings)
    }
  })

  win.loadURL(`${SITE_URL}/app/dashboard`)
}

// --- Mini-fenêtre « session du jour » (page /mini du site), ouverte pendant que Valorant tourne ---
const MINI_SIZE = { width: 300, height: 290 }
let mini = null

function openMini() {
  if (mini) { mini.showInactive(); return }
  const { workArea } = screen.getPrimaryDisplay()
  // Position retenue si elle est encore sur un écran, sinon en bas à droite de l'écran principal.
  const saved = settings.miniBounds
  const onScreen = saved && screen.getAllDisplays().some(({ workArea: w }) =>
    saved.x >= w.x && saved.y >= w.y && saved.x < w.x + w.width && saved.y < w.y + w.height)
  const pos = onScreen ? saved : { x: workArea.x + workArea.width - MINI_SIZE.width - 16, y: workArea.y + workArea.height - MINI_SIZE.height - 16 }

  mini = new BrowserWindow({
    ...MINI_SIZE,
    ...pos,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: settings.miniOnTop,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#15202A',
    icon: ICON,
    title: 'Session · Retake AI',
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js') },
  })
  if (settings.miniOnTop) mini.setAlwaysOnTop(true, 'screen-saver') // passe aussi devant un jeu en plein écran fenêtré
  mini.webContents.setUserAgent(win.webContents.getUserAgent())
  // Tout lien cliqué dans la mini-fenêtre s'ouvre dans la fenêtre principale.
  mini.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith(SITE_ORIGIN)) showWindow(new URL(url).pathname); return { action: 'deny' } })
  mini.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${SITE_URL}/mini`)) { e.preventDefault(); if (url.startsWith(SITE_ORIGIN)) showWindow(new URL(url).pathname) }
  })
  mini.once('ready-to-show', () => mini && mini.showInactive()) // s'affiche sans voler le focus au jeu
  mini.on('moved', () => {
    const [x, y] = mini.getPosition()
    settings.miniBounds = { x, y }
    settingsStore.save(settings)
  })
  mini.on('closed', () => { mini = null })
  mini.loadURL(`${SITE_URL}/mini`)
}

function closeMini() {
  if (mini) mini.close()
}

function showWindow(route) {
  if (!win) return
  if (route) win.loadURL(`${SITE_URL}${route}`)
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }))
  tray.setToolTip('Retake AI')
  tray.on('click', () => showWindow())
  refreshTrayMenu()
}

function refreshTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir Retake AI', click: () => showWindow() },
    { label: 'Parler au coach', click: () => showWindow('/app/coach') },
    { type: 'separator' },
    process.windowsStore
      // Version Store : Windows gère le démarrage (Paramètres → Applications → Démarrage).
      ? { label: 'Lancer avec Windows…', click: () => shell.openExternal('ms-settings:startupapps') }
      : {
          label: 'Lancer avec Windows',
          type: 'checkbox',
          checked: settings.openAtLogin,
          click: (item) => { settings.openAtLogin = item.checked; settingsStore.save(settings); applyOpenAtLogin() },
        },
    {
      label: 'Me prévenir après mes parties',
      type: 'checkbox',
      checked: settings.notifySessionEnd,
      click: (item) => { settings.notifySessionEnd = item.checked; settingsStore.save(settings) },
    },
    { type: 'separator' },
    { label: 'Afficher la mini-fenêtre', click: () => openMini() },
    {
      label: 'Mini-fenêtre pendant les parties',
      type: 'checkbox',
      checked: settings.miniWindow,
      click: (item) => {
        settings.miniWindow = item.checked
        settingsStore.save(settings)
        if (!item.checked) closeMini()
        else if (game && game.isRunning()) openMini()
      },
    },
    {
      label: 'Mini-fenêtre toujours au premier plan',
      type: 'checkbox',
      checked: settings.miniOnTop,
      click: (item) => {
        settings.miniOnTop = item.checked
        settingsStore.save(settings)
        if (mini) mini.setAlwaysOnTop(item.checked, 'screen-saver')
      },
    },
    { type: 'separator' },
    { label: `Version ${app.getVersion()}`, enabled: false },
    { label: 'Quitter', click: () => { quitting = true; app.quit() } },
  ]))
}

function applyOpenAtLogin() {
  // En mode développement (npm start) on ne touche pas au démarrage de Windows.
  // Version Store : le lancement avec Windows est déclaré dans le paquet et se règle dans Windows.
  if (!app.isPackaged || process.windowsStore) return
  // Windows range ce réglage sous le nom de l'identifiant de l'app : on efface l'entrée de l'ancien
  // identifiant pour que l'app ne soit pas lancée deux fois au démarrage.
  app.setLoginItemSettings({ openAtLogin: false, name: OLD_APP_ID })
  app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, name: APP_ID, args: [HIDDEN_ARG] })
}

function onGameChange(running, durationMs) {
  if (win) win.webContents.send('vac:game-state', { running })
  if (running && settings.miniWindow) openMini()
  if (!running) closeMini()
  // Le site prévient partie par partie ; sinon (pas connecté, pas de Riot ID), message de fin de session.
  if (running || siteWatching || !settings.notifySessionEnd || durationMs < MIN_SESSION_MS) return
  const minutes = Math.round(durationMs / 60_000)
  const length = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`
  notify('Session Valorant terminée', `${length} de jeu. Tes parties arrivent dans quelques minutes : clique pour les analyser avec ton coach.`, () => showWindow('/app/matchs'))
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body, icon: ICON })
  liveNotifications.add(n)
  const release = () => liveNotifications.delete(n)
  n.on('click', () => { release(); if (onClick) onClick() })
  n.on('close', release)
  n.show()
}

app.on('before-quit', () => { quitting = true })
// L'app vit dans la barre des tâches : ne pas quitter quand la fenêtre est cachée.
app.on('window-all-closed', () => {})
