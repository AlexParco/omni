// Markdown editable (§3.20): ⌘⏎ en el quick open sobre un .md abre la vista previa, que se edita ahí mismo
// como Orca. Se escribe en un párrafo y el archivo se guarda solo sin tocar el resto (líneas cortadas, tabla
// y HTML siguen idénticos); ⌘B pone negrita sin plegar el sidebar; la barra de formato funciona; un cambio en
// disco ajeno se ve; `omni open` de un .md suelto abre su carpeta como proyecto (lo que hace Finder).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ensurePane, closePanes } from './_helpers.mjs'

const SHOTS = process.env.E2E_SHOTS ?? '/tmp'
const MOD = { sessions: `import('/src/store/sessions.ts')`, ui: `import('/src/store/ui.ts')`, control: `import('/src/store/control.ts')` }
const SOURCE = `# Notas de prueba

Un párrafo cortado
a mano en dos líneas.

| a | b |
| --- | --- |
| 1 | 2 |

<details>
<summary>Más</summary>

adentro
</details>

Último párrafo.
`

export default async function (api, t) {
  const { press, type, evaluate, sleep, waitFor, clickAt } = api
  const root = join(homedir(), `omni-md-${Date.now()}`)
  const loose = join(homedir(), `omni-md-loose-${Date.now()}`)
  mkdirSync(root, { recursive: true })
  mkdirSync(loose, { recursive: true })
  const file = join(root, 'notas.md')
  writeFileSync(file, SOURCE)
  writeFileSync(join(loose, 'suelto.md'), '# Suelto\n\nDesde Finder.\n')
  const disk = () => readFileSync(file, 'utf8')
  /** Espera hasta 3 s a que el archivo cumpla `ok` (el editor guarda solo, con un respiro). */
  const onDisk = async (ok) => {
    for (let i = 0; i < 30; i++) {
      if (ok(disk())) return true
      await sleep(100)
    }
    return false
  }
  let projectId = null
  try {
    const added = await evaluate(`window.omni.invoke('project:addPath', ${JSON.stringify(root)})`)
    projectId = added.project.id
    await evaluate(`${MOD.sessions}.then((m) => m.useSessions.getState().reloadProjects().then(() => m.useSessions.getState().setWorkspace(${JSON.stringify(added.workspace.id)})))`)
    await sleep(300)
    await ensurePane(api)

    // ⌘K → notas.md → ⌘⏎: la vista previa editable, no el código.
    await press('cmd+k')
    await waitFor(`!!document.querySelector('.quickopen')`)
    await type('notas.md')
    t.check('el quick open encuentra notas.md', await waitFor(`[...document.querySelectorAll('.quickopen__list .row')].some((r) => /notas\\.md/.test(r.textContent))`, 5000))
    const idx = await evaluate(`[...document.querySelectorAll('.quickopen__list .row')].findIndex((r) => /notas\\.md/.test(r.textContent))`)
    for (let i = 0; i < Math.max(0, idx); i++) await press('down')
    await press('cmd+enter')
    const editable = `document.querySelector('.preview .rich-md[contenteditable="true"]')`
    t.check('⌘⏎ abre el Markdown editable', await waitFor(`!!${editable}`, 6000), await evaluate(`document.querySelector('.preview')?.outerHTML.slice(0, 200) ?? 'sin preview'`))
    t.check('el encabezado lleva id para los #anchor', await evaluate(`document.querySelector('.rich-md h1')?.id === 'notas-de-prueba'`))
    t.check('el HTML crudo se muestra como su fuente', await evaluate(`/<details>/.test(document.querySelector('.rich-md .prose__raw')?.textContent ?? '')`))
    t.check('sin "Solo lectura"', !(await evaluate(`/Solo lectura/.test(document.querySelector('.preview__bar')?.textContent ?? '')`)))

    // Barra: los botones caben y se alinean en la franja.
    const bar = await evaluate(`(() => { const b = document.querySelector('.preview__bar').getBoundingClientRect(); const btns = [...document.querySelectorAll('.preview__bar button')].map((e) => e.getBoundingClientRect()); return { h: Math.round(b.height), right: Math.round(b.right), maxRight: Math.round(Math.max(...btns.map((r) => r.right))), centers: [...new Set(btns.map((r) => Math.round(r.top + r.height / 2)))] } })()`)
    t.check('la barra de formato cabe y sus botones están alineados', bar.maxRight <= bar.right && bar.centers.length === 1, JSON.stringify(bar))
    await api.screenshot(join(SHOTS, 'markdown-rich.png'))

    // Escribir al final del último párrafo: se guarda solo y lo demás queda igual, byte a byte.
    const last = await evaluate(`(() => { const ps = [...document.querySelectorAll('.rich-md p')]; const r = ps[ps.length - 1].getBoundingClientRect(); return { x: Math.round(r.right - 2), y: Math.round(r.top + r.height / 2) } })()`)
    await clickAt(last.x, last.y)
    await sleep(100)
    await press('cmd+right')
    await type(' Editado.')
    t.check('se guarda solo', await onDisk((d) => d.includes('Último párrafo. Editado.')), disk())
    t.check('lo que no se tocó queda idéntico', disk() === SOURCE.replace('Último párrafo.', 'Último párrafo. Editado.'), disk())

    // ⌘B dentro del editor: negrita, no el sidebar.
    const sidebar = await evaluate(`${MOD.ui}.then((m) => m.useUi.getState().sidebarCollapsed)`)
    await press('cmd+b')
    await type(' fuerte')
    await press('cmd+b')
    t.check('⌘B no pliega el sidebar', (await evaluate(`${MOD.ui}.then((m) => m.useUi.getState().sidebarCollapsed)`)) === sidebar)
    t.check('⌘B pone negrita y se guarda como **', await onDisk((d) => d.includes('**fuerte**')), disk())

    // Botón de la barra: lista de tareas sobre el párrafo actual.
    await evaluate(`document.querySelector('.preview__bar button[aria-label="Lista de tareas"]').click()`)
    t.check('la barra convierte el párrafo en tarea', await onDisk((d) => /- \[ \] Último párrafo/.test(d)), disk())
    t.check('el foco sigue en el editor', await evaluate(`!!document.activeElement?.closest('.rich-md')`))

    // Cambio en disco que no hizo el editor: se ve.
    writeFileSync(file, '# Otro\n\nCambiado afuera.\n')
    t.check('un cambio en disco ajeno se recarga', await waitFor(`/Cambiado afuera/.test(document.querySelector('.rich-md')?.textContent ?? '')`, 5000))
    await sleep(600)
    t.check('y no se pisa con lo de antes', disk() === '# Otro\n\nCambiado afuera.\n', disk())
    await api.screenshot(join(SHOTS, 'markdown-rich-reload.png'))

    // Conflicto: se escribe y, antes del autoguardado, otro cambia el archivo. Nada se pierde en silencio:
    // lo de disco se queda, la barra lo dice y guardar pregunta (Recargar trae lo de disco).
    const tail = await evaluate(`(() => { const ps = [...document.querySelectorAll('.rich-md p')]; const r = ps[ps.length - 1].getBoundingClientRect(); return { x: Math.round(r.right - 2), y: Math.round(r.top + r.height / 2) } })()`)
    await clickAt(tail.x, tail.y)
    await press('cmd+right')
    await type(' mío')
    writeFileSync(file, '# Otro\n\nDe un agente.\n')
    t.check('el cambio ajeno con cambios sin guardar abre la pregunta', await waitFor(`!!document.querySelector('.picker') && /cambió en disco/.test(document.body.textContent)`, 5000))
    t.check('y no pisa el archivo', disk() === '# Otro\n\nDe un agente.\n', disk())
    await api.screenshot(join(SHOTS, 'markdown-rich-conflict.png'))
    await evaluate(`[...document.querySelectorAll('.picker [role="option"]')].find((o) => /Recargar/.test(o.textContent))?.click()`)
    t.check('Recargar trae lo de disco', await waitFor(`/De un agente/.test(document.querySelector('.rich-md')?.textContent ?? '') && !/mío/.test(document.querySelector('.rich-md')?.textContent ?? '')`, 5000))
    t.check('sin el aviso después', await waitFor(`!/cambió en disco/.test(document.querySelector('.preview__bar')?.textContent ?? '')`, 3000))

    // Lo que hace Finder: `open` de un .md fuera de todo proyecto abre su carpeta como proyecto.
    const r = await evaluate(`${MOD.control}.then((m) => m.useControl.getState().dispatch({ id: 1, type: 'open', from: 'finder', args: { path: ${JSON.stringify(join(loose, 'suelto.md'))}, kind: 'file' } }))`)
    t.check('un .md suelto se abre (su carpeta pasa a ser proyecto)', r?.ok === true && r.result?.kind === 'preview', JSON.stringify(r))
    t.check('y se ve editable', await waitFor(`[...document.querySelectorAll('.rich-md')].some((e) => /Desde Finder/.test(e.textContent))`, 5000))
    await press('escape')
  } finally {
    const ids = await evaluate(`window.omni.invoke('project:list').then((r) => r.projects.filter((p) => ${JSON.stringify([root, loose])}.includes(p.locations[0]?.path)).map((p) => p.id))`).catch(() => [])
    for (const id of [projectId, ...ids].filter(Boolean)) await evaluate(`window.omni.invoke('project:remove', ${JSON.stringify(id)})`).catch(() => undefined)
    await evaluate(`${MOD.sessions}.then((m) => m.useSessions.getState().reloadProjects())`).catch(() => undefined)
    await closePanes(api, 1).catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
    rmSync(loose, { recursive: true, force: true })
  }
}
