import { describe, expect, it, vi } from 'vitest'
import type { ListeningProcess } from '@shared/types'
import { describePortScript, parseDescribe, parseRemotePorts, RemotePortForwarder, withForwards, type RemotePortForwarderOptions } from './remote-ports'

// Lo que devolvió un VPS de verdad: Claude Code, VS Code Server y un túnel de ssh en puertos efímeros;
// sshd y DNS por debajo de 1024; los servidores de desarrollo en 4321, 4322, 8080 (IPv6 *) y 8787.
const PROC = [
  'proc',
  '1000',
  '32768\t60999',
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 0100007F:89A3 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1',
  '   1: 0100007F:9849 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2 1',
  '   2: 3500007F:0035 00000000:0000 0A 00000000:00000000 00:00000000 00000000   992        0 3 1',
  '   3: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4 1',
  '   4: 0100007F:10E2 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5 1',
  '   5: 0100007F:10E1 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 6 1',
  '   6: 0A0200C0:91E6 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 7 1',
  '   7: 0100007F:1F41 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000        0 8 1',
  '   8: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 9 1',
  '   9: 0A00000F:0BB9 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 10 1',
  '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11 1',
  '   1: 00000000000000000000000000000000:2253 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12 1',
  '   2: 00000000000000000000000001000000:1388 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 13 1',
  '   3: B80D0120000000000000000001000000:C351 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 14 1'
].join('\n')

const proc = (pid: number, ports: number[], patch: Partial<ListeningProcess> = {}): ListeningProcess => ({
  pid, ports, hosts: ['127.0.0.1'], name: 'ssh', command: 'ssh: /tmp/omni-ssh-501/abc [mux]', cwd: '/Users/ana', repo: null, startedAt: 1, sessionId: null, inOmni: false, self: false, kind: 'dev', ...patch
})

describe('parseRemotePorts', () => {
  it('Linux: solo tuyos, en escucha, alcanzables como localhost y fuera de < 1024 y del rango efímero', () => {
    expect(parseRemotePorts(PROC)).toEqual([4321, 4322, 5000, 8080, 8787])
  })

  it('respeta el rango efímero del host y, sin él, usa 32768', () => {
    expect(parseRemotePorts(PROC.replace('32768\t60999', '9000\t60999'))).toEqual([4321, 4322, 5000, 8080, 8787].filter((p) => p < 9000))
    expect(parseRemotePorts(PROC.replace('32768\t60999\n', ''))).toEqual([4321, 4322, 5000, 8080, 8787])
  })

  it('sin /proc: lsof de los procesos propios, con el rango efímero de BSD', () => {
    const out = ['lsof', 'p12', 'f3', 'n127.0.0.1:3000', 'f4', 'n*:8080', 'p13', 'n[::1]:5173', 'n192.168.1.4:4000', 'n127.0.0.1:52000', 'n*:22'].join('\n')
    expect(parseRemotePorts(out)).toEqual([3000, 5173, 8080])
  })

  it('salida rara o vacía: nada', () => {
    expect(parseRemotePorts('')).toEqual([])
    expect(parseRemotePorts('zsh: command not found')).toEqual([])
  })
})

describe('describePortScript y parseDescribe', () => {
  it('solo acepta puertos enteros', () => {
    expect(describePortScript(4321)).toContain("'sport = :4321'")
    expect(() => describePortScript(Number.NaN)).toThrow()
    expect(() => describePortScript(70000)).toThrow()
  })

  it('pid, segundos arriba, carpeta y comando; sin pid es null', () => {
    expect(parseDescribe('337553\n120\n/home/dev/web\nnode /home/dev/web/node_modules/.bin/astro dev \n', 1_000_000)).toEqual({ pid: 337553, startedAt: 880_000, cwd: '/home/dev/web', command: 'node /home/dev/web/node_modules/.bin/astro dev' })
    expect(parseDescribe('12\n\n\n', 0)).toEqual({ pid: 12, startedAt: null, cwd: null, command: '' })
    expect(parseDescribe('', 0)).toBeNull()
  })
})

describe('withForwards', () => {
  const name = (id: string): string => (id === 'h1' ? 'vps-dev' : id)

  it('parte la fila del ControlMaster en una por túnel, con el proceso del host', () => {
    const list = [proc(9, [3000], { name: 'nuxt dev', cwd: '/Users/ana/web' }), proc(500, [4321, 8787, 9999])]
    const forwards = [{ hostId: 'h1', remote: 4321, local: 4321 }, { hostId: 'h1', remote: 8787, local: 8787 }]
    const out = withForwards(list, forwards, name, (_h, port) => (port === 4321 ? { pid: 1, command: 'node /srv/node_modules/.bin/astro dev', cwd: '/home/dev/web', startedAt: 5 } : undefined))
    expect(out.map((p) => [p.pid, p.ports, p.name, p.forward?.remotePort])).toEqual([
      [9, [3000], 'nuxt dev', undefined],
      [500, [4321], 'astro dev', 4321],
      [500, [8787], 'vps-dev:8787', 8787],
      [500, [9999], 'ssh', undefined]
    ])
    expect(out[1]).toMatchObject({ cwd: '/home/dev/web', startedAt: 5, sessionId: null, kind: 'dev', forward: { hostId: 'h1', host: 'vps-dev', remotePort: 4321 } })
  })

  it('sin túneles, la lista queda igual', () => {
    const list = [proc(9, [3000])]
    expect(withForwards(list, [], name, () => undefined)).toEqual(list)
  })
})

