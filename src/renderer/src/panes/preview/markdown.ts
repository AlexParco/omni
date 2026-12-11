import { isExternal, resolveRelative, splitHref, toFileUrl } from '@/store/preview-logic'

/** Dónde vive el documento que se pinta: contra él se resuelven las imágenes relativas (ARCHITECTURE §3.20). */
export interface RenderContext {
  workspaceId: string
  workspacePath: string
  /** Ruta absoluta del documento: contra ella se resuelven las rutas relativas. */
  docPath: string
}

/** Reescribe un `src` de imagen a `omni-file://`; fuera del workspace o externo se deja como está. */
export function imageSrc(ctx: RenderContext, src: string): string {
  if (isExternal(src) || src.startsWith('data:')) return src
  const abs = resolveRelative(ctx.docPath, src, ctx.workspacePath)
  if (!abs) return src
  const url = toFileUrl(ctx.workspaceId, ctx.workspacePath, abs)
  if (!url) return src
  const { hash } = splitHref(src)
  return hash ? `${url}#${hash}` : url
}
