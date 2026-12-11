// Pegar en ⌘K la ruta completa de un archivo fuera de todo proyecto (§3.11): sale en la lista, ⏎ lo abre en
// el editor con su carpeta como proyecto, y ⌘K con `~/` también lo encuentra. Uno suelto en el home se rechaza.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const S = `import('/src/store/sessions.ts')`

export default async function (api, t) {
  const { evaluate, press, type, sleep, waitFor } = api
  const name = `omni-pathfile-${Date.now()}`
  const dir = join(homedir(), 'Library', 'Logs', name)
  const file = join(dir, 'servidor-comandos.txt')
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, 'hola desde el log\n')
  // El home no puede ser proyecto: si lo fuera, el archivo ya estaría dentro de uno.
  const home = await evaluate(`window.omni.invoke('project:list').then((r) => r.projects.find((p) => p.locations.some((l) => l.path === ${JSON.stringify(homedir())}))?.id ?? null)`)
  t.check('el home no es un proyecto', home === null)
  try {
    await press('cmd+k')
    await waitFor(`!!document.querySelector('.quickopen input')`)
    await type(file)
    const row = `document.querySelector('.quickopen__list .row')`
    t.check('la ruta pegada encuentra el archivo', await waitFor(`/servidor-comandos\\.txt/.test(${row}?.textContent ?? '')`, 4000), await evaluate(`document.querySelector('.quickopen__list').textContent`))
    const geo = await evaluate(`(() => { const r = ${row}; const l = document.querySelector('.quickopen__list').getBoundingClientRect(); const b = r.getBoundingClientRect(); const i = r.querySelector('svg').getBoundingClientRect(); const x = r.querySelector('.row__label').getBoundingClientRect(); return { fits: b.right <= l.right + 0.5, order: i.right <= x.left } })()`)
    t.check('la fila cabe y el icono va antes del nombre', geo.fits && geo.order, JSON.stringify(geo))
    t.check('el detalle avisa que su carpeta se abre como proyecto', await evaluate(`/su carpeta se abre como proyecto/.test(document.querySelector('.quickopen__detail').textContent)`))
    await api.screenshot(join(process.env.E2E_SHOTS ?? '/tmp', 'quickopen-path-file.png'))
    await press('enter')
    t.check('⏎ abre el archivo en el editor', await waitFor(`/hola desde el log/.test(document.querySelector('.pane .editor .cm-content')?.textContent ?? '')`, 6000))
    t.check('con el teclado en el editor', await waitFor(`!!document.activeElement?.closest('.editor')`, 3000))
    t.check('y su carpeta quedó como proyecto', await evaluate(`window.omni.invoke('project:list').then((r) => r.projects.some((p) => p.locations.some((l) => l.path === ${JSON.stringify(dir)})))`))

    await press('cmd+k')
    await waitFor(`!!document.querySelector('.quickopen input')`)
    await type(`~/Library/Logs/${name}/serv`)
    t.check('con ~/ y el nombre a medias también sale', await waitFor(`/servidor-comandos\\.txt/.test(${row}?.textContent ?? '')`, 4000))
    await press('escape')

    const loose = await evaluate(`import('/src/store/docs.ts').then((m) => m.useDocs.getState().openAnywhere('/Users/nadie/suelto.txt', 'tab')).then(() => 'abrió', (e) => e.message)`)
    t.check('un archivo suelto en el home no registra el home entero', /suelto en tu carpeta de usuario/.test(loose), loose)
  } finally {
    const ids = await evaluate(`window.omni.invoke('project:list').then((r) => r.projects.filter((p) => p.locations.some((l) => l.path === ${JSON.stringify(dir)})).map((p) => p.id))`).catch(() => [])
    for (const id of ids) await evaluate(`window.omni.invoke('project:remove', ${JSON.stringify(id)})`).catch(() => undefined)
    await evaluate(`${S}.then((m) => m.useSessions.getState().reloadProjects())`).catch(() => undefined)
    await sleep(200)
    rmSync(dir, { recursive: true, force: true })
  }
}
