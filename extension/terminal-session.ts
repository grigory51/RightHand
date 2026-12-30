import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import type { Session } from './api.js'

const limit = 200000

// SerializeAddon omits the keyboard stack of each screen. Read both from the
// disposable terminal after serialization. None of these queries reach the PTY.
function saveKeyboard(terminal: Terminal, done: (modes: string) => void) {
  const depth = 16 // Maximum Kitty stack depth in xterm.js.
  const query = '\x1b[?u' + '\x1b[<u\x1b[?u'.repeat(depth - 1)
  const alternate = terminal.buffer.active.type === 'alternate'
  const flags: string[] = []
  terminal.onData((data) => {
    const reply = /^\x1b\[\?(\d+)u$/.exec(data)
    if (reply) flags.push(reply[1])
  })
  terminal.write(query + (alternate ? '\x1b[?47l' : '\x1b[?47h') + query, () => {
    const restore = (stack: string[]) => {
      while (stack.at(-1) === '0') stack.pop()
      return stack.reverse().map((mode) => '\x1b[>' + mode + 'u').join('')
    }
    const first = restore(flags.slice(0, depth))
    const second = restore(flags.slice(depth))
    const [normal, alt] = alternate ? [second, first] : [first, second]
    done(normal + (alt ? '\x1b[?47h' + alt + '\x1b[?47l' : ''))
  })
}

export class TerminalSession {
  history = ''
  private saving = false

  constructor(readonly info: Session) {}

  append(chunk: string) {
    this.history += chunk
    if (this.saving || this.history.length <= limit) return
    this.compact()
  }

  private compact() {
    this.saving = true

    // Keep a trailing, possibly incomplete escape sequence in the live stream.
    const lastEscape = this.history.lastIndexOf('\x1b')
    const end = lastEscape > limit / 2 ? lastEscape : this.history.length
    const terminal = new Terminal({
      ...this.info.size,
      allowProposedApi: true,
      vtExtensions: { kittyKeyboard: true },
    })
    const serializer = new SerializeAddon()
    terminal.loadAddon(serializer)
    terminal.write(this.history.slice(0, end), () => {
      let screen = serializer.serialize()
      if (screen.length > limit / 2) screen = serializer.serialize({ scrollback: 0 })
      saveKeyboard(terminal, (keyboard) => {
        const pending = this.history.slice(end)
        this.history = keyboard + screen + pending
        terminal.dispose()
        this.saving = false
        if (pending.length > limit) this.compact()
      })
    })
  }
}
