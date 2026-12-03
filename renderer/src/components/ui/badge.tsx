import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/*
  Facet `badge`, adapted for Vigil: 5 px radius (Fibonacci scale) instead of a pill and three
  status variants (success, info, warning) that use the readable `--v-*-text`
  tokens. Status text always carries a word, never colour alone.
*/
const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-sm border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none transition-colors overflow-hidden",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground [a&]:hover:bg-[var(--v-accent-hover)]",
        secondary:
          "border-border bg-secondary text-secondary-foreground [a&]:hover:bg-accent",
        destructive:
          "border-destructive/40 bg-destructive/10 text-[var(--v-danger-text)] [a&]:hover:bg-destructive/20",
        success:
          "border-success/40 bg-success/10 text-[var(--v-success-text)]",
        info:
          "border-primary/40 bg-primary/10 text-[var(--v-accent-text)]",
        warning:
          "border-warning/40 bg-warning/10 text-[var(--v-warning-text)]",
        outline:
          "text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  }
)

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "span"

  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
