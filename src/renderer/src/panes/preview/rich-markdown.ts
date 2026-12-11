import { Extension, getSchema, mergeAttributes, Node, type AnyExtension, type JSONContent } from '@tiptap/core'
import { Image } from '@tiptap/extension-image'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { MarkdownManager } from '@tiptap/markdown'
import type { Node as PmNode, Schema } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { Marked, type marked } from 'marked'
import { StarterKit } from '@tiptap/starter-kit'
import { slugify } from '@/store/preview-logic'

/**
 * Editor rich de Markdown (ARCHITECTURE §3.20): el esquema de TipTap, el puente Markdown ↔ documento y
 * el guardado que conserva el archivo. Sin DOM ni React: se prueba en Node.
 *
 * Por qué no basta con `serialize`: TipTap reescribe todo el archivo (une líneas cortadas a mano,
 * rellena tablas, escapa `_`, `<`…), y un `.md` con historia en git quedaría irreconocible tras
 * cambiar una coma. `serializePreserving` reusa el texto original de cada bloque que no cambió y solo
 * reescribe los editados; `isFaithful` dice si abrir y guardar sin tocar nada devuelve el mismo
 * contenido, y si no, el pane abre solo lectura.
 */

/** `token` de marked tal como lo entrega TipTap: solo lo que se lee aquí. */
interface HtmlToken {
  block?: boolean
  raw?: string
  text?: string
}

/** HTML de bloque (`<details>`, `<p align>`…): se guarda tal cual y se muestra como su fuente, sin ejecutarlo. */
export const RawHtmlBlock = Node.create({
  name: 'rawHtmlBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { html: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'pre[data-raw-html]', getAttrs: (el) => ({ html: el.textContent ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['pre', mergeAttributes(HTMLAttributes, { 'data-raw-html': '', class: 'prose__raw' }), String(node.attrs.html)]
  },
  markdownTokenName: 'html',
  parseMarkdown: (token: HtmlToken) => (token.block ? { type: 'rawHtmlBlock', attrs: { html: (token.raw ?? token.text ?? '').replace(/\s+$/, '') } } : []),
  renderMarkdown: (node: JSONContent) => String(node.attrs?.html ?? '')
})

/** HTML en línea (`<kbd>⌘</kbd>`, `<br>`): mismo trato que el de bloque, dentro del párrafo. */
export const RawHtmlInline = Node.create({
  name: 'rawHtmlInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { html: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'code[data-raw-html]', getAttrs: (el) => ({ html: el.textContent ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['code', mergeAttributes(HTMLAttributes, { 'data-raw-html': '', class: 'prose__raw' }), String(node.attrs.html)]
  },
  renderMarkdown: (node: JSONContent) => String(node.attrs?.html ?? '')
})

/** Métodos internos de `MarkdownManager` 3.33.1 que se reemplazan por instancia (la versión está fija en package.json). */
interface ManagerInternals {
  parseHTMLToken(token: HtmlToken): JSONContent | JSONContent[] | null
  encodeTextForMarkdown(text: string, node: JSONContent, parent?: JSONContent): string
  escapeMarkdownSyntax(text: string): string
  codeTypes: Set<string>
}

/**
 * Ajusta una instancia de `MarkdownManager` a lo que el guardado necesita. TipTap 3.33.1 no da opciones
 * para ninguna de las dos cosas, y son métodos privados: si una versión nueva los quita, esto falla al
 * crear el editor (y en los tests) en vez de guardar mal en silencio.
 * - El HTML en línea (`<kbd>`) se queda como `rawHtmlInline`: TipTap no lo pasa por los handlers de extensión.
 * - Del texto solo se escapa lo que marked volvería a leer como etiqueta o entidad; TipTap codifica todo
 *   `<`, `>` y `&`, y `a -> b` quedaría `a -&gt; b`.
 */
function adapt(manager: MarkdownManager): void {
  const internals = manager as unknown as ManagerInternals
  for (const name of ['parseHTMLToken', 'encodeTextForMarkdown', 'escapeMarkdownSyntax'] as const) {
    if (typeof internals[name] !== 'function') throw new Error(`@tiptap/markdown cambió: falta MarkdownManager.${name}`)
  }
  const parseHtml = internals.parseHTMLToken.bind(manager)
  internals.parseHTMLToken = (token) => {
    if (token.block) return parseHtml(token)
    const html = token.raw ?? token.text ?? ''
    return html ? { type: 'rawHtmlInline', attrs: { html } } : null
  }
  internals.encodeTextForMarkdown = (text, node, parent) => {
    const marks = node.marks ?? []
    const inCode = (parent?.type !== undefined && internals.codeTypes.has(parent.type)) || marks.some((m) => internals.codeTypes.has(m.type))
    if (inCode) return text
    return internals.escapeMarkdownSyntax(text.replace(/&(?=#?\w+;)/g, '&amp;').replace(/<(?=[A-Za-z/!?])/g, '&lt;'))
  }
}

/** `id` de cada encabezado como en GitHub (`titulo`, `titulo-1`…): los enlaces `#seccion` llegan a él. Exportado para tests. */
export function headingIds(doc: PmNode): DecorationSet {
  const seen = new Map<string, number>()
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return true
    const base = slugify(node.textContent)
    if (base) {
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { id: n > 0 ? `${base}-${n}` : base }))
    }
    return false
  })
  return DecorationSet.create(doc, decorations)
}

