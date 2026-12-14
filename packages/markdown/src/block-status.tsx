import { Spinner } from "@work-system/ui/components/ui/spinner";
import type { ReactNode } from "react";
import type { ProjectDocuments } from "./project-documents";

/** The error of one block (06 FM-03): its message, then the language and source. */
export function BlockError({
  message,
  fallback,
}: {
  message: string;
  fallback: ReactNode;
}) {
  return (
    <div className="work-markdown-block-error">
      <p role="alert">{message}</p>
      {fallback}
    </div>
  );
}

/** What a query or base block shows until the project's documents are read. */
export function DocumentsStatus({
  documents,
  fallback,
}: {
  documents: Exclude<ProjectDocuments, { state: "ready" }>;
  fallback: ReactNode;
}) {
  if (documents.state === "loading")
    return (
      <p className="work-markdown-block-status">
        <Spinner />
        Reading documents…
      </p>
    );
  return (
    <BlockError
      message={
        documents.state === "unavailable"
          ? "Results show when this is in a project."
          : "Couldn't read the project's documents."
      }
      fallback={fallback}
    />
  );
}
