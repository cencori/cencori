// The program that serves a project's preview, inside the project's own machine.
//
// A copy of the website's (tensor-by-cencori, app/(account)/chat/[id]/preview-server.ts), for the
// Tensor API (lib/tensor-api.ts), which starts the same preview without a page: change both.
//
// It is started from the page, over the agent's connection, when the preview is opened: a small
// Node script run in the project's folder. It listens on the one port the gateway relays
// previews to, and does one of two things:
//
// - A project with a `dev` (or `start`) script in package.json is an app with its own server.
//   The script installs what the app needs if that has not been done, starts it on a port beside
//   its own, and passes every connection through to it, live-reload sockets included.
// - Anything else is treated as a plain site: its files are served as they are.
//
// It answers on a control port of its own (CONTROL_PORT), which is how a later start knows it is
// there: each command the runtime runs has a process space of its own, so process ids mean
// nothing from one start to the next. It goes with the connection that started it (its process
// space ends then), and stops itself after ten minutes without a visit, so that a forgotten
// preview does not keep the project's machine running (and billed). Each visit is marked in
// ACTIVITY_FILE, which the machine's idle watchdog reads (cloud/sandbox/entrypoint.sh in the
// Tensor repo).
//
// What it will not serve: anything whose path has a part beginning with a dot (.git, .env), or
// any file that is really outside the project (a link pointing elsewhere on the machine). A
// preview's address can be passed around, so it must not be a way to read the machine.

export const PREVIEW_PORT = 4173;
export const PREVIEW_PROCESS = "preview";

/** Where a running preview server answers, to say that it is there. */
const CONTROL_PORT = PREVIEW_PORT + 2;

/** What a page that is only a placeholder (the app is not up yet) tells the panel showing it. */
export const WAITING_MESSAGE = "tensor-preview:waiting";

/** Where the preview server keeps its process id, what it said, and how it ended. Gone with the machine. */
const STATE_DIR = "/tmp/tensor-preview";

/** Touched on every visit to the preview; read by the machine's idle watchdog. */
export const ACTIVITY_FILE = `${STATE_DIR}/active`;
/**
 * The folder the preview server was started in. A computer holding several projects (each a folder,
 * on a bot's computer) serves one preview at a time: one for another folder is cleared first.
 */
export const ROOT_MARK = `${STATE_DIR}/root`;

