import * as React from "react"

import { cn } from "@/lib/utils"

/* Facet `textarea`, adapted for Vigil: same surface, border and size as `input`. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "border-input placeholder:text-muted-foreground aria-invalid:border-destructive bg-secondary flex min-h-16 w-full rounded-md border px-3 py-2 text-sm transition-colors hover:border-[var(--v-border-strong)] disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
