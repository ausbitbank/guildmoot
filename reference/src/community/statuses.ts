export const SUGGESTION_STATUSES = new Set<string>(['idea', 'planned', 'shipped', 'declined'])
export type SuggestionStatus = 'idea' | 'planned' | 'shipped' | 'declined'

export function asSuggestionStatus(value: string): SuggestionStatus {
  return value === 'planned' || value === 'shipped' || value === 'declined' ? value : 'idea'
}
