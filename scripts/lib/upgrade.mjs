import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { validatePreset } from './validate.mjs'

export const SIDECAR_NAME = '.guildmoot-source.json'

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.next', '.turbo'])
const SKIP_FILES = new Set([SIDECAR_NAME, '.DS_Store'])

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepEqual(a, b) {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => deepEqual(value, b[index]))
  }
  if (isObject(a) && isObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    return keysA.length === keysB.length && keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  }
  return false
}

export function hashText(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function toPosix(path) {
  return path.split(sep).join('/')
}

/** Read every regular text file under a preset folder, excluding the sidecar. */
export function readPresetFiles(dir) {
  const files = {}
  if (!dir || !existsSync(dir)) return files
  const walk = (current) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      if (SKIP_FILES.has(entry.name)) continue
      if (entry.name === '.env' || entry.name.startsWith('.env.')) continue
      const relativePath = toPosix(relative(dir, full))
      files[relativePath] = readFileSync(full, 'utf8')
    }
  }
  walk(dir)
  return files
}

export function hashFiles(files) {
  const hashes = {}
  for (const path of Object.keys(files).sort()) {
    hashes[path] = hashText(files[path])
  }
  return hashes
}

export function hashTree(files) {
  const hash = createHash('sha256')
  for (const path of Object.keys(files).sort()) {
    hash.update(path)
    hash.update('\0')
    hash.update(String(files[path]))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function buildSourceSidecar({ sourcePreset, sourcePath, sourceVersion, localId, baseFiles }) {
  const files = hashFiles(baseFiles)
  const sourceHash = hashTree(baseFiles)
  return {
    schemaVersion: 1,
    source: sourcePreset,
    sourcePreset,
    sourcePath,
    sourceVersion: sourceVersion ?? '',
    localId: localId ?? '',
    hash: sourceHash,
    sourceHash,
    files,
    baseFiles,
  }
}

export function writeSourceSidecar(localDir, sidecar) {
  writeFileSync(join(localDir, SIDECAR_NAME), `${JSON.stringify(sidecar, null, 2)}\n`)
}

export function createSourceSidecar(sourceDir, localDir, options = {}) {
  const baseFiles = readPresetFiles(sourceDir)
  const sidecar = buildSourceSidecar({
    sourcePreset: options.sourcePreset ?? '',
    sourcePath: options.sourcePath ?? '',
    sourceVersion: options.sourceVersion,
    localId: options.localId,
    baseFiles,
  })
  if (localDir) writeSourceSidecar(localDir, sidecar)
  return sidecar
}

export function readSourceSidecar(localDir) {
  const path = join(localDir, SIDECAR_NAME)
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8'))
}

function normalizeHunks(baseLines, variantLines) {
  const n = baseLines.length
  const m = variantLines.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = baseLines[i] === variantLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const matches = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (baseLines[i] === variantLines[j]) {
      matches.push([i, j])
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i += 1
    } else {
      j += 1
    }
  }
  matches.push([n, m])
  const hunks = []
  let bi = 0
  let vi = 0
  for (const [mi, mj] of matches) {
    if (mi > bi || mj > vi) {
      hunks.push({ start: bi, end: mi, lines: variantLines.slice(vi, mj) })
    }
    bi = mi + 1
    vi = mj + 1
  }
  return hunks
}

function hunksConflict(a, b) {
  const aInsert = a.start === a.end
  const bInsert = b.start === b.end
  if (aInsert && bInsert) return a.start === b.start
  if (aInsert) return a.start >= b.start && a.start <= b.end
  if (bInsert) return b.start >= a.start && b.start <= a.end
  return a.start < b.end && b.start < a.end
}

/** Line-based three-way merge for markdown and other plain text files. */
export function threeWayMergeText(base, local, upstream) {
  if (local === base) return { content: upstream, conflict: false }
  if (upstream === base) return { content: local, conflict: false }
  if (local === upstream) return { content: local, conflict: false }
  const baseLines = base.split('\n')
  const localHunks = normalizeHunks(baseLines, local.split('\n'))
  const upstreamHunks = normalizeHunks(baseLines, upstream.split('\n'))
  const hunks = []
  for (const hunk of [...localHunks, ...upstreamHunks]) {
    const existing = hunks.find(
      (entry) =>
        entry.start === hunk.start &&
        entry.end === hunk.end &&
        entry.lines.length === hunk.lines.length &&
        entry.lines.every((line, index) => line === hunk.lines[index]),
    )
    if (!existing) hunks.push(hunk)
  }
  for (let i = 0; i < hunks.length; i += 1) {
    for (let j = i + 1; j < hunks.length; j += 1) {
      if (hunksConflict(hunks[i], hunks[j])) {
        return { content: local, conflict: true }
      }
    }
  }
  const merged = [...baseLines]
  for (const hunk of [...hunks].sort((a, b) => b.start - a.start || b.end - a.end)) {
    merged.splice(hunk.start, hunk.end - hunk.start, ...hunk.lines)
  }
  return { content: merged.join('\n'), conflict: false }
}

const MISSING = Symbol('missing')

function identityField(arrays) {
  const fields = ['key', 'name', 'id']
  for (const field of fields) {
    for (const array of arrays) {
      if (!array.every((item) => isObject(item) && typeof item[field] === 'string')) continue
      const values = array.map((item) => item[field])
      if (new Set(values).size !== values.length) continue
      return field
    }
  }
  return null
}

function mergeJsonValues(base, local, upstream, path, conflicts) {
  if (local === MISSING && upstream === MISSING) return MISSING
  if (deepEqual(local, upstream)) return local
  if (deepEqual(local, base)) return upstream
  if (deepEqual(upstream, base)) return local

  if (local === MISSING || upstream === MISSING) {
    conflicts.push({ path, message: 'deleted on one side and modified on the other' })
    return local === MISSING ? MISSING : local
  }

  if (isObject(local) && isObject(upstream) && (isObject(base) || base === MISSING)) {
    const baseObject = base === MISSING ? {} : base
    const result = {}
    const keys = new Set([...Object.keys(baseObject), ...Object.keys(local), ...Object.keys(upstream)])
    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key
      const merged = mergeJsonValues(
        Object.hasOwn(baseObject, key) ? baseObject[key] : MISSING,
        Object.hasOwn(local, key) ? local[key] : MISSING,
        Object.hasOwn(upstream, key) ? upstream[key] : MISSING,
        childPath,
        conflicts,
      )
      if (merged !== MISSING) result[key] = merged
    }
    return result
  }

  if (Array.isArray(local) && Array.isArray(upstream) && (Array.isArray(base) || base === MISSING)) {
    const baseArray = base === MISSING ? [] : base
    const field = identityField([baseArray, local, upstream])
    if (field) {
      const baseMap = new Map(baseArray.map((item) => [item[field], item]))
      const localMap = new Map(local.map((item) => [item[field], item]))
      const upstreamMap = new Map(upstream.map((item) => [item[field], item]))
      const order = []
      const add = (id) => {
        if (!order.includes(id)) order.push(id)
      }
      baseArray.forEach((item) => add(item[field]))
      local.forEach((item) => add(item[field]))
      upstream.forEach((item) => add(item[field]))
      const result = []
      for (const id of order) {
        const merged = mergeJsonValues(
          baseMap.has(id) ? baseMap.get(id) : MISSING,
          localMap.has(id) ? localMap.get(id) : MISSING,
          upstreamMap.has(id) ? upstreamMap.get(id) : MISSING,
          `${path}[${field}=${id}]`,
          conflicts,
        )
        if (merged !== MISSING) result.push(merged)
      }
      return result
    }
  }

  conflicts.push({ path, message: 'both local and upstream changed this value' })
  return local
}

