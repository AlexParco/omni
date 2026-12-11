import { describe, expect, it } from 'vitest'
import { imageSrc, type RenderContext } from './markdown'

const CTX: RenderContext = { workspaceId: 'ws1', workspacePath: '/repo', docPath: '/repo/docs/guide.md' }

describe('imageSrc', () => {
  it('reescribe imágenes relativas al protocolo omni-file y deja las externas', () => {
    expect(imageSrc(CTX, '../img/a%20b.png')).toBe('omni-file://ws1/img/a%20b.png')
    expect(imageSrc(CTX, 'https://x.io/l.png')).toBe('https://x.io/l.png')
  })

  it('una imagen fuera del workspace se queda con su src original', () => {
    expect(imageSrc(CTX, '../../etc/x.png')).toBe('../../etc/x.png')
    expect(imageSrc(CTX, '/img/root.png')).toBe('omni-file://ws1/img/root.png')
    expect(imageSrc(CTX, 'data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
  })
})
