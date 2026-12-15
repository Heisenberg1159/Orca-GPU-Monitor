import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

// Send the bundled collector once, then one newline per sample. EOF ends the
// collector even if the worker exits without running deactivate().
const source = readFileSync(new URL('./monitor.py', import.meta.url), 'utf8')
const bootstrap = 'import sys,json;exec(json.loads(sys.stdin.readline()))'
let session

export function command(host) {
  if (!host) return ['python3', ['-u', '-c', bootstrap]]
  if (!/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]*$/.test(host))
    throw new Error('Invalid SSH host. Use an OpenSSH alias or user@host.')
  return ['ssh', ['-T', '-oBatchMode=yes', '-oConnectTimeout=6',
    '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', host,
    "python3 -u -c '" + bootstrap + "'"]]
}

function connect(host) {
  const [file, args] = command(host)
  const child = spawn(file, args, { windowsHide: true, stdio: ['pipe','pipe','ignore'] })
  const lines = createInterface({ input: child.stdout })
  let pending, timeout, idle, closed = false
  const error = host ? 'Check SSH access, known_hosts and python3 on '+host+'.' : 'Cannot start local python3.'
  function finish(result) {
    clearTimeout(timeout)
    const resolve = pending?.resolve
    pending = null
    resolve?.(result)
  }
  function close() {
    if (closed) return
    closed = true
    clearTimeout(idle)
    finish({error})
    lines.close()
    child.stdin.end()
    child.kill()
    if (session?.child === child) session = null
  }
  child.on('error', close)
  child.on('close', close)
  child.stdin.on('error', close)
  lines.on('line', line => {
    if (!pending) return
    try {
      const result = JSON.parse(line)
      if (result.error || Array.isArray(result.gpus)) finish(result)
    } catch { /* Ignore SSH login banners. */ }
  })
  child.stdin.write(JSON.stringify(source)+'\n')
  function sample() {
    if (pending) return pending.promise
    clearTimeout(idle)
    let resolve
    const promise = new Promise(done => { resolve = done })
    pending = { promise, resolve }
    timeout = setTimeout(close, 16000)
    idle = setTimeout(close, 20000)
    child.stdin.write('\n')
    return promise
  }
  return {host, child, sample, close}
}

export default function activate(orca) {
  orca.panels.handle('gpu.snapshot', async () => {
    const host = (await orca.settings.get('sshHost') || '').trim()
    if (session && session.host !== host) session.close()
    try {
      session ??= connect(host)
      return await session.sample()
    } catch (e) {
      return {error: e.message}
    }
  })
}

export function deactivate() {
  session?.close()
}
