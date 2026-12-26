// Team state store: one JSON document on disk, one writer at a time.
//
// The whole team state (roster, rooms, exchange log) lives in a single
// state.json inside the plugin's own data directory. Writes go through a
// lock file plus a write-temp-then-rename swap, so a crash mid-save can
// never leave a half-written document behind, and two plugin instances
// pointed at the same directory fail loudly instead of corrupting it.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const STATE_VERSION = 1

export function emptyState() {
  return {
    version: STATE_VERSION,
    bots: {},
    rooms: {},
    handoffs: {},
    wizard: null,
    roomLog: [],
    exchanges: [],
    createdAt: null,
    updatedAt: null,
  }
}

export class TeamStore {
  constructor(dir) {
    this.dir = dir
    this.file = join(dir, 'state.json')
    this.lockFile = join(dir, 'state.lock')
    this.state = null
    this.locked = false
  }

  load() {
    mkdirSync(this.dir, { recursive: true })
    this.acquireLock()
    if (existsSync(this.file)) {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      if (parsed.version !== STATE_VERSION) {
        throw new Error(`xyx-bot-team: unsupported state version ${parsed.version} in ${this.file}`)
      }
      this.state = parsed
    } else {
      const now = new Date().toISOString()
      this.state = emptyState()
      this.state.createdAt = now
      this.state.updatedAt = now
      this.save()
    }
    return this.state
  }

  save() {
    if (!this.state) throw new Error('xyx-bot-team: save() before load()')
    this.state.updatedAt = new Date().toISOString()
    const tmp = `${this.file}.tmp-${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8')
    renameSync(tmp, this.file)
  }

  acquireLock() {
    try {
      writeFileSync(this.lockFile, `${process.pid}\n`, { flag: 'wx' })
      this.locked = true
      return
    } catch {
      // Fall through to the stale-lock check below.
    }
    // A previous instance that was force-killed (taskkill /F, crash,
    // power loss) never ran close(), so its lock file survives. If the
    // pid recorded in it is no longer running, the lock is stale:
    // reclaim it instead of refusing to start forever. A live pid —
    // including this process opening the store twice — still refuses.
    if (this.reclaimStaleLock()) {
      try {
        writeFileSync(this.lockFile, `${process.pid}\n`, { flag: 'wx' })
        this.locked = true
        return
      } catch {
        // Lost the race to another starter; refuse below.
      }
    }
    throw new Error(`xyx-bot-team: state directory is locked by another instance: ${this.dir}`)
  }

  reclaimStaleLock() {
    let pid
    try {
      pid = Number.parseInt(readFileSync(this.lockFile, 'utf8').trim(), 10)
    } catch {
      return false
    }
    if (!Number.isInteger(pid) || pid <= 0) {
      // Unreadable/garbage lock content cannot belong to a live writer
      // (writers always record their pid), so it is safe to reclaim.
      rmSync(this.lockFile, { force: true })
      return true
    }
    if (pid === process.pid) return false
    try {
      process.kill(pid, 0)
      return false // signal delivered: owner is alive
    } catch (err) {
      if (err?.code === 'EPERM') return false // exists, just not ours
      // ESRCH: no such process — the lock is stale.
      rmSync(this.lockFile, { force: true })
      return true
    }
  }

  close() {
    if (this.locked) {
      rmSync(this.lockFile, { force: true })
      this.locked = false
    }
  }
}

export function openStore(dir) {
  const store = new TeamStore(dir)
  store.load()
  return store
}
