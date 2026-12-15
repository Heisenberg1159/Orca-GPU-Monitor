import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const gpu = '--query-gpu=index,uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,utilization.memory'
const apps = '--query-compute-apps=gpu_uuid,pid,used_memory'
const format = '--format=csv,noheader,nounits'

const linux = `
export LC_ALL=C
uid=$(id -u) || exit 20
command -v nvidia-smi >/dev/null || exit 21
while read -r request; do
  nvidia-smi ${gpu} ${format} </dev/null || exit 22
  echo APPS
  rows=$(nvidia-smi ${apps} ${format} </dev/null) || rows=UNKNOWN
  echo "$rows"
  echo OWN
  if [ -n "$rows" ]; then
    ids=$(printf '%s\n' "$rows" | awk -F, '$2 ~ /^ *[0-9]+$/ {print $2+0}')
    if [ -n "$ids" ]; then
      ps -u "$uid" -o pid=,etimes=,comm= | awk -v ids="$ids" 'BEGIN {split(ids,a); for(i in a) keep[a[i]]=1} keep[$1]'
    fi
  fi
  echo END
done`

const windows = `
# Orca filters ProgramFiles from worker environments. NVML needs it.
$env:ProgramFiles = [Environment]::GetFolderPath('ProgramFiles')
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (!(Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)) { exit 21 }
while ($null -ne [Console]::ReadLine()) {
  nvidia-smi.exe '${gpu}' '${format}'
  if ($LASTEXITCODE) { exit 22 }
  'APPS'
  $rows = @(nvidia-smi.exe '${apps}' '${format}')
  if ($LASTEXITCODE) { $rows = @('UNKNOWN') }
  $rows
  'OWN'
  $ids = foreach ($line in $rows) {
    if ($line -match ', *([0-9]+),') { $Matches[1] }
  }
  foreach ($number in ($ids | Sort-Object -Unique)) {
    try {
      $p = Get-CimInstance Win32_Process -Filter "ProcessId=$number" -Property ProcessId,CreationDate,Name -ErrorAction Stop
      if ($p -and (Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -ErrorAction Stop).Sid -eq $owner) {
        $seconds = [math]::Floor(((Get-Date) - $p.CreationDate).TotalSeconds)
        "$number $seconds $($p.Name)"
      }
    } catch { continue }
  }
  'END'
}`

const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
function launch({ local, alias, path }) {
  const options = { windowsHide: true, stdio: ['pipe','pipe','ignore'] }
  if (!local) return spawn('ssh', ['-T','-oBatchMode=yes','-oClearAllForwardings=yes',
    '-oStrictHostKeyChecking=yes','-oConnectTimeout=6','-oServerAliveInterval=5',
    '-oServerAliveCountMax=2','-oRemoteCommand=none',alias,
    'sh -c ' + quote('test -d ' + quote(path) + ' || exit 23\n' + linux)], options)
  if (process.platform === 'win32') return spawn('powershell.exe',
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(windows,'utf16le').toString('base64')], options)
  return spawn('sh', ['-c', linux], options)
}

const numeric = s => /^\d+(\.\d+)?$/.test(s) ? Number(s) : null
const fields = line => line.split(',').map(v => v.trim())
function elapsed(seconds) {
  const parts = [Math.floor(seconds/60)%60,seconds%60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds/3600))
  return parts.map(n=>String(n).padStart(2,'0')).join(':')
}

export function parse(lines) {
  const gpus = [], processes = [], owners = new Map()
  const start = lines.indexOf('APPS'), end = lines.indexOf('OWN')
  if (start < 0 || end <= start) throw Error('DATA')
  for (const line of lines.slice(0,start)) {
    const [index,uuid,name,...values] = fields(line)
    if (numeric(index) === null || !uuid || values.length !== 7) continue
    const [util,used,total,temp,power,limit,bw] = values.map(numeric)
    gpus.push({ id:Number(index),uuid,name,util,used,total,temp,power,limit,bw })
  }
  if (!gpus.length) throw Error('NO_GPU')
  for (const line of lines.slice(end+1)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if (m) owners.set(m[1], { name:m[3], elapsed:elapsed(Number(m[2])) })
  }
  for (const line of lines.slice(start+1,end)) {
    const [uuid,pid,mem] = fields(line)
    const card = gpus.find(g=>g.uuid===uuid)
    if (card && owners.has(pid))
      processes.push({ gpu:card.id,pid:Number(pid),mem:numeric(mem),...owners.get(pid) })
  }
  return { gpus, processes, warning:lines.includes('UNKNOWN'), time:Date.now() }
}

// One request at a time. EOF also ends the remote loop if Orca kills the worker.
export function collector(target) {
  const child = launch(target)
  const stream = createInterface({input:child.stdout})
  let pending, failure, lines = []
  function stop(reason = 'STOPPED') {
    failure ??= Error(reason)
    pending?.reject(failure)
    child.stdin.destroy()
    if (child.exitCode === null && !child.killed) child.kill()
  }
  child.once('error', e=>stop(e.code))
  child.stdin.on('error', ()=>stop('PIPE'))
  child.once('close', code=>stop(({21:'NO_SMI',22:'DRIVER',23:'SSH_PATH',255:'SSH'})[code] || 'EXIT_'+code))
  stream.on('line', line=>{
    if (line !== 'END') {
      if (lines.length > 20000) return stop('DATA')
      lines.push(line)
    } else if (pending) {
      try { pending.resolve(parse(lines)) } catch (e) { pending.reject(e) }
      lines = []
    }
  })
  return { stop, async sample() {
    if (failure) throw failure
    if (pending) return pending.promise
    pending = Promise.withResolvers()
    const timer = setTimeout(()=>stop('TIMEOUT'),10000)
    child.stdin.write('sample\n')
    try { return await pending.promise }
    finally { clearTimeout(timer); pending = null }
  }}
}
