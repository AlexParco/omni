/**
 * OSC 52 (`ESC ] 52 ; <selecciones> ; <base64> BEL`): un programa de la terminal pide copiar texto al
 * portapapeles. Claude Code lo usa al seleccionar con el mouse (captura el mouse, así que la selección
 * nativa no existe), y vim, tmux o cualquier CLI por SSH también. Sin esto el texto nunca llegaba al
 * portapapeles del Mac y ⌘V pegaba lo anterior.
 */

/** Tope del texto decodificado: un copiado legítimo es mucho menor; más que esto se ignora. */
export const OSC52_MAX_BYTES = 1024 * 1024

/** Selecciones válidas de OSC 52: clipboard, primary, select y los cut buffers 0-7. */
const SELECTIONS = /^[cps0-7]*$/

/**
 * Texto que el programa pide copiar, o `null` si la secuencia no es una escritura válida. La consulta
 * (`?`, leer el portapapeles desde el programa) se ignora a propósito: daría el portapapeles del Mac a
 * cualquier proceso, también a uno remoto. Un payload vacío también es `null` (algunos lo usan para
 * "limpiar", y vaciar el portapapeles del usuario no aporta nada).
 */
export function parseOsc52(data: string): string | null {
  const sep = data.indexOf(';')
  if (sep < 0) return null
  const selections = data.slice(0, sep)
  const payload = data.slice(sep + 1).replace(/\s+/g, '')
  if (!SELECTIONS.test(selections) || payload === '' || payload === '?') return null
  // Base64 de más del tope se descarta antes de decodificar (4 caracteres → 3 bytes).
  if ((payload.length * 3) / 4 > OSC52_MAX_BYTES) return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return null
  let binary: string
  try {
    binary = atob(payload)
  } catch {
    return null
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  return text === '' ? null : text
}
