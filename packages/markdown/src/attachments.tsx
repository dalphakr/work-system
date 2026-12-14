import { createContext, type ReactNode, useContext } from "react";

export type MarkdownAttachmentReference = {
  id: string;
  page?: number;
  kind: "link" | "image";
  label: string;
  editing: boolean;
};

type RenderAttachment = (reference: MarkdownAttachmentReference) => ReactNode;
const Renderer = createContext<RenderAttachment | undefined>(undefined);

export function MarkdownAttachmentsProvider({
  render,
  children,
}: {
  render: RenderAttachment;
  children: ReactNode;
}) {
  return <Renderer value={render}>{children}</Renderer>;
}

export function MarkdownAttachment(reference: MarkdownAttachmentReference) {
  const render = useContext(Renderer);
  return render ? render(reference) : reference.label;
}