/** The preview server itself. Started, apart from any connection, by PREVIEW_SCRIPT. */
const SERVE_SCRIPT = String.raw`
const http = require('http'), net = require('net'), fs = require('fs'), path = require('path')
const { spawn } = require('child_process')
const PORT = ${PREVIEW_PORT}, APP = PORT + 1, ROOT = fs.realpathSync(process.cwd()), IDLE = 10 * 60 * 1000
const STATE = ${JSON.stringify(STATE_DIR)}, ACTIVE = ${JSON.stringify(ACTIVITY_FILE)}
let last = Date.now(), marked = 0, child = null
// A visit: counted for its own idle timer, and marked (at most twice a minute) for the machine's.
const visit = () => {
  last = Date.now()
  if (last - marked < 30000) return
  marked = last
  try { fs.utimesSync(ACTIVE, new Date(), new Date()) } catch { try { fs.writeFileSync(ACTIVE, '') } catch {} }
}
visit()
const stop = (code) => {
  try { if (child) process.kill(-child.pid) } catch {}
  try { fs.writeFileSync(STATE + '/exit', String(code || 0)) } catch {}
  process.exit(code || 0)
}
process.on('SIGTERM', () => stop(0)); process.on('SIGINT', () => stop(0)); process.on('SIGHUP', () => {})
setInterval(() => { if (Date.now() - last > IDLE) stop(0) }, 30000)

// Shown while the app's own server is still coming up: an empty page that tries again, and tells
// the panel around it that it is still waiting, so the panel's progress line keeps going.
const WAIT = '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="1"><title>Starting</title>' +
  '<style>html{color-scheme:light dark}</style><script>try{parent.postMessage(' + JSON.stringify(${JSON.stringify(WAITING_MESSAGE)}) + ',"*")}catch(e){}</' + 'script>'

let scripts = {}
try { scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts || {} } catch {}
const script = scripts.dev ? 'dev' : scripts.start ? 'start' : null

let server
if (script) {
  const run = (args) => new Promise((done) => {
    child = spawn('npm', args, { cwd: ROOT, detached: true, stdio: 'inherit',
      env: { ...process.env, PORT: String(APP), BROWSER: 'none', FORCE_COLOR: '0' } })
    child.on('exit', done); child.on('error', done)
  })
  ;(async () => {
    if (!fs.existsSync(path.join(ROOT, 'node_modules'))) await run(['install', '--no-audit', '--no-fund', '--prefer-offline'])
    await run(['run', script, '--', '--port', String(APP)])
    stop(1) // The app's own server ended: so does the preview, and the page says so.
  })()
  // The app may listen on either loopback address, depending on the tool and the Node it runs on.
  const reach = (hosts, socket, first) => {
    const up = net.connect(APP, hosts[0])
    up.once('connect', () => { if (first) up.write(first); socket.pipe(up); up.pipe(socket) })
    up.once('error', () => {
      if (hosts.length > 1) return reach(hosts.slice(1), socket, first)
      socket.end('HTTP/1.1 503 Service Unavailable\r\ncontent-type: text/html; charset=utf-8\r\ncache-control: no-store\r\nconnection: close\r\n\r\n' + WAIT)
    })
    socket.on('error', () => up.destroy()); socket.on('close', () => up.destroy())
  }
  server = net.createServer((socket) => { visit(); reach(['127.0.0.1', '::1'], socket, null) })
} else {
  const TYPES = { html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', map: 'application/json',
    txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', xml: 'application/xml', svg: 'image/svg+xml', png: 'image/png',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm',
    mp3: 'audio/mpeg', wav: 'audio/wav', pdf: 'application/pdf', wasm: 'application/wasm', webmanifest: 'application/manifest+json' }
  // The file a path means, or null. Only ever a real file inside the project.
  const find = (wanted) => {
    for (const candidate of [wanted, wanted + '.html', path.join(wanted, 'index.html')]) {
      try {
        const real = fs.realpathSync(candidate)
        if (real !== ROOT && !real.startsWith(ROOT + path.sep)) continue
        if (fs.statSync(real).isFile()) return real
      } catch {}
    }
    return null
  }
  server = http.createServer((req, res) => {
    visit()
    let asked
    try { asked = decodeURIComponent(new URL(req.url, 'http://preview').pathname) } catch { res.writeHead(400).end(); return }
    const none = () => {
      const page = find(path.join(ROOT, '404.html'))
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      if (page) fs.createReadStream(page).pipe(res); else res.end('<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font:14px system-ui;color:#888;display:grid;place-items:center;height:100vh;margin:0">Nothing at this address.')
    }
    if (asked.split('/').some((part) => part.startsWith('.'))) return none()
    const wanted = path.join(ROOT, asked)
    // A folder is asked for with a slash at its end, so that links inside its page resolve.
    try { if (!asked.endsWith('/') && fs.statSync(wanted).isDirectory()) { res.writeHead(302, { location: asked + '/' }).end(); return } } catch {}
    const file = find(wanted)
    if (!file) return none()
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res)
  })
}
server.on('error', (error) => {
  // Another copy is already serving this project (another tab, or the one before a reload).
  console.error(error.code === 'EADDRINUSE' ? 'The preview port is taken by something else.' : String(error)); stop(1)
})
// Every address: the gateway reaches the machine over the private network, which is IPv6.
server.listen(PORT, '::')
// Says that it is here, to whatever starts the preview next (PREVIEW_SCRIPT).
net.createServer((socket) => { socket.on('error', () => {}); socket.end('tensor-preview') }).on('error', () => stop(1)).listen(${CONTROL_PORT}, '127.0.0.1')
`;

/**
 * Starts the preview server, or finds the one already serving, and stays until it ends: what the
 * page waits on, over its connection, to learn that the preview stopped and why. Started under
 * PREVIEW_PROCESS. If the connection goes, this goes with it; the server does not.
 */
export const PREVIEW_SCRIPT = String.raw`
const fs = require('fs'), { spawn } = require('child_process')
const STATE = ${JSON.stringify(STATE_DIR)}
fs.mkdirSync(STATE, { recursive: true })
const here = () => new Promise((done) => {
  const socket = require('net').connect(${CONTROL_PORT}, '127.0.0.1')
  socket.setTimeout(1000, () => { socket.destroy(); done(false) })
  socket.once('connect', () => { socket.destroy(); done(true) })
  socket.once('error', () => done(false))
})
;(async () => {
  if (!(await here())) {
    try { fs.unlinkSync(STATE + '/exit') } catch {}
    const log = fs.openSync(STATE + '/log', 'w')
    spawn(process.execPath, ['-e', ${JSON.stringify(SERVE_SCRIPT)}], { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', log, log] }).unref()
  }
  // Gone once it has not answered twice running: how it ended, and what it said, are the answer.
  let missed = 0
  setInterval(async () => {
    if (await here()) return void (missed = 0)
    if (++missed < 2) return
    let code = 1, said = ''
    try { code = Number(fs.readFileSync(STATE + '/exit', 'utf8')) } catch {}
    try { said = fs.readFileSync(STATE + '/log', 'utf8').slice(-4000) } catch {}
    process.stdout.write(said)
    process.exit(code)
  }, 1000)
})()
`;

