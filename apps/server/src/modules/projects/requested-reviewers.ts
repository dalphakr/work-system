import type { RequestedReviewer } from "@work-system/protocol/projects";
import { z } from "zod";
import { type GitHubCredential, request } from "./github.ts";

export const requestedUser = z.object({
  login: z.string(),
  id: z.number().int().optional(),
  avatar_url: z.string().nullish(),
});
export const requestedTeam = z.object({
  slug: z.string(),
  name: z.string(),
  id: z.number().int(),
  node_id: z.string().optional(),
  avatar_url: z.string().nullish(),
});
type Team = z.infer<typeof requestedTeam>;

export async function resolveTeamAvatars(
  teams: Team[],
  token: GitHubCredential,
) {
  const ids = teams.flatMap((team) =>
    !team.avatar_url && team.node_id ? [team.node_id] : [],
  );
  if (!ids.length) return teams;
  try {
    const result = z
      .object({
        data: z.object({
          nodes: z.array(
            z
              .object({ id: z.string(), avatarUrl: z.string().nullable() })
              .nullable(),
          ),
        }),
      })
      .parse(
        await request("/graphql", token, "POST", {
          query:
            "query RequestedTeamAvatars($ids: [ID!]!) { nodes(ids: $ids) { ... on Team { id avatarUrl } } }",
          variables: { ids },
        }),
      );
    const avatars = new Map(
      result.data.nodes.flatMap((node) =>
        node ? [[node.id, node.avatarUrl] as const] : [],
      ),
    );
    return teams.map((team) => ({
      ...team,
      avatar_url:
        team.avatar_url ?? (team.node_id && avatars.get(team.node_id)),
    }));
  } catch {
    // The REST request is authoritative even when optional avatar metadata is unavailable.
    return teams;
  }
}

export function requestedProfiles(
  users: z.infer<typeof requestedUser>[],
  teams: Team[],
): RequestedReviewer[] {
  return [
    ...users.map((user) => ({
      kind: "user" as const,
      id: user.id == null ? null : String(user.id),
      login: user.login,
      name: user.login,
      avatarUrl: user.avatar_url ?? null,
    })),
    ...teams.map((team) => ({
      kind: "team" as const,
      id: String(team.id),
      login: team.slug,
      name: team.name,
      avatarUrl: team.avatar_url ?? null,
    })),
  ];
}

export function sameReviewer(a: RequestedReviewer, b: RequestedReviewer) {
  return (
    a.kind === b.kind &&
    (a.id && b.id
      ? a.id === b.id
      : a.login.toLowerCase() === b.login.toLowerCase())
  );
}
