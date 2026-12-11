/**
 * Raíces de los panes de vista previa montados, por id de sesión: el store enfoca la raíz al entrar
 * al pane (espejo de `focusBrowserRoot` en el navegador). Sin React ni stores: lo usan ambos.
 */
const roots = new Map<string, HTMLElement>()

export function registerPreviewPane(id: string, root: HTMLElement): void {
  roots.set(id, root)
}

export function unregisterPreviewPane(id: string, root: HTMLElement): void {
  if (roots.get(id) === root) roots.delete(id)
}

/** Enfoca la raíz del pane si está montado; `false` si no (el pane enfocará al montar). */
export function focusPreviewRoot(id: string): boolean {
  const root = roots.get(id)
  if (!root) return false
  root.focus()
  return true
}

/** Lo que comandos y overlays necesitan del Markdown editable de un pane (ARCHITECTURE §3.20). */
export interface RichEditorHandle {
  /** Aplica un formato con el foco en el editor. */
  format(kind: RichFormat): void
  /**
   * Escribe ya lo que tiene el editor. `force` pisa un cambio en disco ajeno (lo elige el usuario en
   * `confirmOverwriteDoc`); sin él, un archivo cambiado en disco no se escribe y se pregunta.
   */
  save(force: boolean): void
}

/** Formatos del Markdown editable: la barra muestra los de bloque y los de texto más usados. */
export type RichFormat = 'bold' | 'italic' | 'code' | 'strike' | 'heading' | 'bulletList' | 'taskList' | 'codeBlock'

const richEditors = new Map<string, RichEditorHandle>()

/** El editor de la sesión montó (o se fue con `null`). */
export function registerRichEditor(id: string, handle: RichEditorHandle | null): void {
  if (handle) richEditors.set(id, handle)
  else richEditors.delete(id)
}

/** Editor montado de la sesión; `undefined` si el pane no muestra Markdown. */
export function richEditorOf(id: string): RichEditorHandle | undefined {
  return richEditors.get(id)
}
