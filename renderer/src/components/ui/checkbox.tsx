import * as React from "react"
import { CheckIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * Facet's Checkbox (`checked` / `onCheckedChange`) as a native button with
 * role="checkbox", so no Radix checkbox package is needed. Space and Enter
 * toggle it (button semantics); a wrapping <label> toggles it on click.
 */
function Checkbox({
  className,
  checked = false,
  onCheckedChange,
  onClick,
  ...props
}: Omit<React.ComponentProps<"button">, "type" | "role" | "aria-checked"> & {
  checked?: boolean
  onCheckedChange?: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      data-slot="checkbox"
      data-state={checked ? "checked" : "unchecked"}
      className={cn(
        "peer border-input dark:bg-input/30 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground dark:data-[state=checked]:bg-primary data-[state=checked]:border-primary focus-visible:border-ring focus-visible:ring-ring/50 inline-grid size-4 shrink-0 place-content-center rounded-[3px] border shadow-xs transition-shadow outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      onClick={event => {
        onClick?.(event)
        if (!event.defaultPrevented) onCheckedChange?.(!checked)
      }}
      {...props}
    >
      {checked && <CheckIcon data-slot="checkbox-indicator" className="size-3.5" strokeWidth={2.5} />}
    </button>
  )
}

export { Checkbox }
