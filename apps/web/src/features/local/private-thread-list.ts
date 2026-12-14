import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import type { Session } from "../../feature";
import { hasLocalRuntime, localCommand } from "./client";

const summaries = z.array(
  z.object({
    id: z.string(),
    body: z.string(),
    channelId: z.string(),
    remote: z.boolean().default(false),
  }),
);

export function privateThreadList(session: Session) {
  return queryOptions({
    queryKey: ["private-threads", session.workspace.id, session.member.id],
    queryFn: async () =>
      summaries.parse(await localCommand("local.agent.list")),
    enabled: hasLocalRuntime(),
  });
}
