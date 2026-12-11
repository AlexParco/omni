import { create } from 'zustand'
import { externalUrl } from '@shared/url'
import { omni } from '@/lib/omni'
import { useDocs } from './docs'
import { baseName, hostOf, isExternal, isInside, kindOf, normalizePath, resolveRelative, splitHref, stepZoom, type PreviewKind } from './preview-logic'
import { useSessions } from './sessions'
import { useUi } from './ui'

/** Cuánto dura el aviso de la franja ("Enlace copiado"). */
const NOTICE_MS = 3000

/** Estado de un pane de vista previa (ARCHITECTURE §3.20), por id de sesión. */
export interface PreviewDoc {
  sessionId: string
  workspaceId: string
  workspacePath: string
  /** Ruta absoluta del archivo que se muestra ahora (puede diferir de `args[0]` tras seguir enlaces). */
  path: string
  kind: PreviewKind
  /** Rutas anteriores (seguir un enlace apila; `back` desapila). */
  history: string[]
  /** Fuente Markdown tal como está en disco (leída o escrita aquí); `null` para imágenes, PDF o mientras carga. */
  text: string | null
  /** `mtime` de `text` en disco: un `file:changed` con uno igual o menor es el eco de lo propio. */
  mtime: number | null
  /** El editor ya pintó `text` y decidió: `true` editable, `false` solo lectura; `null` mientras no. */
  editable: boolean | null
  /** El editor tiene cambios que todavía no están en disco: un cambio ajeno no los pisa. */
  unsaved: boolean
  /** Cambió en disco con cambios sin guardar: no se autoguarda hasta que el usuario elija (`confirmOverwriteDoc`). */
  changedOnDisk: boolean
  /** Sube con cada cambio en disco: rompe la caché de `<img>` e `<iframe>`. */
  version: number
  /** Zoom de una imagen; `null` = ajustar al pane. */
  zoom: number | null
  /** Tamaño natural de la imagen, cuando ya cargó. */
  dims: { width: number; height: number } | null
  /** Zoom efectivo con la imagen ajustada (ancho pintado / natural), medido por el pane. */
  fitScale: number
  error: string | null
  /** Aviso transitorio en la franja. */
  notice: string | null
  /** Fragmento al que ir cuando el documento termine de pintarse. */
  pendingHash: string | null
}

interface PreviewState {
  docs: Record<string, PreviewDoc>
  /** Arranca (o retoma) el doc de una sesión `preview` y vigila su archivo. */
  open(sessionId: string): Promise<void>
  /** El pane se desmontó: deja de vigilar; si la sesión murió, olvida el doc. */
  close(sessionId: string): void
  /**
   * Vuelve a leer el archivo. Si mientras tanto el editor juntó cambios sin guardar, no los pisa: marca
   * `changedOnDisk`. `force` (Recargar en `confirmOverwriteDoc`) descarta esos cambios.
   */
  reload(sessionId: string, force?: boolean): Promise<void>
  /**
   * `file:changed` de main: recarga los panes que muestran esa ruta, salvo el eco de lo que escribieron
   * ellos (`mtime`) y los que tienen cambios sin guardar (esos quedan en `changedOnDisk`). Suscripción única.
   */
  fileChanged(workspaceId: string, path: string, mtime: number): void
  /** El editor del pane tiene cambios todavía no escritos. */
  markUnsaved(sessionId: string): void
  /** El editor pintó el texto y decidió si se puede editar (§3.20). */
  setEditable(sessionId: string, editable: boolean): void
  /**
   * Escribe `text` en el archivo del pane y lo deja como el texto conocido. Con `changedOnDisk` y sin
   * `force` no escribe: abre `confirmOverwriteDoc` y devuelve `false`. Un error queda en la franja.
   */
  save(sessionId: string, text: string, force?: boolean): Promise<boolean>
  /** Muestra otro archivo del workspace en el mismo pane (apila el actual en el historial). */
  navigate(sessionId: string, absPath: string, hash?: string): Promise<void>
  back(sessionId: string): Promise<void>
  /** Clic en un enlace del documento: ancla, archivo del workspace, o externo (al portapapeles). */
  followLink(sessionId: string, href: string): Promise<void>
  zoomIn(sessionId: string): void
  zoomOut(sessionId: string): void
  zoomReset(sessionId: string): void
  setDims(sessionId: string, dims: { width: number; height: number } | null): void
  setFitScale(sessionId: string, scale: number): void
  notify(sessionId: string, text: string): void
  clearHash(sessionId: string): void
  /** `preview.toggle`: desde un preview abre (o enfoca) el editor del mismo archivo al lado, y al revés. */
  toggle(sessionId: string): Promise<void>
}

