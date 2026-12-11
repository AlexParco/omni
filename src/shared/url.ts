/**
 * Normaliza lo que el usuario escribe en la barra de URL del navegador embebido.
 * Compartido entre main (al navegar) y renderer (para mostrar lo que se va a cargar).
 */

/** Esquemas que se respetan tal cual. */
const SCHEME_RE = /^(https?|about|data|chrome):/i
/** Cualquier otro `esquema://` (p. ej. `file://`) también se deja tal cual: main decide si lo deniega. */
const OTHER_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * Hosts de desarrollo que van por `http://`: localhost, loopback, IPv4, `[::1]`,
 * y dominios `*.test` / `*.localhost`, con puerto y ruta opcionales.
 */
const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(\.\d{1,3}){3}|[a-z0-9-]+(\.[a-z0-9-]+)*\.(test|localhost))(:\d+)?([/?#].*)?$/i

/** Dominio suelto con TLD de letras (`example.com`, `docs.example.com/x`), sin espacios. */
const DOMAIN_RE = /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?([/?#]\S*)?$/i

/**
 * Texto del launcher (⌘T) que es una dirección a abrir en el navegador de omni: `http(s)://…`, un host
 * de desarrollo (`localhost:5173`, `127.0.0.1:8080/x`) o un dominio suelto. Devuelve la URL normalizada
 * o `null` si no lo parece (los nombres de agentes y herramientas no llevan punto ni esquema).
 */
export function launcherUrl(input: string): string | null {
  const value = input.trim()
  if (!value || /\s/.test(value)) return null
  if (/^https?:\/\/\S+$/i.test(value)) return value
  if (LOCAL_HOST_RE.test(value) || DOMAIN_RE.test(value)) return normalizeUrl(value)
  return null
}

export function normalizeUrl(input: string): string {
  const value = input.trim()
  if (!value) return 'about:blank'
  if (SCHEME_RE.test(value) || OTHER_SCHEME_RE.test(value)) return value
  return (LOCAL_HOST_RE.test(value) ? 'http://' : 'https://') + value
}

/**
 * URL que puede abrirse en el navegador del sistema (`shell:openExternal`): solo `http:` y
 * `https:`. Devuelve la URL normalizada; tira con mensaje humano en cualquier otro caso
 * (`file:`, `javascript:`, texto suelto…).
 */
export function externalUrl(input: string): string {
  let parsed: URL
  try {
    parsed = new URL(input.trim())
  } catch {
    throw new Error(`no es una URL válida: ${input}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`solo se abren enlaces http(s), no ${parsed.protocol}`)
  return parsed.href
}
