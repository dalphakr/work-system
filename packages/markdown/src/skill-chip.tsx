import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { XIcon } from "lucide-react";

export function MarkdownSkillChip({
  name,
  onRemove,
}: {
  name: string;
  onRemove?: () => void;
}) {
  return (
    <Badge
      variant="secondary"
      data-slot="composer-skill-chip"
      contentEditable={false}
      className="max-w-full align-baseline"
    >
      <span className="min-w-0 truncate">{name}</span>
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${name}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRemove}
        >
          <XIcon aria-hidden />
        </Button>
      )}
    </Badge>
  );
}
