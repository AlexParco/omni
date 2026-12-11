// Reenvío automático de puertos de un servidor (§3.26) con el ssh falso (`OMNI_SSH_BIN`, HOME aislado): una
// terminal remota levanta un servidor en un puerto de desarrollo y, sin tocar nada, omni lo reenvía al Mac
// y Puertos lo muestra como fila propia con el host. Con el ssh falso el "VPS" es este Mac: el puerto ya
// está ocupado aquí, así que el túnel cae en otro puerto local. "Detener" (X X) cierra el túnel sin matar
// el servidor, y no vuelve a abrirse mientras siga arriba.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const S = `import('/src/store/sessions.ts')`
const SHOTS = process.env.E2E_SHOTS ?? '/tmp'
const SOURCE = `import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('auto desde el vps') })
server.listen(Number(process.argv[2]), '127.0.0.1', () => writeFileSync(process.argv[3], 'up'))
`

export default async function (api, t) {
  const { evaluate, press, sleep, waitFor } = api
  const home = homedir()
  if (!home.startsWith('/tmp') && !home.includes('omni-')) {
    t.check('escenario remoto (requiere HOME aislado y OMNI_SSH_BIN)', true, `se salta: HOME=${home}`)
    return
  }
  const dir = join(home, 'e2e-autoforward')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'server.mjs'), SOURCE)
  // Un puerto de desarrollo (fuera del rango efímero, que no se reenvía).
  const port = 20000 + Math.floor(Math.random() * 10000)
  const { host } = await evaluate(`window.omni.invoke('host:add', 'vps-auto', 'vps-auto')`)
  await evaluate(`window.omni.invoke('host:connect', ${JSON.stringify(host.id)})`)
  const project = await evaluate(`window.omni.invoke('project:create', 'Autoforward e2e')`)
  let shell = null
  try {
    const ws = await evaluate(`window.omni.invoke('project:addLocation', ${JSON.stringify(project.id)}, { path: ${JSON.stringify(dir)}, host: ${JSON.stringify(host.id)} })`)
    await evaluate(`${S}.then(async (m) => { await m.useSessions.getState().reloadProjects(); m.useSessions.getState().setWorkspace(${JSON.stringify(ws.id)}) })`)
    shell = await evaluate(`${S}.then(async (m) => { const info = await m.useSessions.getState().create('shell'); (await import('/src/store/layout.ts')).useLayout.getState().openTab(info.workspaceId, info.id); return info })`)
    t.check('la terminal es remota', shell?.remote === true, JSON.stringify(shell))
    await sleep(1500)
    const settings = await evaluate(`window.omni.invoke('settings:get')`)
    t.check('el reenvío automático viene encendido', settings.autoForwardPorts === true, JSON.stringify(settings.autoForwardPorts))

    await evaluate(`window.omni.send('session:write', ${JSON.stringify(shell.id)}, ${JSON.stringify(`node server.mjs ${port} up\r`)})`)
    for (let i = 0; i < 100 && !existsSync(join(dir, 'up')); i++) await sleep(50)
    t.check('el servidor del "VPS" está arriba', existsSync(join(dir, 'up')))

    const tunnel = `window.omni.invoke('ports:list').then((l) => l.find((p) => p.forward?.remotePort === ${port}) ?? null)`
    t.check('sin hacer nada, el puerto aparece reenviado en Puertos', await waitFor(`${tunnel}.then((x) => !!x)`, 25000), JSON.stringify(await evaluate(`window.omni.invoke('ports:list').then((l) => l.filter((p) => p.forward).map((p) => [p.ports[0], p.forward.remotePort]))`)))
    const row = await evaluate(tunnel)
    const local = row?.ports[0]
    t.check('la fila es del host y con el puerto ocupado en el Mac cae en otro', row?.forward?.host === 'vps-auto' && local !== port, JSON.stringify(row))
    const res = await fetch(`http://127.0.0.1:${local}/`).then((r) => r.text()).catch((e) => String(e))
    t.check('el túnel responde desde el navegador del Mac', res.includes('auto desde el vps'), res.slice(0, 80))

    // Widget Puertos: la fila del túnel con el host y su puerto allá, y sin "ir a su terminal".
    await evaluate(`import('/src/core/commands/registry.ts').then((m) => m.commands.run('ports.toggle'))`)
    const rowSel = `[...document.querySelectorAll('.ports .row')].find((r) => r.querySelector('.ports__port')?.textContent === '${local}')`
    t.check('el widget muestra la fila del túnel', await waitFor(`!!${rowSel}`, 5000))
    const text = await evaluate(`${rowSel}?.textContent ?? ''`)
    t.check('dice de qué host y qué puerto viene, sin repetirlo', text.split(`vps-auto:${port}`).length === 2 && text.includes('reenviado por SSH'), text)
    await evaluate(`(() => { const r = ${rowSel}; r?.click() })()`)
    await sleep(200)
    const geo = await evaluate(`(() => { const r = ${rowSel}; const box = (el) => el?.getBoundingClientRect(); const lines = [...r.querySelectorAll('.row__line')].map(box); const list = box(document.querySelector('.ports__list')); return { rowRight: box(r).right, listRight: list.right, lineLeft: lines.map((l) => Math.round(l.left)), overflow: [...r.querySelectorAll('*')].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'visible') } })()`)
    t.check('la fila no se desborda y sus líneas arrancan alineadas', geo.rowRight <= geo.listRight + 0.5 && new Set(geo.lineLeft).size === 1, JSON.stringify(geo))
    await api.screenshot(join(SHOTS, 'remote-autoforward-row.png'))

    await press('x')
    await sleep(100)
    t.check('la primera X pide confirmar dejar de reenviar', (await evaluate(`${rowSel}?.textContent ?? ''`)).includes('dejar de reenviar'))
    await press('x')
    t.check('X X avisa que ya no se reenvía', await waitFor(`/Ya no se reenvía/.test(document.querySelector('.ports__notice')?.textContent ?? '')`, 5000), await evaluate(`document.querySelector('.ports__notice')?.textContent ?? ''`))
    const alive = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok).catch(() => false)
    t.check('el servidor sigue corriendo en el host', alive)
    const closed = await fetch(`http://127.0.0.1:${local}/`).then(() => false).catch(() => true)
    t.check('el túnel quedó cerrado', closed)
    await sleep(5000)
    t.check('y no vuelve a abrirse mientras el servidor siga arriba', (await evaluate(tunnel)) === null)
    await press('escape')
  } finally {
    if (shell) await evaluate(`window.omni.send('session:write', ${JSON.stringify(shell.id)}, String.fromCharCode(3))`).catch(() => undefined)
    await evaluate(`${S}.then((m) => { const s = m.useSessions.getState(); ${JSON.stringify([shell?.id].filter(Boolean))}.forEach((id) => s.kill(id)) })`).catch(() => undefined)
    await sleep(500)
    await evaluate(`window.omni.invoke('project:remove', ${JSON.stringify(project.id)}).then(() => window.omni.invoke('host:remove', ${JSON.stringify(host.id)})).then(() => ${S}).then((m) => m.useSessions.getState().reloadProjects())`).catch(() => undefined)
    rmSync(dir, { recursive: true, force: true })
  }
}
