import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
} from "@tiptap/react";
import { isCustomTaskStatus } from "@work-system/markdown/task-checkbox";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";

export function TaskItemView({
  editor,
  node,
  updateAttributes,
}: NodeViewProps) {
  const checked = node.attrs.checked === true;
  const marker: unknown = node.attrs.taskMarker;
  const status = isCustomTaskStatus(marker) ? marker : undefined;
  return (
    <NodeViewWrapper
      as="li"
      data-type="taskItem"
      data-checked={checked}
      data-task-status={status}
    >
      <span contentEditable={false}>
        {status ? (
          <span
            className="work-task-status"
            role="img"
            aria-label={`Task status: ${status}`}
          >
            {status}
          </span>
        ) : (
          <Checkbox
            checked={checked}
            disabled={!editor.isEditable}
            aria-label="Task complete"
            onCheckedChange={(value) =>
              updateAttributes({ checked: value, taskMarker: null })
            }
          />
        )}
      </span>
      <NodeViewContent as="div" />
    </NodeViewWrapper>
  );
}
