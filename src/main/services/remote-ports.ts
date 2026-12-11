import type { ListeningProcess, PortForward } from '@shared/types'
import { describeCommand } from './ports'

/**
 * Reenvío automático de puertos de un servidor (ARCHITECTURE §3.26), como VS Code Remote: mientras un
 * host tenga terminales abiertas, se mira cada pocos segundos qué puertos tuyos escuchan allá y se
 * reenvían al Mac por el ControlMaster, al mismo número si está libre. Así `localhost:4321` en el
 * navegador del Mac llega al servidor del VPS sin abrir otra terminal con `ssh -L`.
 */

/**
 * Lista los puertos en escucha del host. En Linux lee `/proc/net/tcp{,6}` (no depende de `ss` ni de
 * permisos: trae el uid de cada socket) más el uid propio y el rango efímero; en otro sistema, `lsof`
 * de los procesos propios. La primera línea dice qué formato sigue.
 */
export const REMOTE_PORTS_SCRIPT = [
  'if [ -r /proc/net/tcp ]; then',
  '  echo proc; id -u; cat /proc/sys/net/ipv4/ip_local_port_range 2>/dev/null; cat /proc/net/tcp /proc/net/tcp6 2>/dev/null',
  'else',
  '  echo lsof; lsof -nP -iTCP -sTCP:LISTEN -a -u "$(id -u)" -Fn 2>/dev/null',
  'fi',
  'exit 0'
].join('\n')

/** Primer puerto efímero en macOS/BSD (lo que usa `lsof`, sin `/proc`). */
const BSD_EPHEMERAL = 49152
/** Por debajo están los servicios del sistema (sshd, DNS): nunca se reenvían. */
const MIN_PORT = 1024

/** Dirección de `/proc/net/tcp{,6}` (hex) que se alcanza como `localhost`: todas las interfaces o loopback. */
function reachableHex(addr: string): boolean {
  if (/^0+$/.test(addr)) return true
  // IPv4 en orden de host (little-endian): 127.x.x.x termina en `7F`.
  if (addr.length === 8) return addr.slice(6, 8).toUpperCase() === '7F'
  const up = addr.toUpperCase()
  // ::1 y ::ffff:127.x.x.x.
  return up === '00000000000000000000000001000000' || (up.startsWith('0000000000000000FFFF0000') && up.slice(30, 32) === '7F')
}

/** Dirección de `lsof -Fn` (`127.0.0.1`, `*`, `[::1]`) que se alcanza como `localhost`. */
function reachableName(host: string): boolean {
  return host === '*' || host === '[::]' || host === '[::1]' || host.startsWith('127.') || host === 'localhost'
}

/**
 * Salida de `REMOTE_PORTS_SCRIPT` → puertos que vale la pena reenviar, de menor a mayor: en escucha,
 * de tu usuario, alcanzables como `localhost` y fuera de los rangos del sistema (< 1024) y efímero. El
 * efímero deja fuera lo que el sistema asigna al azar (Claude Code, VS Code Server, túneles de ssh) y
 * deja los de desarrollo (3000, 4321, 5173, 8080). Exportada para tests.
 */
export function parseRemotePorts(out: string): number[] {
  const lines = out.split('\n').map((l) => l.trim())
  const ports = new Set<number>()
  if (lines[0] === 'proc') {
    const uid = lines[1] ?? ''
    let at = 2
    let ephemeral = 32768
    const range = /^(\d+)\s+(\d+)$/.exec(lines[2] ?? '')
    if (range) {
      ephemeral = Number(range[1])
      at = 3
    }
    for (const line of lines.slice(at)) {
      const f = line.split(/\s+/)
      // `sl local_address rem_address st tx:rx tr:tm retrnsmt uid …`; la cabecera empieza con `sl`.
      if (f.length < 8 || f[0] === 'sl' || f[3] !== '0A' || f[7] !== uid) continue
      const [addr, hex] = (f[1] ?? '').split(':')
      const port = Number.parseInt(hex ?? '', 16)
      if (addr && reachableHex(addr) && port >= MIN_PORT && port < ephemeral) ports.add(port)
    }
  } else if (lines[0] === 'lsof') {
    for (const line of lines.slice(1)) {
      if (!line.startsWith('n')) continue
      const m = /^n(.+):(\d+)$/.exec(line)
      if (!m) continue
      const port = Number(m[2])
      if (reachableName(m[1]) && port >= MIN_PORT && port < BSD_EPHEMERAL) ports.add(port)
    }
  }
  return [...ports].sort((a, b) => a - b)
}

/**
 * Quién escucha en `port` en el host (Linux con `ss`): pid, segundos arriba, carpeta y línea de comando,
 * una por línea. Sin `ss` o sin proceso visible, nada. `port` es un entero validado por quien llama.
 */
