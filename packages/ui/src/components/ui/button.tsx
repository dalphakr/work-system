import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cn } from "@work-system/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

// Sizes, padding, and the hover and expanded states of default, outline, secondary, and ghost follow
// shadcn base-nova. The Figma-only color variants (destructive, success, ghost-destructive,
// ghost-success) use the surface tokens and an opacity hover, as the Figma "Button - Nova" draws them.
// The dark outline stays transparent because the Figma outline fill (alpha/white/outline-bg) is 0% in dark mode.
// --group-separator is the line a ButtonGroup draws before every button after the first.
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-ring-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground [--group-separator:color-mix(in_srgb,var(--primary-foreground)_20%,var(--primary))] hover:bg-primary/80",
        outline:
          "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:bg-transparent dark:hover:bg-foreground/5",
        secondary:
          "bg-secondary text-secondary-foreground [--group-separator:var(--border)] hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          "bg-destructive-surface text-destructive [--group-separator:color-mix(in_srgb,var(--destructive)_25%,var(--color-destructive-surface))] hover:opacity-90 focus-visible:border-destructive/40 focus-visible:ring-ring-destructive",
        success:
          "bg-success-surface text-success-foreground [--group-separator:color-mix(in_srgb,var(--success)_25%,var(--color-success-surface))] hover:opacity-90 focus-visible:border-success focus-visible:ring-ring-success",
        "ghost-destructive":
          "text-destructive hover:bg-destructive-surface focus-visible:border-destructive/40 focus-visible:ring-ring-destructive",
        "ghost-success":
          "text-success-foreground hover:bg-success-surface focus-visible:border-success focus-visible:ring-ring-success",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-md px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-md px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-md in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 rounded-md in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonProps = ButtonPrimitive.Props & VariantProps<typeof buttonVariants>;

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      data-slot="button"
      data-variant={variant}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, type ButtonProps, buttonVariants };
