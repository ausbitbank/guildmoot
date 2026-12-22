import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

/**
 * Release policy.
 *
 * `reference` and `sources` ship on their own cadence, so their package
 * versions are explicitly independent of the root kit version. Every other
 * subpackage is expected to match the root version. Override the policy with
 * `checkRelease(root, { policy: { independent: [...] } })` or `--independent`.
 */
export const RELEASE_POLICY = {
  rootPackage: 'package.json',
  changelog: 'CHANGELOG.md',
  subpackages: [
    { name: 'reference', path: 'reference/package.json' },
    { name: 'sources', path: 'sources/package.json' },
  ],
  independent: ['reference', 'sources'],
  docsFiles: [
    'README.md',
    'AGENTS.md',
    'llms.txt',
    'docs',
    'presets/README.md',
    'prompts',
    'templates',
  ],
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/

export function parseSemver(value) {
  const match = SEMVER.exec(String(value ?? ''))
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1
  }
  return 0
}

export function parseChangelog(text) {
  const sections = []
  let current = null
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      if (current) {
        current.body = current.lines.join('\n').trim()
        delete current.lines
        sections.push(current)
      }
      current = { title: heading[1], lines: [] }
      continue
    }
    if (current) current.lines.push(line)
  }
  if (current) {
    current.body = current.lines.join('\n').trim()
    delete current.lines
    sections.push(current)
  }
  return sections
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateChangelog(text, rootVersion) {
  const errors = []
  const sections = parseChangelog(text)
  if (sections.length === 0) {
    errors.push('CHANGELOG.md: no version sections found')
    return { errors, sections: [] }
  }
  const releases = []
  let unreleasedCount = 0
  let sawRelease = false
  const seenVersions = new Set()
  for (const [index, section] of sections.entries()) {
    if (section.title === 'Unreleased') {
      unreleasedCount += 1
      if (unreleasedCount > 1) errors.push(`CHANGELOG.md: duplicate Unreleased section`)
      if (index !== 0 || sawRelease) {
        errors.push('CHANGELOG.md: Unreleased must be the first section when present')
      }
      if (!section.body) errors.push('CHANGELOG.md: Unreleased section is empty')
      continue
    }
    sawRelease = true
    const match = /^v?(\d+\.\d+\.\d+)(?:\s+[—-]\s+(\d{4}-\d{2}-\d{2}))?$/.exec(section.title)
    if (!match) {
      errors.push(
        `CHANGELOG.md: invalid section heading "## ${section.title}" (expected "## X.Y.Z — YYYY-MM-DD" or "## Unreleased")`,
      )
      continue
    }
    const [, version, date] = match
    if (!date) {
      errors.push(`CHANGELOG.md: release ${version} must include a date ("## ${version} — YYYY-MM-DD")`)
    } else if (!validDate(date)) {
      errors.push(`CHANGELOG.md: release ${version} has invalid date ${date}`)
    }
    if (seenVersions.has(version)) errors.push(`CHANGELOG.md: duplicate release section ${version}`)
    seenVersions.add(version)
    if (!section.body) errors.push(`CHANGELOG.md: release ${version} section is empty`)
    if (releases.length > 0 && compareSemver(version, releases.at(-1).version) >= 0) {
      errors.push(
        `CHANGELOG.md: versions must be in descending order (${version} appears after ${releases.at(-1).version})`,
      )
    }
    releases.push({ version, date: date ?? null })
  }
  if (releases.length === 0) errors.push('CHANGELOG.md: no released version section found')
  if (rootVersion && parseSemver(rootVersion)) {
    if (!releases.some((release) => release.version === rootVersion)) {
      errors.push(`CHANGELOG.md: package version ${rootVersion} has no release section`)
    } else if (releases[0].version !== rootVersion) {
      errors.push(
        `CHANGELOG.md: latest release section ${releases[0].version} does not match package version ${rootVersion}`,
      )
    }
  }
  return { errors, sections, releases }
}

function collectDocs(root, entries) {
  const files = []
  const addPath = (fullPath) => {
    if (!existsSync(fullPath)) return
    const info = statSync(fullPath)
    if (info.isDirectory()) {
      for (const entry of readdirSync(fullPath, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'assets') continue
        addPath(join(fullPath, entry.name))
      }
      return
    }
    if (!info.isFile()) return
    if (!/\.(md|mdx|txt)$/i.test(fullPath)) return
    files.push(fullPath)
  }
  for (const entry of entries ?? []) addPath(resolve(root, entry))
  return [...new Set(files)].sort()
}

