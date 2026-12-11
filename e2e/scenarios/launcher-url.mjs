// Pegar una URL en el launcher (⌘T) ofrece abrirla en el navegador de omni como primera opción: ⏎ crea el
// navegador en un tab nuevo, carga la página y deja el teclado en ella (no en la barra). Texto que no es
// URL no agrega nada. Se mide que la fila nueva se alinee con las del resto del launcher.
import { createServer } from 'node:http'
import { join } from 'node:path'
import { ensurePane } from './_helpers.mjs'

const SESSIONS = `import('/src/store/sessions.ts')`
const BROWSER = `import('/src/store/browser.ts')`
const REGISTRY = `import('/src/core/commands/registry.ts')`
const SHOTS = process.env.E2E_SHOTS ?? '/tmp'
const newestBrowser = `${SESSIONS}.then((m) => m.useSessions.getState().sessions.filter((x) => x.agent === 'browser').sort((a, b) => b.createdAt - a.createdAt)[0] ?? null)`

export default async function (api, t) {
  const { evaluate, sleep, waitFor, press } = api
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Desde el launcher</title><h1>hola</h1>') })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}/`
  let created = null
  await ensurePane(api)
  try {
    const before = (await evaluate(newestBrowser))?.id ?? null
    await evaluate(`${REGISTRY}.then((m) => m.commands.run('launcher.open'))`)
    await waitFor(`!!document.querySelector('.overlay')`)
    await api.type('claude')
    await sleep(100)
    t.check('texto suelto no ofrece abrir una URL', !(await evaluate(`document.querySelector('.overlay').textContent.includes('Abrir ')`)))
    await evaluate(`(() => { const i = document.querySelector('.overlay input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await api.type(url)
    await sleep(150)
    const rows = `[...document.querySelectorAll('.overlay [role="option"]')]`
    const first = await evaluate(`${rows}[0]?.textContent ?? ''`)
    t.check('la primera opción es abrir la URL', first.includes(`Abrir ${url}`) && first.includes('en el navegador de omni'), first)
    t.check('y está seleccionada', await evaluate(`${rows}[0]?.getAttribute('aria-selected') === 'true'`))
    t.check('no sale "Nada que coincida"', !(await evaluate(`!!document.querySelector('.picker__empty')`)))
    const geo = await evaluate(`(() => { const r = ${rows}; const box = (el) => el.getBoundingClientRect(); const list = box(document.querySelector('.picker__list')); return { n: r.length, right: Math.round(box(r[0]).right), listRight: Math.round(list.right), overflow: r[0].scrollWidth > r[0].clientWidth + 1 } })()`)
    t.check('la fila cabe en la lista', geo.right <= geo.listRight && !geo.overflow, JSON.stringify(geo))
    await api.screenshot(join(SHOTS, 'launcher-url.png'))

    await press('enter')
    t.check('⏎ crea un navegador', await waitFor(`${newestBrowser}.then((s) => !!s && s.id !== ${JSON.stringify(before)})`, 5000))
    created = (await evaluate(newestBrowser)).id
    t.check('el launcher se cerró', await waitFor(`!document.querySelector('.overlay')`, 2000))
    const state = `${BROWSER}.then((m) => m.useBrowser.getState().states[${JSON.stringify(created)}] ?? null)`
    t.check('la página cargó', await waitFor(`${state}.then((s) => !!s && !s.loading && s.title === 'Desde el launcher')`, 10000), JSON.stringify(await evaluate(state)))
    t.check('el teclado no quedó en la barra de URL', !(await evaluate(`document.activeElement?.closest('.browser__url, .browser-bar') != null || document.activeElement?.tagName === 'INPUT'`)))
    t.check('la URL pendiente se limpió', (await evaluate(`import('/src/store/ui.ts').then((m) => m.useUi.getState().launchUrl)`)) === null)
    await api.screenshot(join(SHOTS, 'launcher-url-open.png'))
  } finally {
    if (created) await evaluate(`${SESSIONS}.then((m) => m.useSessions.getState().kill(${JSON.stringify(created)}))`).catch(() => undefined)
    await press('escape').catch(() => undefined)
    server.close()
  }
}