/**
 * Clears the preview's ports before it starts: whatever still listens on them is stopped. A
 * preview server, and the app it started, can outlive the connection that started them (a tab
 * closed or reloaded), and one left running keeps the environment variables and the kind of
 * project it was started with. Starting again over it found the port taken and went on showing
 * the old one, so a variable added since never reached the preview, however often it was reloaded.
 *
 * It finds the processes by the sockets they hold (Linux's /proc), asks them to stop, and makes
 * them a second later if they have not. Only this machine's own processes, as the same user.
 */
export const FREE_PREVIEW_SCRIPT = String.raw`
const fs = require('fs')
const ports = new Set([${PREVIEW_PORT}, ${PREVIEW_PORT + 1}, ${CONTROL_PORT}])
const inodes = new Set()
for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
  let lines = []
  try { lines = fs.readFileSync(table, 'utf8').trim().split('\n').slice(1) } catch {}
  for (const line of lines) {
    const f = line.trim().split(/\s+/)
    const port = parseInt(f[1].split(':').pop(), 16)
    if (f[3] === '0A' && ports.has(port)) inodes.add(f[9])
  }
}
const pids = new Set()
if (inodes.size) {
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    if (Number(pid) === process.pid) continue
    let fds = []
    try { fds = fs.readdirSync('/proc/' + pid + '/fd') } catch { continue }
    for (const fd of fds) {
      let link = ''
      try { link = fs.readlinkSync('/proc/' + pid + '/fd/' + fd) } catch { continue }
      const found = /^socket:\[(\d+)\]$/.exec(link)
      if (found && inodes.has(found[1])) { pids.add(Number(pid)); break }
    }
  }
}
const signal = (name) => { for (const pid of pids) { try { process.kill(pid, name) } catch {} } }
signal('SIGTERM')
setTimeout(() => { signal('SIGKILL'); console.log('tensor-preview: cleared ' + pids.size) }, pids.size ? 1000 : 0)
`;

/** Said by PREVIEW_STATUS_SCRIPT when a preview server is already serving. */
const SERVING_TEXT = "tensor-preview: serving";
export const SERVING = SERVING_TEXT;

/**
 * Run before starting the preview without starting it over: says SERVING when a preview server is
 * already up (the page is taken up where it is). When none is, whatever is left on the preview's
 * ports is cleared, so the one about to start is not turned away by it.
 */
export const PREVIEW_STATUS_SCRIPT = String.raw`
const here = () => new Promise((done) => {
  const socket = require('net').connect(${CONTROL_PORT}, '127.0.0.1')
  socket.setTimeout(1000, () => { socket.destroy(); done(false) })
  socket.once('connect', () => { socket.destroy(); done(true) })
  socket.once('error', () => done(false))
})
here().then((up) => {
  if (up) return console.log(${JSON.stringify("tensor-preview: serving")})
  ${FREE_PREVIEW_SCRIPT}
})
`;

/**
 * Starts the preview server apart from the connection that runs it, for a preview asked for
 * without a page (the Tensor API): it returns as soon as the server answers, saying SERVING, and
 * the server goes on until ten minutes without a visit. Says what the server said if it ended first.
 */
export const LAUNCH_PREVIEW_SCRIPT = String.raw`
const fs = require('fs'), { spawn } = require('child_process')
const STATE = ${JSON.stringify(STATE_DIR)}
fs.mkdirSync(STATE, { recursive: true })
const here = () => new Promise((done) => {
  const socket = require('net').connect(${CONTROL_PORT}, '127.0.0.1')
  socket.setTimeout(1000, () => { socket.destroy(); done(false) })
  socket.once('connect', () => { socket.destroy(); done(true) })
  socket.once('error', () => done(false))
})
;(async () => {
  if (await here()) return console.log(${JSON.stringify(SERVING_TEXT)})
  try { fs.unlinkSync(STATE + '/exit') } catch {}
  fs.writeFileSync(${JSON.stringify(ROOT_MARK)}, process.cwd())
  const log = fs.openSync(STATE + '/log', 'w')
  spawn(process.execPath, ['-e', ${JSON.stringify(SERVE_SCRIPT)}], { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', log, log] }).unref()
  for (let tries = 0; tries < 30; tries++) {
    await new Promise((done) => setTimeout(done, 500))
    if (await here()) return console.log(${JSON.stringify(SERVING_TEXT)})
    if (fs.existsSync(STATE + '/exit')) break
  }
  let said = ''
  try { said = fs.readFileSync(STATE + '/log', 'utf8').slice(-4000) } catch {}
  process.stdout.write(said)
  process.exit(1)
})()
`;
