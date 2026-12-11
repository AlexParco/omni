import type { JSX } from 'react'
import { reloadDoc, saveDoc } from '@/panes/editor/editor-host'
import { richEditorOf } from '@/panes/preview/preview-host'
import { docLabel, useDocs } from '@/store/docs'
import { usePreview } from '@/store/preview'
import { useSessions, workspaceOf } from '@/store/sessions'
import { useUi } from '@/store/ui'
import { ListPicker, type PickerItem } from '@/ui/ListPicker'
import { ICON, RefreshCw } from '@/ui/icons'

/**
 * Guardar un documento cuyo archivo cambió en disco con cambios sin guardar: `⌘S` en el editor de código
 * (ARCHITECTURE §3.19) o el autoguardado del Markdown editable (§3.20). O se pisa lo de disco con lo
 * del pane, o se recarga lo de disco perdiendo lo del pane, o nada. Mismo molde que `ConfirmKill`.
 */
export function ConfirmOverwriteDoc(): JSX.Element | null {
  const id = useDocs((s) => s.pendingSave)
  const session = useSessions((s) => s.sessions.find((x) => x.id === id))
  const workspacePath = useSessions((s) => (session ? workspaceOf(s, session.workspaceId)?.path : undefined))
  const closeOverlay = useUi((s) => s.closeOverlay)
  if (!id || !session) return null
  const label = docLabel(session, workspacePath)

  const items: PickerItem[] = [
    { id: 'overwrite', label: 'Sobrescribir con el buffer', hint: 'se pierde lo que cambió en disco', danger: true },
    { id: 'reload', label: 'Recargar desde disco', hint: 'se pierden los cambios del buffer', icon: <RefreshCw {...ICON} /> },
    { id: 'cancel', label: 'Cancelar', kbd: 'Esc' }
  ]

  const close = (): void => {
    closeOverlay()
    useDocs.getState().clearPendingSave()
  }

  return (
    <ListPicker
      items={items}
      placeholder={`${label} cambió en disco mientras lo editabas`}
      filter={false}
      onClose={close}
      onPick={(item) => {
        close()
        const markdown = session.agent === 'preview'
        if (item.id === 'overwrite') {
          if (markdown) richEditorOf(id)?.save(true)
          else void saveDoc(id, true)
        } else if (item.id === 'reload') {
          if (markdown) void usePreview.getState().reload(id, true)
          else void reloadDoc(id)
        }
      }}
    />
  )
}
