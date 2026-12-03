/**
 * Summary-only PNG composition for the right panel.
 *
 * Adapted from Vigil's accepted dashboard export (`ui/components/summary-export.js`)
 * and drawn with Plinth's paper/ink/coral palette. There is deliberately no
 * Markdown or other export path in this renderer slice.
 */
import type { DaySummary } from './board/day/types.ts'
import { colorOf, fmtLong, fmtShort } from './board/day/format.ts'

export const PNG_WIDTH = 1200
export const PNG_HEIGHT = 2048

export interface SummaryPngModel {
  date: string
  active: string
  focused: string
  switches: number
  coverage: string
  targets: { label: string; text: string }[]
  categories: { label: string; color: string; minutes: number }[]
  review: { label: string; minutes: number; detail: string }[]
}

export function summaryPngModel(day: DaySummary): SummaryPngModel {
  return {
    date: new Date(day.fromMs).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    }),
    active: fmtLong(day.totals.activeMinutes),
    focused: fmtLong(day.totals.focusMinutes),
    switches: day.totals.contextSwitches,
    coverage: `${Math.floor(day.coverage.basisPoints / 100)}% of the full day has window history`,
    targets: [
      {
        label: 'Focus',
        text: day.targets.focusHours > 0
          ? `${fmtShort(day.totals.focusMinutes)} / ${fmtShort(day.targets.focusHours * 60)}`
          : 'No target set',
      },
      {
        label: 'Distraction budget',
        text: `${fmtShort(day.totals.distractionMinutes)} / ${fmtShort(day.targets.distractionBudgetMinutes)}`,
      },
    ],
    categories: day.categories.filter(row => row.minutes > 0).map(row => ({
      label: row.name,
      color: colorOf(row.color),
      minutes: row.minutes,
    })),
    review: day.review.cards.map(card => ({
      label: card.label,
      minutes: card.minutes,
      detail: card.detail,
    })),
  }
}

/** Draw the 1200×2048 summary PNG. The native dialog owns the destination. */
export async function summaryPng(day: DaySummary): Promise<string> {
  await document.fonts.ready
  const model = summaryPngModel(day)
  const canvas = document.createElement('canvas')
  canvas.width = PNG_WIDTH
  canvas.height = PNG_HEIGHT
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  const text = (value: string, x: number, y: number, size = 28, color = '#111111', face = '"JetBrains Sans", sans-serif') => {
    context.font = `${size}px ${face}`
    context.fillStyle = color
    context.fillText(value, x, y, PNG_WIDTH - x - 88)
  }
  const rule = (y: number) => {
    context.fillStyle = '#ebe6dd'
    context.fillRect(88, y, 1024, 2)
  }
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, PNG_WIDTH, PNG_HEIGHT)
  text('Vigil', 88, 108, 44, '#111111')
  text(model.date, 88, 164, 28, '#5a5a5a')
  rule(205)
  text('Your day', 88, 279, 54, '#111111')
  const total = model.categories.reduce((sum, row) => sum + row.minutes, 0)
  let start = -Math.PI / 2
  context.strokeStyle = '#f3efe8'
  context.lineWidth = 64
  context.beginPath()
  context.arc(600, 535, 165, 0, Math.PI * 2)
  context.stroke()
  for (const row of model.categories) {
    const end = start + Math.PI * 2 * row.minutes / Math.max(1, total)
    context.strokeStyle = row.color
    context.beginPath()
    context.arc(600, 535, 165, start + 0.012, Math.max(start + 0.012, end - 0.012))
    context.stroke()
    start = end
  }
  context.textAlign = 'center'
  text(model.active, 600, 540, 50)
  text('Observed active time', 600, 581, 22, '#5a5a5a')
  context.textAlign = 'left'
  model.categories.forEach((row, index) => {
    const y = 800 + index * 45
    context.fillStyle = row.color
    context.fillRect(170, y - 19, 15, 15)
    text(row.label, 207, y, 25)
    text(fmtShort(row.minutes), 880, y, 25)
  })
  rule(1145)
  text('Your targets', 88, 1220, 48, '#111111')
  model.targets.forEach((target, index) => {
    text(target.label, 88, 1280 + index * 45, 24)
    text(target.text, 640, 1280 + index * 45, 23, '#5a5a5a')
  })
  rule(1400)
  text('Your review', 88, 1480, 48, '#111111')
  model.review.forEach((card, index) => {
    const y = 1540 + index * 58
    text(card.label, 88, y, 26)
    text(fmtShort(card.minutes), 640, y, 25, '#5a5a5a')
    text(card.detail, 820, y, 23, '#5a5a5a')
  })
  text(`${model.focused} focused work · ${model.switches} context switches`, 88, 1840, 27)
  text(model.coverage, 88, 1890, 25, '#5a5a5a')
  text('Local activity journal', 88, 1980, 23, '#5a5a5a')
  return canvas.toDataURL('image/png')
}
