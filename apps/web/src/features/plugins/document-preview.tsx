import {
  MarkdownFileProvider,
  MarkdownView,
  ProjectDocumentEmbed,
} from "@work-system/markdown";
import { createRoot } from "react-dom/client";
import type { ProjectDocumentStart } from "./embed-presentation";
import "./document-preview.css";

/**
 * The host's preview of an embedded .canvas or .base file (P-315). It loads
 * into the embed frame only for those files and draws the same preview as a
 * thread body, reading documents through the frame's host.
 */
export function render(
  container: HTMLElement,
  start: ProjectDocumentStart,
  read: (path: string, signal: AbortSignal) => Promise<string>,
) {
  createRoot(container).render(
    <MarkdownFileProvider value={{ files: start.files, readProjectText: read }}>
      <div className="work-markdown-body">
        <ProjectDocumentEmbed
          file={{ path: start.path }}
          view={start.view}
          renderText={(text) => (
            <MarkdownView source={text} taskCheckboxesDisabled />
          )}
        />
      </div>
    </MarkdownFileProvider>,
  );
}