/** Structural three-way merge for JSON documents. */
export function threeWayMergeJson(baseText, localText, upstreamText) {
  let base
  let local
  let upstream
  try {
    base = JSON.parse(baseText)
    local = JSON.parse(localText)
    upstream = JSON.parse(upstreamText)
  } catch {
    return { ...threeWayMergeText(baseText, localText, upstreamText), format: 'text' }
  }
  const conflicts = []
  const merged = mergeJsonValues(base, local, upstream, '', conflicts)
  if (conflicts.length > 0) {
    return { content: localText, conflict: true, conflicts, format: 'json' }
  }
  return { content: `${JSON.stringify(merged, null, 2)}\n`, conflict: false, conflicts: [], format: 'json' }
}

function mergeFileContents(path, baseText, localText, upstreamText) {
  if (path.endsWith('.json') && baseText !== undefined && localText !== undefined && upstreamText !== undefined) {
    const merged = threeWayMergeJson(baseText, localText, upstreamText)
    return { content: merged.content, conflict: merged.conflict, conflicts: merged.conflicts ?? [] }
  }
  if (baseText !== undefined && localText !== undefined && upstreamText !== undefined) {
    return threeWayMergeText(baseText, localText, upstreamText)
  }
  return { content: localText ?? upstreamText, conflict: true, conflicts: [] }
}

function safeRelative(path) {
  if (typeof path !== 'string' || path.length === 0) return null
  if (path.startsWith('/') || path.includes('\0')) return null
  const normalized = path.replace(/\\/g, '/')
  if (normalized.split('/').includes('..')) return null
  if (normalized === SIDECAR_NAME) return null
  if (normalized === '.env' || normalized.startsWith('.env.')) return null
  const first = normalized.split('/')[0]
  if (first === 'reference' || first === 'sources') return null
  return normalized
}