export function describePortScript(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`puerto inválido: ${port}`)
  return [
    `pid=$(ss -Htlnp 'sport = :${port}' 2>/dev/null | sed -n 's/.*pid=\\([0-9]*\\).*/\\1/p' | head -n1)`,
    '[ -n "$pid" ] || exit 0',
    'echo "$pid"; ps -o etimes= -p "$pid" 2>/dev/null | tr -d " "; readlink "/proc/$pid/cwd" 2>/dev/null || echo',
    `tr '\\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null`,
    'exit 0'
  ].join('\n')
}

/** Lo que se sabe del proceso del host detrás de un puerto reenviado. */
export interface RemoteProcess {
  pid: number
  command: string
  cwd: string | null
  /** Arranque (ms epoch); `null` si no se supo. */
  startedAt: number | null
}

/** Salida de `describePortScript` → el proceso, o `null` si no dijo nada. Exportada para tests. */
export function parseDescribe(out: string, now: number): RemoteProcess | null {
  const [pidLine, etimes, cwd, command] = out.split('\n')
  const pid = Number(pidLine)
  if (!Number.isInteger(pid) || pid <= 0) return null
  const secs = Number(etimes)
  return {
    pid,
    command: (command ?? '').trim(),
    cwd: cwd?.startsWith('/') ? cwd : null,
    startedAt: etimes && Number.isFinite(secs) ? now - secs * 1000 : null
  }
}

/** Un reenvío vivo: puerto del host → puerto del Mac. */
export interface LiveForward {
  hostId: string
  remote: number
  local: number
}

/**
 * Parte las filas de `ports:list` (este Mac) para que cada puerto reenviado sea su propia fila con el
 * servidor de origen: el túnel lo abre el ControlMaster (o el proxy del ssh falso), que escucharía todos
 * los reenvíos de un host en una sola fila `ssh`. La fila nueva toma nombre, carpeta y arranque del
 * proceso del host si se conocen. Las que se quedan sin puertos desaparecen. Exportada para tests.
 */
export function withForwards(list: readonly ListeningProcess[], forwards: readonly LiveForward[], hostName: (id: string) => string, remote: (hostId: string, port: number) => RemoteProcess | undefined): ListeningProcess[] {
  const byLocal = new Map(forwards.map((f) => [f.local, f]))
  const out: ListeningProcess[] = []
  for (const p of list) {
    const mine = p.ports.filter((port) => byLocal.has(port))
    if (mine.length === 0) {
      out.push(p)
      continue
    }
    const rest = p.ports.filter((port) => !byLocal.has(port))
    if (rest.length > 0) out.push({ ...p, ports: rest })
    for (const local of mine) {
      const f = byLocal.get(local) as LiveForward
      const host = hostName(f.hostId)
      const proc = remote(f.hostId, f.remote)
      const forward: PortForward = { hostId: f.hostId, host, remotePort: f.remote }
      out.push({
        ...p,
        ports: [local],
        hosts: ['127.0.0.1'],
        name: proc?.command ? describeCommand(proc.command, `${host}:${f.remote}`) : `${host}:${f.remote}`,
        command: proc?.command || `${host}:${f.remote}`,
        cwd: proc?.cwd ?? null,
        repo: null,
        startedAt: proc?.startedAt ?? p.startedAt,
        sessionId: null,
        inOmni: false,
        // El túnel es de omni: no se detiene matando el proceso (se llevaría las terminales del host).
        self: false,
        kind: 'dev',
        forward
      })
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? a.ports[0] - b.ports[0] : a.kind === 'dev' ? -1 : 1))
}

export interface RemotePortForwarderOptions {
  /** Hosts conectados con terminales vivas: los únicos que se miran (no se mantiene viva una conexión ociosa). */
  hosts: () => Promise<string[]>
  /** Puertos candidatos del host (`parseRemotePorts` sobre `REMOTE_PORTS_SCRIPT`). */
  scan: (hostId: string) => Promise<number[]>
  /** Proceso detrás de un puerto del host, para nombrar la fila; `null` si no se supo. */
  describe: (hostId: string, port: number) => Promise<RemoteProcess | null>
  /** Puertos del host ya reenviados (a mano o por aquí). */
  forwarded: (hostId: string) => number[]
  forward: (hostId: string, port: number) => Promise<number>
  unforward: (hostId: string, port: number) => Promise<void>
  /** Ajuste `autoForwardPorts`: apagado, se deshacen los reenvíos automáticos. */
  enabled: () => boolean
  /** Ventana enfocada: se mira cada `focusedMs`; si no, cada `idleMs`. */
  isFocused: () => boolean
  focusedMs?: number
  idleMs?: number
}

/** Con la ventana enfocada se mira cada 3 s; sin foco, cada 15 s. */
const FOCUSED_MS = 3000
const IDLE_MS = 15_000

/**
 * Ciclo del reenvío automático. Recuerda qué reenvíos abrió él (los de un clic en la franja no los
 * cierra) y los que el usuario detuvo desde Puertos (no vuelven hasta que el servidor se apague y se
 * levante de nuevo).
 */
