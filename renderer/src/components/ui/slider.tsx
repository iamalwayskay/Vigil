import * as React from "react"

import { cn } from "@/lib/utils"
import "./slider.css"

/**
 * Facet's Slider API (`value` / `onValueChange` with one-item arrays) on a native
 * range input: keyboard, pointer and screen-reader behaviour come from the browser,
 * so no Radix slider package is needed. Single thumb only.
 */
function Slider({
  className,
  value,
  defaultValue,
  min = 0,
  max = 100,
  step = 1,
  onValueChange,
  style,
  ...props
}: Omit<React.ComponentProps<"input">, "value" | "defaultValue" | "type" | "min" | "max" | "step"> & {
  value?: number[]
  defaultValue?: number[]
  min?: number
  max?: number
  step?: number
  onValueChange?: (value: number[]) => void
}) {
  const [inner, setInner] = React.useState(defaultValue?.[0] ?? min)
  const current = value?.[0] ?? inner
  const fill = max > min ? ((Math.min(max, Math.max(min, current)) - min) / (max - min)) * 100 : 0
  return (
    <input
      type="range"
      data-slot="slider"
      min={min}
      max={max}
      step={step}
      value={current}
      className={cn("facet-slider", className)}
      style={{ ...style, "--slider-fill": `${fill}%` } as React.CSSProperties}
      onChange={event => {
        const next = Number(event.target.value)
        if (value === undefined) setInner(next)
        onValueChange?.([next])
      }}
      {...props}
    />
  )
}

export { Slider }
