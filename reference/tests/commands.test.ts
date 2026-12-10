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

  test('registers /faq only when FAQ copy exists', () => {
    expect(names()).not.toContain('faq')
    expect(names({ faq: true })).toContain('faq')
  })

  test('registers /suggest only when a suggestions channel exists', () => {
    expect(names()).not.toContain('suggest')
    expect(names({ suggest: true })).toContain('suggest')
  })

  test('registers /issue with repository choices', () => {
    expect(names()).not.toContain('issue')
    const data = commandData({ issue: true, issueRepos: [{ name: 'App', value: 'owner/app' }] })
    const issue = data.find((command) => command.name === 'issue')
    const repo = issue?.options?.find((option) => option.name === 'repo') as
      | { choices?: { name: string; value: string }[] }
      | undefined
    expect(repo?.choices).toEqual([{ name: 'App', value: 'owner/app' }])
  })

  test('registers sources commands only when a bridge is configured', () => {
    expect(names()).not.toContain('digest')
    expect(names({ sources: true })).toEqual(expect.arrayContaining(['digest', 'sync', 'queue']))
  })
})

describe('announce channel choices', () => {
  test('uses the preset channels instead of a hardcoded list', () => {
    const announce = commandData({
      channels: [
        { key: 'announcements', name: 'announcements' },
        { key: 'presets', name: 'preset-design' },
      ],
    }).find((command) => command.name === 'announce')
    const option = announce?.options?.find((entry) => entry.name === 'channel') as
      | { choices?: { name: string; value: string }[] }
      | undefined
    expect(option?.choices?.map((choice) => choice.value)).toEqual(['announcements', 'presets'])
  })

  test('falls back to the default channel when the preset is unknown', () => {
    const announce = commandData().find((command) => command.name === 'announce')
    const option = announce?.options?.find((entry) => entry.name === 'channel') as
      | { choices?: { name: string; value: string }[] }
      | undefined
    expect(option?.choices?.[0]?.value).toBe('announcements')
    expect(option?.choices?.length).toBeLessThanOrEqual(25)
  })
})