function validateMergedFiles(files) {
  const errors = []
  let preset
  try {
    preset = JSON.parse(files['preset.json'] ?? '{}')
  } catch (error) {
    errors.push(`preset.json: invalid JSON after merge: ${error instanceof Error ? error.message : String(error)}`)
    return errors
  }
  if (!isObject(preset)) {
    errors.push('preset.json: must be a JSON object')
    return errors
  }
  const readCopy = (relativePath) => (Object.hasOwn(files, relativePath) ? files[relativePath] : null)
  errors.push(...validatePreset(preset, { readCopy }).errors)
  return errors
}

function mergeWithHashesOnly(baseHash, localText, upstreamText) {
  if (localText === undefined && upstreamText === undefined) return { content: undefined }
  if (localText !== undefined && upstreamText !== undefined && localText === upstreamText) {
    return { content: localText }
  }
  const localHash = localText === undefined ? null : hashText(localText)
  const upstreamHash = upstreamText === undefined ? null : hashText(upstreamText)
  if (localHash !== baseHash && upstreamHash !== baseHash) {
    return { content: localText, conflict: true }
  }
  if (localHash === baseHash) {
    return { content: upstreamText, conflict: false }
  }
  return { content: localText, conflict: false }
}

/**
 * Compute an upgrade plan without touching disk.
 * Returns merged file contents, per-path change actions, conflict report and
 * validation errors. Only files under the local preset folder are considered.
 */
export function planUpgrade({ localDir, sourceDir, sidecar, sourceId, sourceVersion }) {
  const baseFiles = isObject(sidecar?.baseFiles) ? sidecar.baseFiles : isObject(sidecar?.base) ? sidecar.base : {}
  const baseHashes = isObject(sidecar?.files) ? sidecar.files : {}
  const hasBaseContent = Object.keys(baseFiles).length > 0
  const localFiles = readPresetFiles(localDir)
  const upstreamFiles = readPresetFiles(sourceDir)

  const mergedFiles = { ...localFiles }
  const changes = []
  const conflicts = []
  const allPaths = new Set([
    ...Object.keys(baseFiles),
    ...Object.keys(baseHashes),
    ...Object.keys(localFiles),
    ...Object.keys(upstreamFiles),
  ])

  for (const rawPath of [...allPaths].sort()) {
    const path = safeRelative(rawPath)
    if (!path) continue
    const inBase = Object.hasOwn(baseFiles, path) || Object.hasOwn(baseHashes, path)
    const baseText = Object.hasOwn(baseFiles, path) ? baseFiles[path] : undefined
    const baseHash = Object.hasOwn(baseHashes, path)
      ? baseHashes[path]
      : baseText !== undefined
        ? hashText(baseText)
        : undefined
    const localText = Object.hasOwn(localFiles, path) ? localFiles[path] : undefined
    const upstreamText = Object.hasOwn(upstreamFiles, path) ? upstreamFiles[path] : undefined

    if (!inBase) {
      if (localText === undefined && upstreamText === undefined) continue
      if (upstreamText === undefined) {
        // Local-only file: leave it alone.
        continue
      }
      if (localText === undefined) {
        mergedFiles[path] = upstreamText
        changes.push({ path, action: 'add' })
        continue
      }
      if (localText === upstreamText) continue
      conflicts.push({
        path,
        message: 'file exists locally and was added upstream with different content',
      })
      mergedFiles[path] = localText
      continue
    }

    if (!hasBaseContent) {
      const result = mergeWithHashesOnly(baseHash, localText, upstreamText)
      if (result.conflict) {
        conflicts.push({ path, message: 'both local and upstream changed since the source snapshot' })
        continue
      }
      if (result.content === undefined) {
        if (localText !== undefined) {
          changes.push({ path, action: 'delete' })
          delete mergedFiles[path]
        }
        continue
      }
      if (result.content !== localText) {
        mergedFiles[path] = result.content
        changes.push({ path, action: localText === undefined ? 'add' : 'update' })
      }
      continue
    }

    if (localText === undefined && upstreamText === undefined) continue
    if (localText === undefined) {
      if (upstreamText === baseText) {
        // User deleted the file and upstream did not change it; respect the deletion.
        continue
      }
      conflicts.push({ path, message: 'file was deleted locally and modified upstream' })
      continue
    }
    if (upstreamText === undefined) {
      if (localText === baseText) {
        changes.push({ path, action: 'delete' })
        delete mergedFiles[path]
      } else {
        conflicts.push({ path, message: 'file was modified locally and deleted upstream' })
      }
      continue
    }

    const merged = mergeFileContents(path, baseText, localText, upstreamText)
    if (merged.conflict) {
      const detail =
        merged.conflicts && merged.conflicts.length > 0
          ? `conflict at ${merged.conflicts.map((conflict) => conflict.path || '(root)').join(', ')}`
          : 'overlapping edits'
      conflicts.push({ path, message: detail })
      mergedFiles[path] = localText
      continue
    }
    if (merged.content !== localText) {
      mergedFiles[path] = merged.content
      changes.push({ path, action: 'update' })
    }
  }

  const validationErrors = conflicts.length === 0 ? validateMergedFiles(mergedFiles) : []

  return {
    localDir,
    sourceDir,
    sourceId: sourceId ?? sidecar?.source ?? sidecar?.sourcePreset ?? '',
    sourceVersion: sourceVersion ?? sidecar?.sourceVersion ?? '',
    localId: sidecar?.localId ?? '',
    sourcePath: sidecar?.sourcePath ?? '',
    changes,
    conflicts,
    validationErrors,
    mergedFiles,
    upstreamFiles,
    baseFiles,
    hasChanges: changes.length > 0,
  }
}

