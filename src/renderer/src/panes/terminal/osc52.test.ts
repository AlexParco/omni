import { describe, expect, it } from 'vitest'
import { OSC52_MAX_BYTES, parseOsc52 } from './osc52'

const b64 = (s: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(s)))

describe('parseOsc52', () => {
  it('decodifica el texto en UTF-8, con o sin selección explícita', () => {
    expect(parseOsc52(`c;${b64('hola')}`)).toBe('hola')
    expect(parseOsc52(`;${b64('ruta/año.sh')}`)).toBe('ruta/año.sh')
    expect(parseOsc52(`pc;${b64('✅ listo')}`)).toBe('✅ listo')
  })

  it('ignora la consulta del portapapeles y los payloads vacíos', () => {
    expect(parseOsc52('c;?')).toBeNull()
    expect(parseOsc52('c;')).toBeNull()
  })

  it('rechaza secuencias malformadas', () => {
    expect(parseOsc52('sin-separador')).toBeNull()
    expect(parseOsc52(`x;${b64('a')}`)).toBeNull()
    expect(parseOsc52('c;no es base64!')).toBeNull()
  })

  it('tolera saltos de línea dentro del base64 (algunos programas lo parten)', () => {
    const p = b64('una línea bastante larga para partir')
    expect(parseOsc52(`c;${p.slice(0, 10)}\n${p.slice(10)}`)).toBe('una línea bastante larga para partir')
  })

  it('descarta lo que pasa del tope', () => {
    const big = 'A'.repeat(Math.ceil((OSC52_MAX_BYTES * 4) / 3) + 8)
    expect(parseOsc52(`c;${big}`)).toBeNull()
  })
})