/** Pone los `id` de los encabezados como decoraciones: se recalculan con cada cambio y no van al archivo. */
const HeadingIds = Extension.create({
  name: 'headingIds',
  addProseMirrorPlugins() {
    return [new Plugin({ props: { decorations: (state) => headingIds(state.doc) } })]
  }
})

/**
 * Extensiones del editor. `resolveSrc` lleva las imágenes relativas al protocolo `omni-file://` al
 * pintarlas; el Markdown guarda el `src` original.
 */
export function richExtensions(resolveSrc: (src: string) => string = (src) => src): AnyExtension[] {
  return [
    StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
    HeadingIds,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit,
    Image.extend({
      renderHTML({ HTMLAttributes }) {
        return ['img', mergeAttributes(HTMLAttributes, { src: resolveSrc(String(HTMLAttributes.src ?? '')) })]
      }
    }),
    RawHtmlBlock,
    RawHtmlInline
  ]
}

/** Un bloque del archivo: su clave (el nodo normalizado) y su texto original tal cual. */
interface SourceBlock {
  key: string
  /** Texto original del bloque y de lo sin nodo que le sigue (`[x]: url`), sin el espacio final. */
  text: string
  /** Lo sin nodo que le seguía: si el bloque se edita o se borra, va al final del archivo. */
  tail: string[]
  /** Espacio original hasta el token siguiente (o hasta el final del archivo). */
  gap: string
  /** Posición entre los tokens con contenido: dos bloques seguidos en el archivo tienen órdenes seguidos. */
  order: number
}

/** Texto original de cada bloque de un archivo, para reusarlo al guardar. */
export interface SourceIndex {
  /** Texto sin nodo antes del primer bloque. */
  head: string[]
  blocks: SourceBlock[]
  /** Orden del último token con contenido: el bloque que lo tiene conserva el final del archivo. */
  lastOrder: number
}

/** Clave estable de un nodo de bloque: el JSON que produce el esquema (con los atributos por defecto). */
function keyOf(schema: Schema, node: JSONContent): string {
  return JSON.stringify(schema.nodeFromJSON(node).toJSON())
}

/** Un archivo abierto en el editor: lo que hace falta para pintarlo y para guardarlo igual que estaba. */
export interface LoadedMarkdown {
  doc: JSONContent
  index: SourceIndex
  /** Fin de línea del archivo: se trabaja con `\n` y se restaura al guardar. */
  eol: '\n' | '\r\n'
  /** Abrir y guardar sin tocar devuelve el mismo contenido (`isFaithful`) y los fines de línea no están mezclados. */
  editable: boolean
}

/** Puente Markdown ↔ documento de un esquema dado; lo comparten el pane y los tests. */
export class RichMarkdown {
  readonly manager: MarkdownManager
  readonly schema: Schema

  /**
   * Con su propio `Marked`: sin él TipTap registra sus tokenizers en el `marked` global, y cada instancia
   * nueva los vuelve a apilar.
   */
  constructor(extensions: AnyExtension[] = richExtensions()) {
    // TipTap tipa la opción como el `marked` global, pero solo usa lo que también tiene una instancia de `Marked`.
    this.manager = new MarkdownManager({ extensions, marked: new Marked() as unknown as typeof marked })
    adapt(this.manager)
    this.schema = getSchema(extensions)
  }

  /** Abre un archivo: marked trabaja con `\n`, así que un `\r\n` se normaliza aquí y se devuelve en `save`. */
  load(src: string): LoadedMarkdown {
    const eol = src.includes('\r\n') ? '\r\n' : '\n'
    const lf = eol === '\n' ? src : src.replace(/\r\n/g, '\n')
    const mixed = eol === '\r\n' && /(^|[^\r])\n/.test(src)
    const index = this.index(lf)
    const doc = this.parse(lf)
    return { doc, index, eol, editable: !mixed && isFaithful(lf, this.serializePreserving(doc, index)) }
  }

  /** Texto a escribir para el documento editado de un archivo abierto con `load`. */
  save(doc: JSONContent, loaded: LoadedMarkdown): string {
    const out = this.serializePreserving(doc, loaded.index)
    return loaded.eol === '\n' ? out : out.replace(/\n/g, '\r\n')
  }

