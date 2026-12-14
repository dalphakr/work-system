import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@work-system/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

// Padding and the hover of default, secondary, outline, and ghost follow shadcn base-nova.
// The Figma "Badge" color variants and destructive lay an 85% white (dark: black) layer over the
// badge color, and the padding does not shrink next to an icon.
const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive aria-invalid:ring-ring-destructive [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "bg-destructive-surface text-destructive focus-visible:ring-ring-destructive [a]:hover:opacity-90",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "text-foreground hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        orange: "bg-badge-orange text-badge-orange-foreground",
        amber: "bg-badge-amber text-badge-amber-foreground",
        green: "bg-badge-green text-badge-green-foreground",
        teal: "bg-badge-teal text-badge-teal-foreground",
        blue: "bg-badge-blue text-badge-blue-foreground",
        indigo: "bg-badge-indigo text-badge-indigo-foreground",
        purple: "bg-badge-purple text-badge-purple-foreground",
        pink: "bg-badge-pink text-badge-pink-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type BadgeProps = useRender.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants>;

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: BadgeProps) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, type BadgeProps, badgeVariants };
