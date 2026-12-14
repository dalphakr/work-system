import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export type PRSectionMessageProps = {
  icon: LucideIcon;
  title?: string;
  description?: string;
  action?: ReactNode;
};

/**
 * Empty, error, and waiting messages of the Summary and Diff sections. Spacing and
 * type follow the Empty of My issues (Figma Empty - Nova).
 */
export function PRSectionMessage({
  icon: Icon,
  title,
  description,
  action,
}: PRSectionMessageProps) {
  return (
    <Empty data-slot="section-message" className="max-w-310.5 p-8">
      <EmptyHeader className="max-w-none gap-1">
        <EmptyMedia variant="icon" className="mb-3">
          <Icon />
        </EmptyMedia>
        {title !== undefined && <EmptyTitle>{title}</EmptyTitle>}
        {description !== undefined && (
          <EmptyDescription className="leading-5">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {action !== undefined && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
