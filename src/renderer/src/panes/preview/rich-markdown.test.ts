import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { headingIds, isFaithful, RichMarkdown } from './rich-markdown'

const rich = new RichMarkdown()
/** Abre y guarda sin tocar nada, como el pane al cargar. */
const roundTrip = (src: string): string => rich.serializePreserving(rich.parse(src), rich.index(src))
const repo = (f: string): string => readFileSync(resolve(__dirname, '../../../../..', f), 'utf8')

describe('RichMarkdown.serializePreserving', () => {
  it.each(['README.md', 'DESIGN.md', 'ARCHITECTURE.md', 'CLAUDE.md'])('%s: abrir y guardar sin tocar deja el archivo idéntico', (f) => {
    const src = repo(f)
    expect(roundTrip(src)).toBe(src)
  })

  it('conserva los espacios entre bloques: sin línea en blanco, varias, y el final del archivo', () => {
    const src = '# T\ntexto pegado\n\n\n\notro\n<details>\n<summary>x</summary>\n\nadentro\n</details>'
    expect(roundTrip(src)).toBe(src)
  })

  it('los bloques sin tocar conservan su texto exacto (líneas cortadas, tablas, escapes)', () => {
    const src = 'Una línea\ncortada a mano con snake_case.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- uno\n- dos\n'
    expect(roundTrip(src)).toBe(src)
  })

  it('editar un párrafo reescribe solo ese párrafo', () => {
    const src = '# Título\n\nPrimer\npárrafo.\n\nSegundo párrafo.\n'
    const doc = rich.parse(src)
    const second = doc.content?.[2] as JSONContent
    second.content = [{ type: 'text', text: 'Segundo editado.' }]
    expect(rich.serializePreserving(doc, rich.index(src))).toBe('# Título\n\nPrimer\npárrafo.\n\nSegundo editado.\n')
  })

  it('el HTML crudo se conserva tal cual, en bloque y en línea', () => {
    const src = '<details>\n<summary>Más</summary>\n\nadentro\n</details>\n\nPulsa <kbd>⌘K</kbd> y listo.\n'
    const doc = rich.parse(src)
    expect(JSON.stringify(doc)).toContain('rawHtmlInline')
    const p = doc.content?.at(-1) as JSONContent
    p.content = [...(p.content ?? []), { type: 'text', text: ' Más.' }]
    const out = rich.serializePreserving(doc, rich.index(src))
    expect(out).toContain('Pulsa <kbd>⌘K</kbd> y listo. Más.')
    expect(out).toContain('<details>')
  })

  it('el texto editado no se llena de entidades: a -> b & c', () => {
    const doc: JSONContent = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a -> b & c, x < y, <tag>' }] }] }
    expect(rich.serializePreserving(doc, rich.index(''))).toBe('a -> b & c, x < y, &lt;tag>\n')
  })

  it('una definición de enlace no se pierde al editar el párrafo que la precede', () => {
    const src = 'Ver [docs][d].\n\n[d]: https://example.com\n'
    const doc = rich.parse(src)
    ;(doc.content?.[0] as JSONContent).content = [{ type: 'text', text: 'Otro texto.' }]
    const out = rich.serializePreserving(doc, rich.index(src))
    expect(out).toContain('Otro texto.')
    expect(out).toContain('[d]: https://example.com')
  })

  it('isFaithful detecta contenido perdido', () => {
    expect(isFaithful('a\n\nb', 'a\nb\n')).toBe(true)
    expect(isFaithful('a b', 'a')).toBe(false)
  })
})

describe('RichMarkdown.load / save', () => {
  it('un archivo con \\r\\n se edita y conserva sus fines de línea', () => {
    const src = '# T\r\n\r\nUno\r\ndos.\r\n\r\n- a\r\n- b\r\n'
    const loaded = rich.load(src)
    expect(loaded.editable).toBe(true)
    expect(rich.save(loaded.doc, loaded)).toBe(src)
  })

  it('fines de línea mezclados: solo lectura', () => {
    expect(rich.load('# T\r\n\nUno\n').editable).toBe(false)
  })
})

describe('headingIds', () => {
  it('encabezados repetidos llevan -1, -2 como en GitHub', () => {
    const doc = rich.schema.nodeFromJSON(rich.parse('# Uso\n\n## Uso\n\n# Uso\n'))
    const ids = headingIds(doc)
      .find()
      .map((d) => (d as unknown as { type: { attrs: { id: string } } }).type.attrs.id)
    expect(ids).toEqual(['uso', 'uso-1', 'uso-2'])
  })
})
