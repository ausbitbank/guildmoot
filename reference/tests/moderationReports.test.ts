import { describe, expect, test } from 'bun:test'
import { appealButtons, appealEmbed, reportButtons, reportEmbed } from '../src/moderation/reports'
import type { AppealRecord, ReportRecord } from '../src/store'

const report: ReportRecord = {
  id: 7,
  guild_id: 'guild-1',
  reporter_id: 'reporter-1',
  target_id: 'target-1',
  reason: 'Spam',
  link: null,
  status: 'open',
  claimed_by: null,
  created_at: '2026-12-11T09:00:00.000Z',
  resolved_at: null,
  channel_id: null,
  message_id: null,
  resolved_by: null,
  resolution: null,
  claimed_at: null,
}

const appeal: AppealRecord = {
  id: 3,
  guild_id: 'guild-1',
  member_id: 'member-1',
  action: 'Timeout',
  reason: 'Please review',
  status: 'open',
  reviewer_id: null,
  created_at: '2026-12-11T09:00:00.000Z',
  resolved_at: null,
  channel_id: null,
  message_id: null,
  outcome: null,
  resolution_note: null,
  action_ref: null,
}

describe('moderation embeds', () => {
  test('report embed names the reporter and buttons expose claim/resolve', () => {
    const embed = reportEmbed(report).toJSON()
    expect(JSON.stringify(embed.fields)).toContain('<@reporter-1>')
    const ids = reportButtons(report).flatMap((row) =>
      row.components.map((button) => (button.data as { custom_id?: string }).custom_id),
    )
    expect(ids).toEqual(['gw:report:claim:7', 'gw:report:resolve:7'])
  })

  test('resolved reports keep no claim button', () => {
    const ids = reportButtons({ ...report, status: 'resolved' }).flatMap((row) =>
      row.components.map((button) => (button.data as { custom_id?: string }).custom_id),
    )
    expect(ids).toEqual([])
  })

  test('appeal embed and reviewed button', () => {
    expect(appealEmbed(appeal).toJSON().title).toBe('Appeal #3')
    expect((appealButtons(appeal)[0]?.components[0]?.data as { custom_id?: string }).custom_id).toBe(
      'gw:appeal:resolve:3',
    )
    expect(appealButtons({ ...appeal, status: 'resolved' })).toEqual([])
  })
})
