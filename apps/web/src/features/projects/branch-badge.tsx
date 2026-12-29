import { useQuery } from "@tanstack/react-query";
import { Badge } from "@work-system/ui/components/ui/badge";
import { GitBranch } from "lucide-react";
import { z } from "zod";
import type { Session } from "../../feature";
import { hasProjectRuntime, localCommand } from "../local/client";
export function useProjectBranch(session: Session, projectId?: string) {
  const query = useQuery({
    queryKey: [
      "project-checkout",
      session.workspace.id,
      session.member.id,
      projectId,
    ],
    queryFn: async () =>
      z
        .object({ branch: z.string() })
        .parse(await localCommand("local.getStatus", { projectId })),
    enabled: !!projectId && hasProjectRuntime(),
    refetchInterval: 5000,
    retry: false,
  });
  return query.error ? undefined : query.data?.branch;
}

export function BranchBadge({
  projectId,
  session,
}: {
  projectId: string;
  session: Session;
}) {
  const branch = useProjectBranch(session, projectId);
  return branch ? (
    <Badge variant="secondary" title={branch}>
      <GitBranch />
      {branch}
    </Badge>
  ) : null;
}