export class RemotePortForwarder {
  private readonly auto = new Map<string, Set<number>>()
  private readonly dismissed = new Map<string, Set<number>>()
  private readonly processes = new Map<string, RemoteProcess>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<void> | null = null
  private stopped = false
  private readonly listeners = new Set<() => void>()

  constructor(private readonly opts: RemotePortForwarderOptions) {}

  /** Avisa cada vez que abre o cierra un túnel automático (o el usuario detiene uno). Devuelve cómo dejar de escuchar. */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    this.listeners.forEach((l) => l())
  }

  /** Arranca el ciclo con una pasada inmediata. Idempotente tras `stop`. */
  start(): void {
    this.stopped = false
    this.schedule(0)
  }

  /** Corta el ciclo. Los túneles quedan abiertos: quien cierra omni los cancela (`HostRegistry.unforwardAll`). */
  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Proceso del host detrás de un reenvío, si se averiguó al abrirlo. */
  processOf(hostId: string, port: number): RemoteProcess | undefined {
    return this.processes.get(`${hostId}:${port}`)
  }

  /** "Detener" desde Puertos: cierra el túnel y no lo vuelve a abrir mientras ese servidor siga arriba. */
  async dismiss(hostId: string, port: number): Promise<void> {
    const set = this.dismissed.get(hostId) ?? new Set<number>()
    set.add(port)
    this.dismissed.set(hostId, set)
    this.auto.get(hostId)?.delete(port)
    this.processes.delete(`${hostId}:${port}`)
    await this.opts.unforward(hostId, port)
    this.changed()
  }

  /** Una pasada: abre los que aparecieron y cierra los que se apagaron. Nunca lanza; no se solapa. */
  tick(): Promise<void> {
    this.running ??= this.pass().finally(() => (this.running = null))
    return this.running
  }

  /** Próxima pasada en `ms`; la siguiente se agenda al terminar esta (nunca dos en vuelo). */
  private schedule(ms: number): void {
    if (this.stopped) return
    this.timer = setTimeout(() => {
      void this.tick().finally(() => this.schedule(this.opts.isFocused() ? (this.opts.focusedMs ?? FOCUSED_MS) : (this.opts.idleMs ?? IDLE_MS)))
    }, ms)
  }

  /** Una pasada sobre todos los hosts: suelta los que dejaron de mirarse y sincroniza los vivos. */
  private async pass(): Promise<void> {
    const live = this.opts.enabled() ? new Set(await this.opts.hosts().catch(() => [])) : new Set<string>()
    // Hosts que ya no se miran (sin terminales, desconectados o ajuste apagado): se cierran sus túneles automáticos.
    for (const hostId of [...this.auto.keys()]) if (!live.has(hostId)) await this.release(hostId)
    for (const hostId of live) await this.sync(hostId).catch(() => undefined)
  }

  /** Cierra los túneles automáticos de un host y olvida lo que se sabía de él (incluidos los detenidos). */
  private async release(hostId: string): Promise<void> {
    const ports = this.auto.get(hostId) ?? new Set<number>()
    this.auto.delete(hostId)
    this.dismissed.delete(hostId)
    for (const port of ports) {
      this.processes.delete(`${hostId}:${port}`)
      await this.opts.unforward(hostId, port).catch(() => undefined)
    }
    if (ports.size > 0) this.changed()
  }

  /**
   * Iguala los túneles automáticos de un host con lo que escucha allá. Si el escaneo falla, lanza antes
   * de tocar nada (quien llama lo ignora): un corte de red no cierra túneles que siguen sirviendo.
   */
  private async sync(hostId: string): Promise<void> {
    const listening = new Set(await this.opts.scan(hostId))
    const auto = this.auto.get(hostId) ?? new Set<number>()
    this.auto.set(hostId, auto)
    const dismissed = this.dismissed.get(hostId)
    // Un detenido cuyo servidor ya se apagó vuelve a reenviarse si se levanta otra vez.
    if (dismissed) for (const port of dismissed) if (!listening.has(port)) dismissed.delete(port)
    for (const port of [...auto]) {
      if (listening.has(port)) continue
      auto.delete(port)
      this.processes.delete(`${hostId}:${port}`)
      await this.opts.unforward(hostId, port).catch(() => undefined)
      this.changed()
    }
    const already = new Set(this.opts.forwarded(hostId))
    for (const port of listening) {
      // Se mira en vivo, no al empezar: un "Detener" a media pasada (varias llamadas ssh) tiene que valer ya.
      if (this.dismissed.get(hostId)?.has(port)) continue
      try {
        // También los que ya figuran: `forward` reusa un túnel vivo y reabre uno que murió con un master
        // que ssh relanzó por su cuenta (`ControlMaster=auto`), cosa que el registro no ve.
        await this.opts.forward(hostId, port)
        if (already.has(port)) continue
        auto.add(port)
        const proc = await this.opts.describe(hostId, port).catch(() => null)
        if (proc) this.processes.set(`${hostId}:${port}`, proc)
        this.changed()
      } catch {
        // El túnel no se pudo abrir (el host se cayó a media pasada): se reintenta en la próxima.
      }
    }
  }
}