export function checkDocsVersions(root, rootVersion, options = {}) {
  const errors = []
  const warnings = []
  const independent = new Set(
    (options.independent ?? RELEASE_POLICY.independent).map((value) => String(value).toLowerCase()),
  )
  const subpackageVersions = new Map()
  for (const subpackage of options.subpackages ?? RELEASE_POLICY.subpackages) {
    const full = resolve(root, subpackage.path)
    if (!existsSync(full)) continue
    try {
      const json = JSON.parse(readFileSync(full, 'utf8'))
      subpackageVersions.set(subpackage.name.toLowerCase(), json.version)
      if (json.name) subpackageVersions.set(String(json.name).toLowerCase(), json.version)
    } catch {
      // Parsing errors are reported by the package check.
    }
  }
  for (const file of collectDocs(root, options.docsFiles ?? RELEASE_POLICY.docsFiles)) {
    const text = readFileSync(file, 'utf8')
    const relativePath = relative(root, file).split(sep).join('/')
    const findings = []
    const packagePattern =
      /\b(guildmoot(?:-reference|-sources)?)\s*(?:@|version\s*[:=]?|v)\s*v?(\d+\.\d+\.\d+)\b/gi
    for (const match of text.matchAll(packagePattern)) {
      findings.push({ packageName: match[1].toLowerCase(), version: match[2], line: lineOf(text, match.index) })
    }
    const badgePattern = /\bversion[-_]v?(\d+\.\d+\.\d+)(?:[-_](?:blue|green|brightgreen|orange|red|informational))?\b/gi
    for (const match of text.matchAll(badgePattern)) {
      findings.push({ packageName: 'root', version: match[1], line: lineOf(text, match.index) })
    }
    const keywordPattern = /\b(?:current\s+)?(?:kit\s+)?version\s*[:=]\s*v?(\d+\.\d+\.\d+)\b/gi
    for (const match of text.matchAll(keywordPattern)) {
      findings.push({ packageName: 'root', version: match[1], line: lineOf(text, match.index) })
    }
    for (const finding of findings) {
      let expected = rootVersion
      if (finding.packageName.startsWith('guildmoot-')) {
        const isIndependent =
          independent.has(finding.packageName) ||
          [...independent].some((name) => finding.packageName.includes(name))
        if (isIndependent && subpackageVersions.has(finding.packageName)) {
          expected = subpackageVersions.get(finding.packageName)
        }
      }
      if (expected && finding.version !== expected) {
        errors.push(
          `${relativePath}:${finding.line}: version mention ${finding.version} does not match ${finding.packageName} version ${expected}`,
        )
      }
    }
  }
  return { errors, warnings }
}

function lineOf(text, index) {
  let line = 1
  for (let cursor = 0; cursor < index && cursor < text.length; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1
  }
  return line
}

function normalizePolicy(options = {}) {
  const policy = {
    ...RELEASE_POLICY,
    ...(options.policy ?? {}),
  }
  if (options.independent) policy.independent = options.independent
  return policy
}

export function checkRelease(root, options = {}) {
  const resolvedRoot = resolve(root)
  const policy = normalizePolicy(options)
  const errors = []
  const warnings = []
  const versions = {}

  const rootPackagePath = resolve(resolvedRoot, policy.rootPackage)
  let rootPackage = null
  try {
    rootPackage = JSON.parse(readFileSync(rootPackagePath, 'utf8'))
  } catch (error) {
    errors.push(`${policy.rootPackage}: cannot read (${error instanceof Error ? error.message : error})`)
  }
  const rootVersion = rootPackage?.version
  if (rootPackage && !parseSemver(rootVersion)) {
    errors.push(`${policy.rootPackage}: invalid or missing semver version "${rootVersion ?? ''}"`)
  }
  if (rootPackage) versions.root = rootVersion

  const independent = new Set(
    (policy.independent ?? []).map((value) => String(value).toLowerCase()),
  )
  for (const subpackage of policy.subpackages ?? []) {
    const full = resolve(resolvedRoot, subpackage.path)
    if (!existsSync(full)) {
      warnings.push(`${subpackage.path}: package not found (independent subpackage skipped)`)
      continue
    }
    try {
      const json = JSON.parse(readFileSync(full, 'utf8'))
      versions[subpackage.name] = json.version
      if (!parseSemver(json.version)) {
        errors.push(`${subpackage.path}: invalid or missing semver version "${json.version ?? ''}"`)
        continue
      }
      const isIndependent =
        independent.has(subpackage.name.toLowerCase()) ||
        independent.has(subpackage.path.toLowerCase()) ||
        (json.name && independent.has(String(json.name).toLowerCase()))
      if (!isIndependent && rootVersion && json.version !== rootVersion) {
        errors.push(
          `${subpackage.path}: version ${json.version} does not match root version ${rootVersion} (declare it independent in RELEASE_POLICY if that is intentional)`,
        )
      }
    } catch (error) {
      errors.push(`${subpackage.path}: invalid JSON (${error instanceof Error ? error.message : error})`)
    }
  }

  const changelogPath = resolve(resolvedRoot, policy.changelog)
  if (!existsSync(changelogPath)) {
    errors.push(`${policy.changelog}: file not found`)
  } else {
    const changelog = validateChangelog(readFileSync(changelogPath, 'utf8'), rootVersion)
    errors.push(...changelog.errors)
  }

  const docs = checkDocsVersions(resolvedRoot, rootVersion, {
    independent: policy.independent,
    subpackages: policy.subpackages,
    docsFiles: policy.docsFiles,
  })
  errors.push(...docs.errors)
  warnings.push(...docs.warnings)

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    versions,
    rootVersion,
    policy,
  }
}