  /** Documento (JSON) del texto Markdown, ya normalizado por el esquema. */
  parse(src: string): JSONContent {
    return this.schema.nodeFromJSON(this.manager.parse(src)).toJSON() as JSONContent
  }

  /**
   * Índice de bloques del archivo: cada token de primer nivel con un solo nodo, con su texto y el
   * espacio que lo separa del siguiente. Las definiciones de enlaces (`[x]: url`) se agregan a cada
   * bloque al parsearlo, así un `[a][x]` sale igual que en el documento completo; ellas mismas no
   * generan nodo y viajan con el bloque anterior.
   */
  index(src: string): SourceIndex {
    const tokens = this.manager.instance.lexer(src)
    const defs = tokens
      .filter((t) => t.type === 'def')
      .map((t) => t.raw.trim())
      .join('\n')
    const index: SourceIndex = { head: [], blocks: [], lastOrder: -1 }
    let cursor = 0
    let order = -1
    // Bloque que espera saber dónde empieza el token siguiente para cerrar su `gap`.
    let open: { block: SourceBlock; end: number } | null = null
    for (const token of tokens) {
      const at = src.indexOf(token.raw, cursor)
      const start = at < 0 ? cursor : at
      cursor = start + token.raw.length
      const raw = token.raw.replace(/\s+$/, '')
      if (token.type === 'space' || raw.trim() === '') continue
      const end = start + raw.length
      const nodes = token.type === 'def' ? [] : (this.manager.parse(defs ? `${raw}\n\n${defs}\n` : raw).content ?? [])
      if (nodes.length === 0 && open) {
        // Sin nodo propio: se pega al bloque abierto con su separación original.
        open.block.text += `${src.slice(open.end, start)}${raw}`
        open.block.tail.push(raw)
        open.end = end
        continue
      }
      if (open) open.block.gap = src.slice(open.end, start)
      open = null
      order += 1
      if (nodes.length === 0) index.head.push(raw)
      else if (nodes.length === 1) {
        const block: SourceBlock = { key: keyOf(this.schema, nodes[0]), text: raw, tail: [], gap: '', order }
        index.blocks.push(block)
        open = { block, end }
      }
      // Un token que da varios nodos no se puede repartir: esos bloques se reescriben al guardar.
    }
    if (open) open.block.gap = src.slice(open.end)
    index.lastOrder = order
    return index
  }

  /**
   * Markdown del documento conservando el texto original de los bloques que no cambiaron (`index` del
   * archivo tal como se abrió) y el espacio entre dos de ellos que siguen juntos: un archivo sin tocar
   * sale idéntico. Lo nuevo o editado se separa con una línea en blanco. Lo sin nodo de un bloque que
   * cambió o desapareció se agrega al final: un `[x]: url` no se pierde por editar el párrafo de arriba.
   */
  serializePreserving(doc: JSONContent, index: SourceIndex): string {
    const pool = new Map<string, SourceBlock[]>()
    for (const block of index.blocks) pool.set(block.key, [...(pool.get(block.key) ?? []), block])
    const used = new Set<SourceBlock>()
    const parts: Array<{ text: string; block?: SourceBlock }> = []
    for (const node of doc.content ?? []) {
      const block = pool.get(keyOf(this.schema, node))?.shift()
      if (block) used.add(block)
      const text = block ? block.text : this.manager.serialize({ type: 'doc', content: [node] }).trim()
      if (text !== '') parts.push({ text, block })
    }
    const orphans = index.blocks.filter((b) => !used.has(b)).flatMap((b) => b.tail)
    let out = index.head.length ? `${index.head.join('\n\n')}\n\n` : ''
    parts.forEach((part, i) => {
      const next = parts[i + 1]
      out += part.text
      if (next) out += part.block && next.block && next.block.order === part.block.order + 1 ? part.block.gap : '\n\n'
    })
    if (orphans.length) return `${out === '' ? '' : `${out}\n\n`}${orphans.join('\n\n')}\n`
    const last = parts[parts.length - 1]
    if (!last) return out
    return out + (last.block && last.block.order === index.lastOrder ? last.block.gap : '\n')
  }
}

/** Mismo contenido salvo espacios y saltos de línea (lo único que `serializePreserving` normaliza entre bloques). */
export function isFaithful(src: string, out: string): boolean {
  const strip = (s: string): string => s.replace(/\s+/g, '')
  return strip(src) === strip(out)
}

/**
 * El puente que usa el pane: uno solo para todos. Parsear y guardar no dependen de dónde vive el archivo
 * (eso solo cambia cómo se pintan las imágenes, en las extensiones de cada editor).
 */
export const richMarkdown = new RichMarkdown()
