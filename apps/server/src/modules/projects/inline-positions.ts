import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { CommandError } from "../../registry.ts";
import { githubApp, installationToken, request } from "./github.ts";

const node = z.object({
  id: z.string(),
  outdated: z.boolean(),
  path: z.string(),
  line: z.number().int().positive().nullable(),
  pullRequest: z.object({ id: z.string(), headRefOid: z.string() }),
});
const query = `query InlineReviewPositions($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequestReviewComment { id outdated path line pullRequest { id headRefOid } }
  }
}`;
export async function inlinePositions(
  ctx: CommandContext,
  repository: string,
  pullNodeId: string,
  ids: string[],
) {
  const positions = new Map<string, z.infer<typeof node>>();
  if (!ids.length) return positions;
  try {
    const token = await installationToken(await githubApp(ctx, repository));
    for (let offset = 0; offset < ids.length; offset += 100) {
      const result = z
        .object({
          data: z.object({ nodes: z.array(node.nullable()) }).nullish(),
        })
        .safeParse(
          await request("/graphql", token, "POST", {
            query,
            variables: { ids: ids.slice(offset, offset + 100) },
          }),
        );
      if (result.success)
        for (const row of result.data.data?.nodes ?? [])
          if (row?.pullRequest.id === pullNodeId) positions.set(row.id, row);
    }
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    // Keep local threads readable while the installation cannot resolve positions.
  }
  return positions;
}
