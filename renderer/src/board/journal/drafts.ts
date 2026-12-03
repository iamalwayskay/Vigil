import type { JournalEntryWrite } from '../../bridge'

// Unsaved text survives in-app navigation without writing private reflections to
// browser storage. The bounded map is cleared per entry on save and disappears
// when this tab closes. Shared by the Journal and the Overview check-in widget.
const drafts = new Map<string, JournalEntryWrite>()
export const draftKey = (day: string, template: string) => `${day}|${template}`
export const readDraft = (key: string) => drafts.get(key)
export function writeDraft(key: string, entry: JournalEntryWrite) {
  drafts.delete(key); drafts.set(key, entry)
  if (drafts.size > 32) drafts.delete(drafts.keys().next().value!)
}
export const clearDraft = (key: string) => { drafts.delete(key) }
