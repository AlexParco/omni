// OSC 52: un programa de la terminal copia al portapapeles del Mac (Claude Code al seleccionar con el
// mouse, vim o tmux por SSH). Se emite la secuencia con printf desde un shell y se lee el portapapeles
// real con pbpaste; el del usuario se guarda antes y se repone al final.
import { execFileSync } from 'node:child_process'
import { closePanes, ensurePane } from './_helpers.mjs'

const pbpaste = () => execFileSync('pbpaste', { encoding: 'utf8' })
const pbcopy = (text) => execFileSync('pbcopy', { input: text })
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')
const focused = `import('/src/store/layout.ts').then((m) => { const st = m.useLayout.getState(); const tab = st.tabs.find((x) => x.id === document.querySelector('.layout')?.dataset.tabId); return tab ? m.leaves(tab.root).find((l) => l.id === tab.focusedPaneId)?.sessionId : null })`

export default async function (api, t) {
  const { evaluate, sleep } = api
  const original = pbpaste()
  await ensurePane(api)
  const id = await evaluate(focused)
  const run = (cmd) => evaluate(`window.omni.send('session:write', ${JSON.stringify(id)}, ${JSON.stringify(cmd + '\r')})`)
  /** Espera hasta que el portapapeles valga `want` (pbpaste desde node, sin pasar por el renderer). */
  const clipboardIs = async (want, ms = 3000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (pbpaste() === want) return true
      await sleep(100)
    }
    return false
  }
  try {
    pbcopy('antes-del-test')
    const text = 'ruta/año ✅ copiada por OSC 52'
    await run(`printf '\\033]52;c;${b64(text)}\\a'`)
    t.check('OSC 52 escribe el portapapeles del Mac (UTF-8)', await clipboardIs(text), JSON.stringify(pbpaste()))

    // Terminada en ST (ESC \) en vez de BEL, como la manda tmux.
    await run(`printf '\\033]52;;${b64('con ST')}\\033\\\\'`)
    t.check('también con ST y sin selección explícita', await clipboardIs('con ST'), JSON.stringify(pbpaste()))

    // La consulta no lee ni toca el portapapeles.
    pbcopy('intacto')
    await run(`printf '\\033]52;c;?\\a'`)
    await sleep(600)
    t.check('la consulta "?" no toca el portapapeles', pbpaste() === 'intacto', JSON.stringify(pbpaste()))

    t.check('⌥+arrastre fuerza la selección nativa', await evaluate(`import('/src/panes/terminal/terminal-host.ts').then((m) => m.getTerminal(${JSON.stringify(id)})?.term.options.macOptionClickForcesSelection === true)`))
  } finally {
    pbcopy(original)
    await api.click('.pane')
    await closePanes(api, 1)
  }
}