/** Forwarder con un host falso: `listening` es lo que escucha allá y `tunnels` lo que está reenviado. */
function rig(patch: Partial<RemotePortForwarderOptions> = {}): { f: RemotePortForwarder; listening: Set<number>; tunnels: Map<number, number>; opts: RemotePortForwarderOptions } {
  const listening = new Set<number>()
  const tunnels = new Map<number, number>()
  const opts: RemotePortForwarderOptions = {
    hosts: async () => ['h1'],
    scan: async () => [...listening],
    describe: async (_h, port) => ({ pid: port, command: `srv ${port}`, cwd: null, startedAt: null }),
    forwarded: () => [...tunnels.keys()],
    forward: vi.fn(async (_h: string, port: number) => {
      tunnels.set(port, port)
      return port
    }),
    unforward: vi.fn(async (_h: string, port: number) => {
      tunnels.delete(port)
    }),
    enabled: () => true,
    isFocused: () => true,
    ...patch
  }
  return { f: new RemotePortForwarder(opts), listening, tunnels, opts }
}

describe('RemotePortForwarder', () => {
  it('reenvía lo que aparece, nombra el proceso y cierra lo que se apaga', async () => {
    const { f, listening, tunnels } = rig()
    listening.add(4321).add(8787)
    await f.tick()
    expect([...tunnels.keys()]).toEqual([4321, 8787])
    expect(f.processOf('h1', 4321)?.command).toBe('srv 4321')
    listening.delete(8787)
    await f.tick()
    expect([...tunnels.keys()]).toEqual([4321])
    expect(f.processOf('h1', 8787)).toBeUndefined()
  })

  it('no toca un reenvío hecho a mano (clic en la franja)', async () => {
    const { f, tunnels, opts } = rig()
    tunnels.set(3000, 3000)
    await f.tick()
    expect(opts.unforward).not.toHaveBeenCalled()
    expect(tunnels.has(3000)).toBe(true)
  })

  it('avisa cuando abre o cierra un túnel, no en las pasadas sin cambios', async () => {
    const { f, listening } = rig()
    const changed = vi.fn()
    f.onChanged(changed)
    listening.add(4321)
    await f.tick()
    await f.tick()
    expect(changed).toHaveBeenCalledTimes(1)
    listening.delete(4321)
    await f.tick()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('cada pasada pide de nuevo los que ya figuran: así un túnel que murió con el master se reabre', async () => {
    const { f, listening, opts } = rig()
    listening.add(4321)
    await f.tick()
    await f.tick()
    expect(opts.forward).toHaveBeenCalledTimes(2)
  })

  it('detener a media pasada vale ya: el puerto no se vuelve a abrir en esa pasada', async () => {
    let release = (): void => undefined
    const scanned = new Promise<void>((done) => (release = done))
    const { f, opts } = rig({ scan: async () => (await scanned, [4321, 8787]) })
    const pass = f.tick()
    await f.dismiss('h1', 8787)
    release()
    await pass
    expect(vi.mocked(opts.forward).mock.calls.map((c) => c[1])).toEqual([4321])
  })

  it('detener desde Puertos lo cierra y no vuelve hasta que el servidor se reinicie', async () => {
    const { f, listening, tunnels } = rig()
    listening.add(4321)
    await f.tick()
    await f.dismiss('h1', 4321)
    await f.tick()
    expect(tunnels.has(4321)).toBe(false)
    listening.delete(4321)
    await f.tick()
    listening.add(4321)
    await f.tick()
    expect(tunnels.has(4321)).toBe(true)
  })

  it('con el ajuste apagado o sin terminales en el host, cierra sus túneles automáticos', async () => {
    let enabled = true
    const { f, listening, tunnels } = rig({ enabled: () => enabled })
    listening.add(4321)
    await f.tick()
    enabled = false
    await f.tick()
    expect(tunnels.size).toBe(0)
    enabled = true
    await f.tick()
    expect(tunnels.has(4321)).toBe(true)
  })

  it('un escaneo que falla no cierra nada ni lanza', async () => {
    let fail = false
    const { f, listening, tunnels } = rig({ scan: async () => (fail ? Promise.reject(new Error('caído')) : [...listening]) })
    listening.add(4321)
    await f.tick()
    fail = true
    await expect(f.tick()).resolves.toBeUndefined()
    expect(tunnels.has(4321)).toBe(true)
  })

  it('pasadas simultáneas se juntan en una', async () => {
    const { f, listening, opts } = rig()
    listening.add(4321)
    await Promise.all([f.tick(), f.tick()])
    expect(opts.forward).toHaveBeenCalledTimes(1)
  })
})
