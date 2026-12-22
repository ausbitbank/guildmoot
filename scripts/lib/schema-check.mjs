/**
 * Zero-dependency JSON Schema checker for the subset used by Guildmoot's
 * schemas. Supports local `$ref`, types, const/enum, string/number/array/object
 * bounds, patterns, uniqueItems, required fields, properties and
 * additionalProperties (boolean or schema). It is deliberately small: the
 * repository ships no npm dependencies, and both preset and reference schemas
 * stay inside this subset.
 */

import { readFileSync } from 'node:fs'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function formatPath(path) {
  return path.length > 0 ? path : '$'
}

function deepEqual(a, b) {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => deepEqual(value, b[index]))
  }
  if (isObject(a) && isObject(b)) {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    return aKeys.length === bKeys.length && aKeys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  }
  return false
}

function typeMatches(value, type) {
  switch (type) {
    case 'object':
      return isObject(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'integer':
      return Number.isInteger(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return true
  }
}

function resolveRef(ref, rootSchema) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    throw new Error(`Unsupported $ref "${ref}"`)
  }
  let current = rootSchema
  for (const rawPart of ref.slice(2).split('/')) {
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!isObject(current) || !Object.hasOwn(current, part)) {
      throw new Error(`Unresolved $ref "${ref}"`)
    }
    current = current[part]
  }
  return current
}

function isUri(value) {
  try {
    // eslint-disable-next-line no-new
    new URL(value)
    return true
  } catch {
    return false
  }
}

function checkNode(value, schema, path, rootSchema, findings, options) {
  if (schema === true || schema === undefined || schema === null) return
  if (schema === false) {
    findings.push({ path, keyword: 'false', message: 'is not allowed' })
    return
  }
  if (!isObject(schema)) return

  if (schema.$ref) {
    checkNode(value, resolveRef(schema.$ref, rootSchema), path, rootSchema, findings, options)
    return
  }

  const at = formatPath(path)
  const push = (keyword, message) => findings.push({ path, keyword, message: `${at}: ${message}` })

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((type) => typeMatches(value, type))) {
      push('type', `must be ${types.join(' or ')}`)
      return
    }
  }

  if (Object.hasOwn(schema, 'const') && !deepEqual(value, schema.const)) {
    push('const', `must equal ${JSON.stringify(schema.const)}`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => deepEqual(value, item))) {
    push('enum', `must be one of ${schema.enum.map((item) => JSON.stringify(item)).join(', ')}`)
  }

  if (typeof value === 'string') {
    const length = [...value].length
    if (schema.minLength !== undefined && length < schema.minLength) {
      push('minLength', `must be at least ${schema.minLength} character(s)`)
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      push('maxLength', `must be at most ${schema.maxLength} character(s)`)
    }
    if (schema.pattern !== undefined) {
      let matched = true
      try {
        matched = new RegExp(schema.pattern, 'u').test(value)
      } catch {
        matched = false
      }
      if (!matched) push('pattern', `must match pattern ${schema.pattern}`)
    }
    if (schema.format === 'uri' && !isUri(value)) push('format', 'must be a URI')
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      push('minimum', `must be at least ${schema.minimum}`)
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      push('maximum', `must be at most ${schema.maximum}`)
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      push('exclusiveMinimum', `must be greater than ${schema.exclusiveMinimum}`)
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      push('exclusiveMaximum', `must be less than ${schema.exclusiveMaximum}`)
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      push('minItems', `must contain at least ${schema.minItems} item(s)`)
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      push('maxItems', `must contain at most ${schema.maxItems} item(s)`)
    }
    if (schema.uniqueItems) {
      for (let index = 0; index < value.length; index += 1) {
        if (value.slice(0, index).some((previous) => deepEqual(previous, value[index]))) {
          push('uniqueItems', 'must not contain duplicate items')
          break
        }
      }
    }
    if (schema.items !== undefined) {
      value.forEach((item, index) => {
        const itemPath = `${path}[${index}]`
        checkNode(item, schema.items, itemPath, rootSchema, findings, options)
      })
    }
  }

  if (isObject(value)) {
    const keys = Object.keys(value)
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) {
      push(
        'minProperties',
        `must have at least ${schema.minProperties} propert${schema.minProperties === 1 ? 'y' : 'ies'}`,
      )
    }
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) {
      push('maxProperties', `must have at most ${schema.maxProperties} properties`)
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key)) push('required', `missing required field "${key}"`)
      }
    }
    const properties = isObject(schema.properties) ? schema.properties : {}
    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key
      if (Object.hasOwn(properties, key)) {
        checkNode(value[key], properties[key], childPath, rootSchema, findings, options)
        continue
      }
      if (schema.additionalProperties === false) {
        findings.push({
          path: childPath,
          keyword: 'additionalProperties',
          message: `${formatPath(childPath)}: unknown field "${key}"`,
        })
      } else if (isObject(schema.additionalProperties)) {
        checkNode(value[key], schema.additionalProperties, childPath, rootSchema, findings, options)
      }
    }
  }
}

export function checkSchemaFindings(value, schema, options = {}) {
  const findings = []
  checkNode(value, schema, '', schema, findings, options)
  return findings
}

export function checkSchema(value, schema, options = {}) {
  return checkSchemaFindings(value, schema, options).map((finding) => finding.message)
}

export function loadSchema(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}
