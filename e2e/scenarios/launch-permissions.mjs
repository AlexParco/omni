// Ajustes → Agentes → "Sin pedir permisos": con el interruptor encendido, Claude Code se lanza con
// `--dangerously-skip-permissions` por defecto, y ⌥⏎ en el launcher lo abre pidiendo permisos (al revés
// que con el ajuste apagado). Se mide que el interruptor se alinee con los del resto de Ajustes.
import { ensurePane } from './_helpers.mjs'

const SETTINGS = `import('/src/store/settings.ts')`
const SESSIONS = `import('/src/store/sessions.ts')`
const REGISTRY = `import('/src/core/commands/registry.ts')`
const LABEL = 'Lanzar agentes sin pedir permisos'
const FLAG = '--dangerously-skip-permissions'
const sw = `document.querySelector('[role="switch"][aria-label="${LABEL}"]')`
const skip = `${SETTINGS}.then((m) => m.useSettings.getState().settings.skipPermissions)`
const newestClaude = `${SESSIONS}.then((m) => m.useSessions.getState().sessions.filter((x) => x.agent === 'claude').sort((a, b) => b.createdAt - a.createdAt)[0] ?? null)`

export default async function (api, t) {
  const { evaluate, sleep, waitFor, press } = api
  const original = await evaluate(skip)
  const setSkip = (v) => evaluate(`${SETTINGS}.then((m) => m.useSettings.getState().update({ skipPermissions: ${v} }))`)
  const launched = []
  const hints = []
  let skipOn = false
  /** Lanza Claude Code desde el launcher (⌥⏎ si `alt`) y devuelve la sesión nueva. */
  const launch = async (alt) => {
    const before = (await evaluate(newestClaude))?.id ?? null
    await evaluate(`${REGISTRY}.then((m) => m.commands.run('launcher.open'))`)
    await waitFor(`!!document.querySelector('.overlay')`)
    await api.type('Claude Code')
    await sleep(150)
    hints.push(await evaluate(`document.querySelector('.overlay')?.textContent.includes('⌥⏎ ' + (${JSON.stringify(skipOn)} ? 'pidiendo permisos' : 'sin pedir permisos'))`))
    await press(alt ? 'alt+enter' : 'enter')
    await waitFor(`${newestClaude}.then((s) => !!s && s.id !== ${JSON.stringify(before)})`, 5000)
    const s = await evaluate(newestClaude)
    launched.push(s.id)
    return s
  }
  await ensurePane(api)
  try {
    await setSkip(false)
    await evaluate(`${REGISTRY}.then((m) => m.commands.run('settings.open'))`)
    t.check('Ajustes muestra el interruptor apagado', await waitFor(`!!${sw} && ${sw}.getAttribute('aria-checked') === 'false'`))
    await evaluate(`${sw}.scrollIntoView({ block: 'center' })`)
    await evaluate(`${sw}.click()`)
    t.check('el clic enciende el ajuste', await waitFor(`${skip}.then((v) => v === true)`))

    const m = await evaluate(`(() => {
      const r = (el) => el.getBoundingClientRect()
      const s = r(${sw})
      const other = r(document.querySelector('[role="switch"][aria-label="Revivir las sesiones al reiniciar"]'))
      const text = r(${sw}.closest('.field').querySelector('.field__text'))
      return { w: Math.round(s.width), h: Math.round(s.height), right: Math.round(s.right), otherRight: Math.round(other.right), centerGap: Math.abs((s.top + s.height / 2) - (text.top + text.height / 2)) }
    })()`)
    const dump = JSON.stringify(m)
    t.check('interruptor de 32 × 18 alineado con los demás', m.w === 32 && m.h === 18 && m.right === m.otherRight, dump)
    t.check('centrado con el texto de su fila', m.centerGap <= 1, dump)
    if (process.env.E2E_SHOTS) {
      await api.parkMouse()
      // El interruptor anima el cambio: la captura espera a que termine.
      await sleep(500)
      await api.screenshot(`${process.env.E2E_SHOTS}/launch-permissions-settings.png`)
    }
    await press('escape')
    await sleep(200)

    // Encendido: ⏎ lanza sin permisos; el pie del launcher ofrece ⌥⏎ "pidiendo permisos".
    skipOn = true
    const a = await launch(false)
    t.check('con el ajuste, ⏎ lanza con --dangerously-skip-permissions', a.args?.includes(FLAG) === true, JSON.stringify(a.args))
    const b = await launch(true)
    t.check('con el ajuste, ⌥⏎ lanza pidiendo permisos', !(b.args ?? []).includes(FLAG), JSON.stringify(b.args))

    // Apagado: vuelve el comportamiento de siempre.
    await setSkip(false)
    skipOn = false
    const c = await launch(false)
    t.check('sin el ajuste, ⏎ lanza normal', !(c.args ?? []).includes(FLAG), JSON.stringify(c.args))
    const d = await launch(true)
    t.check('sin el ajuste, ⌥⏎ lanza sin permisos', d.args?.includes(FLAG) === true, JSON.stringify(d.args))
    t.check('el pie del launcher dice qué hace ⌥⏎ según el ajuste', hints.every(Boolean), JSON.stringify(hints))
  } finally {
    // `closePanes` solo cierra shells; estas sesiones las creó el test, se matan directo.
    for (const id of launched) await evaluate(`${SESSIONS}.then((m) => m.useSessions.getState().kill(${JSON.stringify(id)}))`)
    await sleep(300)
    await setSkip(original)
  }
}
