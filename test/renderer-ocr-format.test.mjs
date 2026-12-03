import assert from 'node:assert/strict'
import test from 'node:test'

import { formatOcrText } from '../renderer/src/board/day/ocr.ts'

test('combined OCR is split into readable display sections without changing text content', () => {
  const raw = '[Display 1]\r\n  Editor title  \r\n\r\n\r\nLine two\r\n[Display 2]\r\nBrowser tab\r\n'
  const result = formatOcrText(raw)
  assert.equal(result.raw, raw)
  assert.deepEqual(result.sections, [
    { label: 'Display 1', text: '  Editor title\n\nLine two' },
    { label: 'Display 2', text: 'Browser tab' },
  ])
})

test('OCR without display markers stays complete in one captured-text section', () => {
  const raw = 'First line\nSecond line'
  assert.deepEqual(formatOcrText(raw), {
    raw,
    sections: [{ label: 'Captured text', text: raw }],
  })
})

test('empty display sections are retained instead of assigned invented content', () => {
  const raw = '[Display 1]\n\n[Display 2]\nVisible'
  assert.deepEqual(formatOcrText(raw).sections, [
    { label: 'Display 1', text: '' },
    { label: 'Display 2', text: 'Visible' },
  ])
})
