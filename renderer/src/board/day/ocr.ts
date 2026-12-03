export interface OcrDisplaySection {
  label: string
  text: string
}

export interface FormattedOcrText {
  raw: string
  sections: OcrDisplaySection[]
}

const displayMarker = /^\s*\[Display\s+([^\]]+)\]\s*$/i

function presentationText(lines: string[]): string {
  const normalized = lines.map((line) => line.replace(/[ \t]+$/u, ''))
  while (normalized[0] === '') normalized.shift()
  while (normalized.at(-1) === '') normalized.pop()
  return normalized.join('\n').replace(/\n{3,}/gu, '\n\n')
}

export function formatOcrText(raw: string): FormattedOcrText {
  const lines = raw.replace(/\r\n?/gu, '\n').split('\n')
  const sections: OcrDisplaySection[] = []
  let label = 'Captured text'
  let content: string[] = []
  let started = false

  const push = () => {
    if (started || content.some((line) => line.trim() !== '')) {
      sections.push({ label, text: presentationText(content) })
    }
  }

  for (const line of lines) {
    const marker = line.match(displayMarker)
    if (!marker) {
      content.push(line)
      continue
    }
    push()
    label = `Display ${marker[1].trim()}`
    content = []
    started = true
  }
  push()

  if (sections.length === 0 && raw.length > 0) {
    sections.push({ label: 'Captured text', text: presentationText(lines) })
  }

  return { raw, sections }
}
