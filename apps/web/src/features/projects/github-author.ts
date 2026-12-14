import { cloudAgentServiceNames } from "@work-system/protocol/cloud-agent-author";
import type { PullRequest } from "@work-system/protocol/projects";

export function projectAuthor(
  post: Pick<PullRequest, "authorId" | "githubAuthor"> &
    Partial<Pick<PullRequest, "authorCloudAgent" | "authorAgent">>,
  person: (id: string) => { name: string; avatarSrc?: string },
) {
  // A cloud Agent's post keeps its alias and who connected it, apart from the
  // member whose ID it carries (P-249, 04 9-17).
  if (post.authorCloudAgent)
    return {
      name: post.authorAgent ?? "Agent",
      cloudAgent: {
        service: cloudAgentServiceNames[post.authorCloudAgent.service],
        connectedBy: post.authorId ? person(post.authorId).name : "Member",
        disconnected: post.authorCloudAgent.disconnected,
      },
    };
  if (post.authorId) return person(post.authorId);
  return {
    name: post.githubAuthor?.login ?? "GitHub",
    avatarSrc: post.githubAuthor?.avatarUrl ?? undefined,
    isGitHub: true,
  };
}