const sessions = useSessions.getState

/** Aviso que se borra solo. */
const noticeTimers = new Map<string, ReturnType<typeof setTimeout>>()

function errorText(e: unknown, fallback: string): string {
  const msg = e instanceof Error ? e.message : String(e)
  // Electron antepone "Error invoking remote method 'x': Error: " al mensaje de main.
  const clean = msg.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  return clean || fallback
}

/** Lee el archivo según su tipo: el Markdown como texto; imágenes y PDF los sirve el protocolo. */
async function readInto(doc: PreviewDoc): Promise<Partial<PreviewDoc>> {
  if (doc.kind !== 'md') return { text: null, mtime: null, error: null }
  try {
    const { text, mtime } = await omni.invoke('file:read', doc.workspaceId, doc.path)
    return { text, mtime, error: null }
  } catch (e) {
    return { text: null, mtime: null, error: errorText(e, 'No se pudo leer el archivo') }
  }
}

/** Ediciones por pane: un guardado que termina tras otra tecla no da el editor por limpio. */
const edits = new Map<string, number>()

function patch(set: (fn: (s: PreviewState) => Partial<PreviewState>) => void, id: string, p: Partial<PreviewDoc>): void {
  set((s) => {
    const doc = s.docs[id]
    return doc ? { docs: { ...s.docs, [id]: { ...doc, ...p } } } : {}
  })
}

/** Suscripción única a `file:changed` (se abre con el primer doc y se cierra con el último). */
let offChanged: (() => void) | null = null

function ensureWatching(): void {
  if (offChanged) return
  offChanged = omni.on('file:changed', (workspaceId, path, mtime) => usePreview.getState().fileChanged(workspaceId, path, mtime))
}

function stopWatchingIfIdle(docs: Record<string, PreviewDoc>): void {
  if (Object.keys(docs).length > 0 || !offChanged) return
  offChanged()
  offChanged = null
}

function watch(workspaceId: string, path: string): void {
  ensureWatching()
  void omni.invoke('file:watch', workspaceId, path).catch(() => undefined)
}
function unwatch(workspaceId: string, path: string): void {
  void omni.invoke('file:unwatch', workspaceId, path).catch(() => undefined)
}

/** Lo que se reinicia al mostrar otro archivo en el mismo pane. */
const FRESH: Partial<PreviewDoc> = { text: null, mtime: null, editable: null, unsaved: false, changedOnDisk: false, zoom: null, dims: null, error: null }

/** Lee el archivo actual del pane y lo deja en el doc, salvo que entretanto el pane ya muestre otro. */
async function load(sessionId: string): Promise<void> {
  const doc = usePreview.getState().docs[sessionId]
  if (!doc) return
  const read = await readInto(doc)
  if (usePreview.getState().docs[sessionId]?.path === doc.path) patch(usePreview.setState, sessionId, read)
}

