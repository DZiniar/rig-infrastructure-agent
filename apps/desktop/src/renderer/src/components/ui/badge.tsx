import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-border/80 bg-secondary/70 text-secondary-foreground',
        outline: 'border-border/70 text-muted-foreground',
        success: 'border-ring/25 bg-ring/10 text-ring',
        warning: 'border-warn/25 bg-warn/10 text-warn',
        danger: 'border-destructive/25 bg-destructive/10 text-destructive',
        accent: 'border-ring/25 bg-ring/10 text-ring',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

export type BadgeProps = React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants>

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
