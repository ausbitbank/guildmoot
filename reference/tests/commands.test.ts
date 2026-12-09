import { describe, expect, test } from 'bun:test'
import { commandData } from '../src/commands'

function names(options: Parameters<typeof commandData>[0] = {}) {
  return commandData(options).map((command) => command.name)
}

describe('command registration', () => {
  test('does not register /lookup without a reference dataset', () => {
    expect(names()).not.toContain('lookup')
  })

  test('registers /lookup when the preset provides a reference dataset', () => {
    expect(names({ reference: true })).toContain('lookup')
  })

  test('/lookup takes an autocompleted term', () => {
    const lookup = commandData({ reference: true }).find((command) => command.name === 'lookup')
    const option = lookup?.options?.find((entry) => entry.name === 'term') as
      | { required?: boolean; autocomplete?: boolean }
      | undefined
    expect(option?.required).toBe(true)
    expect(option?.autocomplete).toBe(true)
  })

  test('sits with the public commands rather than the staff ones', () => {
    const list = names({ reference: true })
    expect(list.indexOf('lookup')).toBeGreaterThan(list.indexOf('rules'))
    expect(list.indexOf('lookup')).toBeLessThan(list.indexOf('report'))
  })

  test('every command keeps a description', () => {
    for (const command of commandData({ reference: true })) {
      expect(command.description?.length ?? 0).toBeGreaterThan(0)
    }
  })
})