export const usePreview = create<PreviewState>((set, get) => ({
  docs: {},

  async open(sessionId) {
    const existing = get().docs[sessionId]
    if (existing) {
      // Remontaje (cambio de tab, zoom, split): se retoma donde estaba y se vuelve a vigilar.
      watch(existing.workspaceId, existing.path)
      await get().reload(sessionId)
      return
    }
    const session = sessions().sessions.find((x) => x.id === sessionId)
    if (!session) return
    const ws = sessions().workspaces.find((w) => w.id === session.workspaceId)
    const raw = session.args?.[0] ?? ''
    const root = ws?.path ?? session.cwd
    const path = raw.startsWith('/') ? normalizePath(raw) : normalizePath(`${root}/${raw}`)
    const doc: PreviewDoc = {
      sessionId,
      workspaceId: session.workspaceId,
      workspacePath: root,
      path,
      kind: kindOf(path),
      history: [],
      text: null,
      mtime: null,
      editable: null,
      unsaved: false,
      changedOnDisk: false,
      version: 0,
      zoom: null,
      dims: null,
      fitScale: 1,
      error: raw === '' ? 'La sesión no tiene archivo' : null,
      notice: null,
      pendingHash: null
    }
    set((s) => ({ docs: { ...s.docs, [sessionId]: doc } }))
    sessions().setTitle(sessionId, baseName(path))
    if (doc.error) return
    watch(doc.workspaceId, path)
    await load(sessionId)
  },

  close(sessionId) {
    const doc = get().docs[sessionId]
    if (!doc) return
    unwatch(doc.workspaceId, doc.path)
    const alive = sessions().sessions.some((x) => x.id === sessionId)
    if (alive) return
    const t = noticeTimers.get(sessionId)
    if (t !== undefined) clearTimeout(t)
    noticeTimers.delete(sessionId)
    edits.delete(sessionId)
    set((s) => {
      const { [sessionId]: _gone, ...docs } = s.docs
      stopWatchingIfIdle(docs)
      return { docs }
    })
  },

  async reload(sessionId, force = false) {
    const doc = get().docs[sessionId]
    if (!doc) return
    const read = await readInto(doc)
    const now = get().docs[sessionId]
    // Se navegó a otro archivo mientras se leía: lo leído no es de este.
    if (!now || now.path !== doc.path) return
    if (now.unsaved && !force) {
      patch(set, sessionId, { changedOnDisk: true, mtime: read.mtime ?? now.mtime })
      return
    }
    if (force) edits.set(sessionId, (edits.get(sessionId) ?? 0) + 1)
    patch(set, sessionId, { ...read, unsaved: false, changedOnDisk: false, version: now.version + 1 })
  },

  fileChanged(workspaceId, path, mtime) {
    const target = normalizePath(path)
    Object.values(get().docs).forEach((doc) => {
      if (doc.workspaceId !== workspaceId || doc.path !== target) return
      if (doc.mtime !== null && mtime <= doc.mtime) return
      // Con cambios sin guardar no se recarga: la barra lo dice ("cambió en disco") y guardar pregunta.
      if (doc.unsaved) patch(set, doc.sessionId, { changedOnDisk: true, mtime })
      else void get().reload(doc.sessionId)
    })
  },

  markUnsaved(sessionId) {
    edits.set(sessionId, (edits.get(sessionId) ?? 0) + 1)
    if (get().docs[sessionId]?.unsaved === false) patch(set, sessionId, { unsaved: true })
  },

  setEditable(sessionId, editable) {
    if (get().docs[sessionId]?.editable !== editable) patch(set, sessionId, { editable })
  },

  async save(sessionId, text, force = false) {
    const doc = get().docs[sessionId]
    if (!doc) return false
    if (doc.changedOnDisk && !force) {
      if (useUi.getState().overlay === null) useDocs.getState().askOverwrite(sessionId)
      return false
    }
    const seq = edits.get(sessionId) ?? 0
    try {
      const { mtime } = await omni.invoke('file:write', doc.workspaceId, doc.path, text)
      if (get().docs[sessionId]?.path === doc.path) patch(set, sessionId, { text, mtime, changedOnDisk: false, unsaved: (edits.get(sessionId) ?? 0) !== seq })
      return true
    } catch (e) {
      get().notify(sessionId, errorText(e, 'No se pudo guardar'))
      return false
    }
  },

  async navigate(sessionId, absPath, hash) {
    const doc = get().docs[sessionId]
    if (!doc) return
    const path = normalizePath(absPath)
    if (!isInside(doc.workspacePath, path)) {
      get().notify(sessionId, 'Fuera del workspace')
      return
    }
    const kind = kindOf(path)
    if (kind === 'other') {
      // No se sabe pintar: lo abre la app del sistema, como ⇧⏎ en el quick open.
      void omni.invoke('file:open', path).catch((e: unknown) => get().notify(sessionId, errorText(e, 'No se pudo abrir')))
      return
    }
    if (path !== doc.path) {
      unwatch(doc.workspaceId, doc.path)
      watch(doc.workspaceId, path)
      patch(set, sessionId, { path, kind, history: [...doc.history, doc.path], ...FRESH, pendingHash: hash ?? null })
      sessions().setTitle(sessionId, baseName(path))
      await load(sessionId)
    } else if (hash) patch(set, sessionId, { pendingHash: hash })
  },

  async back(sessionId) {
    const doc = get().docs[sessionId]
    if (!doc || doc.history.length === 0) return
    const prev = doc.history[doc.history.length - 1]
    unwatch(doc.workspaceId, doc.path)
    watch(doc.workspaceId, prev)
    patch(set, sessionId, { path: prev, kind: kindOf(prev), history: doc.history.slice(0, -1), ...FRESH, pendingHash: null })
    sessions().setTitle(sessionId, baseName(prev))
    await load(sessionId)
  },

  async followLink(sessionId, href) {
    const doc = get().docs[sessionId]
    if (!doc) return
    const { path, hash } = splitHref(href.trim())
    if (path === '' && hash) {
      patch(set, sessionId, { pendingHash: hash })
      return
    }
    if (isExternal(href)) {
      // Externo: main lo abre con el navegador del sistema. `externalUrl` (shared) es la misma regla que
      // aplica main (solo http/https): se comprueba aquí para no ir y volver por IPC con un `mailto:`;
      // lo que no pasa (o lo que main rechace igual) va al portapapeles y la franja lo dice.
      let opened = false
      try {
        await omni.invoke('shell:openExternal', externalUrl(href))
        opened = true
      } catch {
        /* esquema no abrible o main lo rechazó: cae al portapapeles */
      }
      if (opened) {
        get().notify(sessionId, `Abierto en el navegador · ${hostOf(href)}`)
        return
      }
      try {
        await navigator.clipboard.writeText(href)
        get().notify(sessionId, `Enlace copiado · ${hostOf(href)}`)
      } catch {
        get().notify(sessionId, 'No se pudo abrir el enlace')
      }
      return
    }
    const abs = resolveRelative(doc.path, href, doc.workspacePath)
    if (abs) await get().navigate(sessionId, abs, hash || undefined)
  },

  zoomIn(sessionId) {
    const doc = get().docs[sessionId]
    if (doc) patch(set, sessionId, { zoom: stepZoom(doc.zoom ?? doc.fitScale, 1) })
  },
  zoomOut(sessionId) {
    const doc = get().docs[sessionId]
    if (doc) patch(set, sessionId, { zoom: stepZoom(doc.zoom ?? doc.fitScale, -1) })
  },
  zoomReset(sessionId) {
    patch(set, sessionId, { zoom: null })
  },
  setDims(sessionId, dims) {
    patch(set, sessionId, { dims })
  },
  setFitScale(sessionId, fitScale) {
    const doc = get().docs[sessionId]
    if (doc && Math.abs(doc.fitScale - fitScale) > 0.001) patch(set, sessionId, { fitScale })
  },

  notify(sessionId, text) {
    const t = noticeTimers.get(sessionId)
    if (t !== undefined) clearTimeout(t)
    patch(set, sessionId, { notice: text })
    noticeTimers.set(
      sessionId,
      setTimeout(() => {
        noticeTimers.delete(sessionId)
        patch(set, sessionId, { notice: null })
      }, NOTICE_MS)
    )
  },

  clearHash(sessionId) {
    if (get().docs[sessionId]?.pendingHash !== null) patch(set, sessionId, { pendingHash: null })
  },

  async toggle(sessionId) {
    const session = sessions().sessions.find((x) => x.id === sessionId)
    if (!session) return
    // Desde un preview, el editor del archivo que se muestra AHORA (puede no ser `args[0]` tras seguir enlaces).
    const path = session.agent === 'preview' ? (get().docs[sessionId]?.path ?? session.args?.[0]) : session.agent === 'editor' ? session.args?.[0] : undefined
    if (!path) return
    const kind = session.agent === 'preview' ? 'editor' : 'preview'
    // `docs.open` enfoca el pane si ya existe o lo abre en un split a la derecha (§3.19).
    try {
      await useDocs.getState().open(session.workspaceId, path, kind, 'split-right')
    } catch (e) {
      if (session.agent === 'preview') get().notify(sessionId, errorText(e, 'No se pudo abrir el editor'))
    }
  }
}))
