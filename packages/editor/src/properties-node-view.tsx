import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { Properties } from "@work-system/markdown/properties";

export function PropertiesNodeView({
  node,
  editor,
  updateAttributes,
}: NodeViewProps) {
  return (
    <NodeViewWrapper contentEditable={false}>
      <Properties
        raw={node.attrs.raw}
        onChange={
          editor.isEditable ? (raw) => updateAttributes({ raw }) : undefined
        }
      />
    </NodeViewWrapper>
  );
}
