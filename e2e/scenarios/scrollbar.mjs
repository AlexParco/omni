// Barra de scroll propia (styles/base.css): con "mostrar siempre las barras" de macOS, Chromium pintaba
// la del sistema, gris claro y gruesa. Se mide en el diálogo de Ajustes (lista larga con scroll): el
// canal ocupa 10 px y es transparente, la barra es la del token y no la del sistema.
export default async function (api, t) {
  const { evaluate, sleep, waitFor, press } = api
  await evaluate(`import('/src/core/commands/registry.ts').then((m) => m.commands.run('settings.open'))`)
  t.check('Ajustes abre', await waitFor(`!!document.querySelector('.overlay')`))
  await sleep(300)
  const m = await evaluate(`(() => {
    const el = [...document.querySelectorAll('.overlay *')].find((e) => { const s = getComputedStyle(e); return /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 4 })
    if (!el) return null
    const thumb = getComputedStyle(el, '::-webkit-scrollbar-thumb')
    return { gutter: el.offsetWidth - el.clientWidth - parseFloat(getComputedStyle(el).borderLeftWidth) - parseFloat(getComputedStyle(el).borderRightWidth), thumb: thumb.backgroundColor, track: getComputedStyle(el, '::-webkit-scrollbar-track').backgroundColor }
  })()`)
  const dump = JSON.stringify(m)
  t.check('hay una lista con scroll', m !== null, dump)
  // Con barras superpuestas (ajuste por defecto de macOS) el canal no ocupa espacio: 0 también vale.
  t.check('el canal mide 10 px (o 0 si macOS superpone las barras)', m && (m.gutter === 10 || m.gutter === 0), dump)
  t.check('canal transparente', m?.track === 'rgba(0, 0, 0, 0)', dump)
  t.check('barra con el color del token', m?.thumb === 'rgba(255, 255, 255, 0.1)', dump)
  if (process.env.E2E_SHOTS) {
    await api.parkMouse()
    await api.screenshot(`${process.env.E2E_SHOTS}/scrollbar-settings.png`)
  }
  await press('escape')
}
