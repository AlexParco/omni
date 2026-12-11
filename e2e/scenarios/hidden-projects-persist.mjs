// "Mostrar ocultos" (§3.5c) se recuerda: con los ocultos a la vista, recargar la ventana (lo mismo que
// cerrar y reabrir omni) los deja a la vista, y quitar otro proyecto tampoco los esconde. Al volver a
// esconderlos, recargar los deja escondidos.
import { mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const S = `import('/src/store/sessions.ts')`
const U = `import('/src/store/ui.ts')`
const RUN = (id) => `import('/src/core/commands/registry.ts').then((m) => m.commands.run(${JSON.stringify(id)}))`

export default async function (api, t) {
  const { evaluate, sleep, waitFor } = api
  const root = join(homedir(), `omni-hidden-${Date.now()}`)
  const ids = []
  const names = ['Hp visible', 'Hp quitar', 'Hp oculto']
  try {
    for (const n of names) {
      const dir = join(root, n.replaceAll(' ', '-'))
      mkdirSync(dir, { recursive: true })
      const p = await evaluate(`window.omni.invoke('project:create', ${JSON.stringify(n)})`)
      ids.push(p.id)
      await evaluate(`window.omni.invoke('project:addLocation', ${JSON.stringify(p.id)}, { path: ${JSON.stringify(dir)} })`)
    }
    await evaluate(`${S}.then(async (m) => { await m.useSessions.getState().reloadProjects(); await m.useSessions.getState().setProjectHidden(${JSON.stringify(ids[2])}, true) })`)
    await evaluate(`${U}.then((m) => m.useUi.getState().setShowHidden(false))`)
    const names_ = `[...document.querySelectorAll('.sidebar__list .row')].map((r) => r.textContent)`
    const shows = (name) => `${names_}.some((x) => x.includes(${JSON.stringify(name)}))`
    t.check('escondido no sale en el sidebar', !(await evaluate(shows('Hp oculto'))))

    await evaluate(RUN('project.showHidden'))
    t.check('⇧⌘H lo muestra', await waitFor(shows('Hp oculto'), 3000))

    await evaluate(`location.reload()`).catch(() => {})
    await sleep(4000)
    await waitFor(`!!document.querySelector('.sidebar__list')`, 15000)
    t.check('tras recargar sigue a la vista', await waitFor(shows('Hp oculto'), 5000), await evaluate(`${names_}.join(' | ')`))
    t.check('con el botón para volver a esconderlos', await evaluate(`!!document.querySelector('[aria-label="Volver a esconder los ocultos"]')`))

    // `project.remove` quita el proyecto actual: se entra a su carpeta.
    await evaluate(`${S}.then((m) => { const s = m.useSessions.getState(); s.setWorkspace(s.workspaces.find((w) => w.projectId === ${JSON.stringify(ids[1])}).id) })`)
    await evaluate(RUN('project.remove'))
    t.check('el proyecto se quitó', await waitFor(`!${shows('Hp quitar')}`, 5000))
    await sleep(300)
    t.check('quitar otro proyecto no esconde los ocultos', await evaluate(shows('Hp oculto')), await evaluate(`${names_}.join(' | ')`))

    await evaluate(RUN('project.showHidden'))
    t.check('⇧⌘H los vuelve a esconder', await waitFor(`!${shows('Hp oculto')}`, 3000))
    await evaluate(`location.reload()`).catch(() => {})
    await sleep(4000)
    await waitFor(`!!document.querySelector('.sidebar__list')`, 15000)
    await sleep(500)
    t.check('tras recargar siguen escondidos', !(await evaluate(shows('Hp oculto'))) && (await evaluate(shows('Hp visible'))), await evaluate(`${names_}.join(' | ')`))
  } finally {
    for (const id of ids) await evaluate(`window.omni.invoke('project:remove', ${JSON.stringify(id)})`).catch(() => undefined)
    await evaluate(`${S}.then((m) => m.useSessions.getState().reloadProjects())`).catch(() => undefined)
    await evaluate(`${U}.then((m) => m.useUi.getState().setShowHidden(false))`).catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}
