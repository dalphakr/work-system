import { useQuery } from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import { FileText } from "lucide-react";
import { z } from "zod";
import { requestCommandOutput } from "../../api";
import type { Navigate, Session } from "../../feature";
import { msg } from "./client";

export function RelatedFiles({
  threadId,
  session,
  navigate,
}: {
  threadId: string;
  session: Session;
  navigate: Navigate;
}) {
  const q = useQuery({
    queryKey: [
      "thread-related-files",
      session.workspace.id,
      session.member.id,
      threadId,
    ],
    queryFn: () =>
      requestCommandOutput(
        z.object({
          files: z.array(z.object({ projectId: z.string(), path: z.string() })),
        }),
        "thread.listFiles",
        { threadId },
      ),
    refetchInterval: 5000,
  });
  if (q.error) return <p role="alert">{msg(q.error)}</p>;
  if (!q.data?.files.length)
    return (
      <p className="text-sm text-muted-foreground">
        {q.isPending ? "Loading files…" : "No related files."}
      </p>
    );
  return (
    <ul>
      {q.data.files.map((f) => (
        <li key={JSON.stringify([f.projectId, f.path])}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              navigate(
                {
                  kind: "file",
                  id: JSON.stringify(f),
                  title: f.path.split("/").at(-1),
                },
                { element: "file" },
              )
            }
          >
            <FileText />
            {f.path}
          </Button>
        </li>
      ))}
    </ul>
  );
}
