import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { useEffect, useMemo, useRef, type JSX } from 'react'
import { usePreview, type PreviewDoc } from '@/store/preview'
import { isAllowedUri } from '@/store/preview-logic'
import { imageSrc } from './markdown'
import { registerRichEditor, type RichFormat } from './preview-host'
import { richExtensions, richMarkdown, type LoadedMarkdown } from './rich-markdown'

/** Espera tras la última tecla antes de escribir el archivo: guarda solo, sin ⌘S. */
const SAVE_DELAY_MS = 300

interface Props {
  sessionId: string
  doc: PreviewDoc
}

/** Aplica un formato con el foco en el editor (comandos `markdown.*`, barra y atajos de la capa `markdown`). */
function applyFormat(editor: Editor, kind: RichFormat): void {
  const chain = editor.chain().focus()
  if (kind === 'bold') chain.toggleBold().run()
  else if (kind === 'italic') chain.toggleItalic().run()
  else if (kind === 'code') chain.toggleCode().run()
  else if (kind === 'strike') chain.toggleStrike().run()
  else if (kind === 'heading') chain.toggleHeading({ level: 2 }).run()
  else if (kind === 'bulletList') chain.toggleBulletList().run()
  else if (kind === 'taskList') chain.toggleTaskList().run()
  else chain.toggleCodeBlock().run()
}

/**
 * Markdown editable sobre el documento ya pintado, como Orca (ARCHITECTURE §3.20). El store es la fuente
 * de verdad del archivo (`doc.text`, `mtime`, `changedOnDisk`); esta vista solo lo pinta y le manda lo
 * editado: guarda sola (`SAVE_DELAY_MS`) conservando el texto de los bloques que no cambiaron, y si el
 * archivo no se puede guardar igual que estaba (`LoadedMarkdown.editable`) queda en solo lectura.
 */
export function RichMarkdownView({ sessionId, doc }: Props): JSX.Element {
  const { workspaceId, workspacePath, path } = doc
  const extensions = useMemo(
    () =>
      richExtensions((src) => {
        const url = imageSrc({ workspaceId, workspacePath, docPath: path }, src)
        return isAllowedUri(url) ? url : ''
      }),
    [workspaceId, workspacePath, path]
  )
  const loaded = useRef<LoadedMarkdown | null>(null)
  // Texto que el editor ya refleja (cargado o mandado a guardar): `doc.text` igual a este no se vuelve a pintar.
  const shown = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** Manda a guardar lo que tiene el editor; sin cambios no escribe, salvo `force` (el usuario pidió pisar el disco). */
  const flush = (editor: Editor, force = false): void => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    const file = loaded.current
    if (!file?.editable) return
    const out = richMarkdown.save(editor.getJSON(), file)
    if (out === shown.current && !force) return
    shown.current = out
    void usePreview
      .getState()
      .save(sessionId, out, force)
      .then((ok) => {
        // No se escribió (cambió en disco y se preguntó, o error): el próximo intento tiene que volver a mandarlo.
        if (!ok && shown.current === out) shown.current = null
      })
  }

  const editor = useEditor(
    {
      extensions,
      editable: false,
      editorProps: { attributes: { class: 'prose rich-md', 'data-selectable': '', spellcheck: 'false' } },
      onUpdate: ({ editor: e }) => {
        usePreview.getState().markUnsaved(sessionId)
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => flush(e), SAVE_DELAY_MS)
      }
    },
    [extensions]
  )

  // Texto del archivo que el editor no refleja (abrir, cambio en disco ajeno, Recargar): se pinta y se decide si se puede editar.
  useEffect(() => {
    // Con cambios sin guardar el editor va por delante: un texto nuevo ahí es un guardado propio que terminó.
    if (!editor || doc.text === null || doc.text === shown.current || doc.unsaved) return
    // El store solo trae otro texto sin cambios pendientes, o porque el usuario eligió descartarlos.
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    const file = richMarkdown.load(doc.text)
    loaded.current = file
    shown.current = doc.text
    editor.commands.setContent(file.doc, { emitUpdate: false })
    editor.setEditable(file.editable, false)
    usePreview.getState().setEditable(sessionId, file.editable)
  }, [editor, doc.text, doc.unsaved, sessionId])

  // Lo pendiente se escribe al desmontar (cambio de tab, cerrar el pane); comandos y overlays encuentran el editor.
  useEffect(() => {
    if (!editor) return
    registerRichEditor(sessionId, { format: (kind) => applyFormat(editor, kind), save: (force) => flush(editor, force) })
    return () => {
      registerRichEditor(sessionId, null)
      if (timer.current !== null) flush(editor)
    }
    // `flush` cierra sobre refs y valores fijos de este editor: no hace falta rehacer el efecto por él.
  }, [editor, sessionId])

  return <EditorContent editor={editor} />
}