/** Write a successful plan and refresh the provenance sidecar. */
export function applyUpgrade(plan, options = {}) {
  if (plan.conflicts.length > 0) throw new Error('Cannot apply an upgrade with unresolved conflicts')
  if (plan.validationErrors.length > 0) {
    throw new Error(`Refusing to write invalid preset:\n- ${plan.validationErrors.join('\n- ')}`)
  }
  if (plan.changes.length > 0) {
    const errors = validateMergedFiles(plan.mergedFiles)
    if (errors.length > 0) {
      throw new Error(`Refusing to write invalid preset:\n- ${errors.join('\n- ')}`)
    }
  }
  const localDir = resolve(plan.localDir)
  const insideLocal = (relativePath) => {
    const normalized = safeRelative(relativePath)
    if (!normalized) return null
    const full = resolve(localDir, normalized)
    return full.startsWith(localDir + sep) ? full : null
  }

  // Preflight every path before writing anything so a refusal cannot leave a
  // partial merge behind.
  const writes = []
  for (const change of plan.changes) {
    const full = insideLocal(change.path)
    if (!full) throw new Error(`Refusing to write outside the local preset: ${change.path}`)
    let current = localDir
    for (const part of relative(localDir, full).split(sep)) {
      current = join(current, part)
      try {
        if (lstatSync(current).isSymbolicLink()) {
          throw new Error(`Refusing to follow a symlink in the local preset: ${change.path}`)
        }
      } catch (error) {
        if (error && error.code === 'ENOENT') break
        throw error
      }
    }
    writes.push({ change, full })
  }

  for (const { change, full } of writes) {
    if (change.action === 'delete') {
      if (existsSync(full)) rmSync(full, { force: true })
      continue
    }
    const content = plan.mergedFiles[change.path]
    if (typeof content !== 'string') continue
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }

  const sidecar = buildSourceSidecar({
    sourcePreset: plan.sourceId,
    sourcePath: options.sourcePath ?? plan.sourcePath ?? `presets/${plan.sourceId}`,
    sourceVersion: plan.sourceVersion,
    localId: options.localId ?? plan.localId ?? '',
    baseFiles: plan.upstreamFiles,
  })
  writeSourceSidecar(localDir, sidecar)

  plan.changes.forEach((change) => {
    change.applied = true
  })
  return { sidecar, applied: plan.changes.length }
}

export function formatDiff(path, before, after) {
  const lines = [`--- ${path}`, `+++ ${path}`]
  const beforeLines = (before ?? '').split('\n')
  const afterLines = (after ?? '').split('\n')
  const max = Math.max(beforeLines.length, afterLines.length)
  for (let index = 0; index < max; index += 1) {
    const a = beforeLines[index]
    const b = afterLines[index]
    if (a === b) {
      if (a !== undefined) lines.push(` ${a}`)
    } else {
      if (a !== undefined) lines.push(`-${a}`)
      if (b !== undefined) lines.push(`+${b}`)
    }
  }
  return lines.join('\n')
}

export function formatUpgradeReport(plan, localLabel) {
  const lines = []
  if (plan.conflicts.length === 0 && plan.changes.length === 0 && plan.validationErrors.length === 0) {
    lines.push(`Up to date: ${localLabel} matches upstream preset "${plan.sourceId}"`)
    return lines.join('\n')
  }
  lines.push(`Upgrade ${localLabel} from source preset "${plan.sourceId}"`)
  for (const conflict of plan.conflicts) {
    lines.push(`  conflict  ${conflict.path}: ${conflict.message}`)
  }
  for (const error of plan.validationErrors) {
    lines.push(`  invalid   ${error}`)
  }
  for (const change of plan.changes) {
    lines.push(`  ${change.action}      ${change.path}`)
  }
  return lines.join('\n')
}

export function isLocalPresetDir(dir) {
  try {
    return statSync(dir).isDirectory() && lstatSync(join(dir, SIDECAR_NAME)).isFile()
  } catch {
    return false
  }
}
