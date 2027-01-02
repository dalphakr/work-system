import { z } from "zod";
import {
  cloudAgentAuthor,
  cloudAgentServiceNames,
} from "./cloud-agent-author.ts";
import { gitCommitSha, gitRefOrigin } from "./git-ref.ts";
import { githubAuthor } from "./github-author.ts";
import {
  descriptionDataSelections,
  privateDescriptionCounts,
} from "./pull-description-data.ts";
import {
  reviewDataComments,
  reviewedChange,
  savedDataComment,
} from "./review-data-comments.ts";

const id = z.string().min(1).max(160);
const title = z.string().trim().min(1).max(200);
export const projectIdentifier = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/);
const repoPart = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/);
export const repositoryName = z.string().refine((value) => {
  const [owner, name, extra] = value.split("/");
  return (
    extra === undefined &&
    repoPart.safeParse(owner).success &&
    repoPart.safeParse(name).success
  );
}, "Use an owner/repository name.");
export const projectRole = z.enum(["owner", "admin", "member"]);
export const projectVisibility = z.enum(["public", "private"]);
export const issueStatus = z.enum([
  "backlog",
  "todo",
  "in_progress",
  "need_review",
  "completed",
  "closed",
]);
export const issuePriority = z.enum(["none", "low", "medium", "high"]);
export const projectRef = z.object({ projectId: id });
export const issueRef = z.object({ threadId: id });
const issueLookup = z
  .object({
    excludePrivateThreads: z.boolean().optional(),
    threadId: id.optional(),
    identifier: id
      .optional()
      .describe("Displayed issue ID, for example PRA-003"),
  })
  .refine(({ threadId, identifier }) => !!threadId !== !!identifier, {
    error: "Provide either threadId or identifier.",
  });
export const repositoryAccess = z.enum([
  "pending",
  "granted",
  "failed",
  "revoke",
  "retained",
  "unlinked",
]);
export const project = z.object({
  access: repositoryAccess.optional(),
  invitationUrl: z.url().optional(),
  id,
  name: title,
  identifier: projectIdentifier,
  repository: repositoryName,
  archived: z.boolean(),
  defaultBranch: z.string(),
  visibility: projectVisibility,
  role: projectRole.nullable(),
});
export const issueFields = z.object({
  title,
  status: issueStatus,
  priority: issuePriority,
  dueDate: z.iso.date().nullable(),
  assigneeId: id.nullable(),
});
export const issue = issueFields.extend({
  endedAt: z.iso.datetime().nullable().optional(),
  hasStandaloneDataPull: z.boolean().optional(),
  reviewSummary: z.enum(["changes-requested", "ready-to-merge"]).optional(),
  pullRequest: z.enum(["draft", "open", "merged"]).optional(),
  titleSource: z.enum(["manual", "first_line", "generated"]).optional(),
  titlePending: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
  projectId: id,
  threadId: id,
  identifier: z.string(),
  branch: z.string().nullable(),
});
export const createProject = z.object({
  repository: repositoryName,
  createRepository: z.boolean().default(false),
  name: title.max(50).optional(),
  identifier: projectIdentifier,
  visibility: projectVisibility.optional(),
  memberIds: z.array(id).max(200).default([]),
});
export const editProject = projectRef.extend({
  name: title.max(50).optional(),
  visibility: projectVisibility.optional(),
});
export const changeMember = projectRef.extend({
  userId: id,
  role: z.enum(["admin", "member"]).nullable(),
});
export const attachIssue = issueRef.merge(issueFields.partial());
const expectedDataVersion = z.number().int().positive().optional();
export const mergeMethod = z.enum(["squash", "merge", "rebase"]);
export type MergeMethod = z.infer<typeof mergeMethod>;
export const mergeConfirmation = z.object({
  pullId: id,
  headSha: id.optional(),
  expectedDataVersion,
  method: mergeMethod.optional(),
});
export const updateIssue = issueRef.merge(issueFields.partial()).extend({
  // Refuse a transition that also changes a linked pull request. Strict
  // parsing makes older servers reject this intent rather than ignore it.
  issueOnly: z.literal(true).optional(),
  requestId: z.uuid().optional(),
  confirmMerges: z.array(mergeConfirmation).max(100).optional(),
});

export type Project = z.infer<typeof project>;
export type Issue = z.infer<typeof issue>;
export type ProjectRole = z.infer<typeof projectRole>;
export type IssueStatus = z.infer<typeof issueStatus>;

export function issueIdentifier(prefix: string, number: number) {
  return `${prefix}-${String(number).padStart(3, "0")}`;
}

export function issueBranch(identifier: string, title: string) {
  const key = identifier.toLowerCase();
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug ? `${key}-${slug}` : key;
}

export function suggestProjectIdentifier(
  name: string,
  repository: string,
  taken: readonly string[] = [],
) {
  const words = name.match(/[A-Za-z]+/g) ??
    repository
      .split("/")
      .at(-1)
      ?.match(/[A-Za-z]+/g) ?? ["Project"];
  const first = words[0] ?? "Project";
  const last = words.at(-1) ?? first;
  const stem = (
    words.length === 1 ? first.slice(0, 3) : first.slice(0, 2) + last.charAt(0)
  )
    .toUpperCase()
    .padEnd(2, "X");
  const reserved = new Set(taken);
  let candidate = stem;
  for (let suffix = 2; reserved.has(candidate); suffix++) {
    const digits = String(suffix);
    if (digits.length > 9) throw new Error("Choose a project identifier.");
    candidate = stem.slice(0, 10 - digits.length) + digits;
  }
  return candidate;
}

export const projectCommands = {
  list: {
    name: "projects.list",
    description: "List the active projects you joined",
    agentReadable: true,
    input: z.object({}),
    output: z.object({ projects: z.array(project) }),
  },
  directory: {
    name: "projects.directory",
    description: "List projects for the workspace’s Browse projects dialog",
    input: z.object({ archived: z.boolean().default(false) }),
    output: z.object({
      projects: z.array(
        project
          .pick({
            id: true,
            name: true,
            identifier: true,
            repository: true,
            archived: true,
            visibility: true,
            role: true,
          })
          .extend({
            memberCount: z.number().int().nonnegative(),
            defaultChannelId: id.nullable(),
          }),
      ),
    }),
  },
  browse: {
    name: "projects.browse",
    description: "Browse visible projects in the workspace",
    agentReadable: true,
    input: z.object({ archived: z.boolean().default(false) }),
    output: z.object({
      projects: z.array(
        project.extend({
          memberCount: z.number().int().nonnegative(),
          defaultChannelId: id.nullable(),
        }),
      ),
    }),
  },
  get: {
    name: "projects.get",
    description: "Read a project and its membership",
    agentReadable: true,
    input: projectRef,
    output: project.extend({
      members: z.array(
        z.object({
          userId: id,
          role: projectRole,
          access: repositoryAccess,
          githubLogin: id.nullable().optional(),
        }),
      ),
    }),
  },
};

const ok = z.object({ ok: z.literal(true) });
const organization = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
const numericId = z.string().regex(/^[1-9][0-9]*$/);
const callback = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.search && !url.hash && !url.username && !url.password;
}, "Use the Work System callback URL without query parameters.");
const githubPerson = z.object({ login: id, avatarSrc: z.url().optional() });
const addressVerification = z.object({
  url: z.url().nullable(),
  verified: z.boolean(),
});
export const githubStatus = z.object({
  addressStatus: z
    .object({ callback: addressVerification, webhook: addressVerification })
    .optional(),
  configured: z.boolean(),
  organization: z.string().nullable(),
  login: id.nullable(),
  account: githubPerson.nullable(),
  needsReconnect: z.boolean(),
  management: z
    .object({
      // Links that manage the App and its installations are for Owner and Admin.
      app: z.object({ name: id, editUrl: z.url().optional() }).nullable(),
      // Requests are informational. They never identify an active installation.
      installationRequests: z.array(z.object({ login: id })).optional(),
      installations: z.array(
        z.object({
          id: numericId,
          account: githubPerson,
          repositories: z.union([
            z.literal("all"),
            z.number().int().nonnegative(),
          ]),
          configureUrl: z.url().optional(),
        }),
      ),
      delivery: z.enum(["polling", "webhooks"]),
      webhook: z
        .object({
          url: z.url().nullable(),
          secretConfigured: z.boolean(),
          verified: z.boolean(),
        })
        .optional(),
      members: z.object({
        connected: z.number(),
        total: z.number(),
        notConnected: z.array(
          z.object({ id, name: id, avatarSrc: z.string().optional() }),
        ),
      }),
      error: z.string().nullable(),
    })
    .nullable(),
});
export const githubCommands = {
  callback: {
    name: "projects.github.callbackResult",
    description: "Check the GitHub return for your active authorization",
    input: z.object({ state: id }),
    output: z.object({
      ready: z.boolean(),
      code: id.nullable(),
      installationId: numericId.nullable(),
      installationRequested: z.literal(true).optional(),
      error: z.string().nullable(),
    }),
  },
  owner: {
    name: "projects.github.repositoryOwner",
    description:
      "Read the GitHub accounts with the App where you can create a repository",
    input: z.object({}),
    output: z.object({
      /** The first of owners, kept for older clients. */
      owner: id,
      owners: z.array(githubPerson),
    }),
  },
  disconnect: {
    name: "projects.github.disconnect",
    description:
      "Disconnect your GitHub account and release managed repository grants",
    input: z.object({}),
    output: ok,
  },
  setup: {
    name: "projects.github.configure",
    description: "Connect the workspace account’s installed GitHub App",
    input: z.object({
      organization,
      appId: numericId,
      installationId: numericId,
      clientId: id,
      clientSecret: id,
      privateKey: z.string().min(128).max(16384),
      callback,
    }),
    output: ok,
  },
  status: {
    name: "projects.github.status",
    description: "Read the GitHub connection status",
    input: z.object({ includeAddressStatus: z.boolean().optional() }),
    output: githubStatus,
  },
  authorize: {
    name: "projects.github.authorize",
    description: "Connect your GitHub account",
    input: z.object({}),
    output: z.object({ url: z.url() }),
  },
  connect: {
    name: "projects.github.connect",
    description: "Finish connecting your GitHub account",
    input: z.object({ state: id, code: id }),
    output: z.object({ login: id }),
  },
  repositories: {
    name: "projects.github.repositories",
    description:
      "List writable repositories installed for the connected account",
    input: z.object({ page: z.number().int().min(1).default(1) }),
    output: z.object({
      repositories: z.array(repositoryName),
      connections: z
        .array(
          z.object({
            repository: repositoryName,
            projectName: z.string().nullable(),
          }),
        )
        .default([]),
      hasMore: z.boolean(),
    }),
  },
  teams: {
    name: "projects.github.teams",
    description:
      "List teams of the GitHub organization where the workspace App is installed",
    input: z.object({ query: z.string().trim().max(100).default("") }),
    output: z.object({
      teams: z.array(
        z.object({ organization: id, slug: id, name: z.string() }),
      ),
      /** Organizations whose teams can't be read without Members (read). */
      unavailable: z.array(id),
    }),
  },
};
export const relativeFilePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !path.includes("\\") &&
      Array.from(path).every((character) => character.charCodeAt(0) >= 32) &&
      path
        .split("/")
        .every(
          (part) =>
            part &&
            part !== "." &&
            part !== ".." &&
            part.toLowerCase() !== ".git",
        ),
    "Use a project-relative file path.",
  );
export const selectedFileMention = z.strictObject({
  ordinal: z.int().nonnegative(),
  projectId: z.string().min(1).max(200),
  path: relativeFilePath,
  line: z.int().positive().optional(),
});
export type SelectedFileMention = z.infer<typeof selectedFileMention>;

const repositoryFile = z.object({
  path: relativeFilePath,
  content: z.string(),
  encoding: z.enum(["utf8", "base64"]),
  revision: z.string(),
});

export const fileCommands = {
  verifyAccess: {
    name: "projects.files.verifyAccess",
    description: "Verify the current account and project for a local file read",
    input: projectRef.strict(),
    output: z.object({
      workspaceId: id,
      memberId: id,
      id,
      repository: repositoryName,
    }),
  },
  listTree: {
    name: "projects.files.listTree",
    description: "List project files on the default branch",
    agentReadable: true,
    input: projectRef,
    output: z.object({ paths: z.array(z.string()), revision: z.string() }),
  },
  read: {
    name: "projects.files.read",
    description: "Read a file on the default branch",
    agentReadable: true,
    input: projectRef.extend({ path: relativeFilePath }),
    output: repositoryFile,
  },
  readAtRef: {
    name: "projects.files.readAtRef",
    description: "Read a project file at an authorized immutable commit",
    input: z.strictObject({
      projectId: id,
      path: relativeFilePath,
      ref: gitCommitSha,
      refOrigin: gitRefOrigin.optional(),
    }),
    output: repositoryFile,
  },
};

const issueListCursor = z.object({
  status: issueStatus,
  threadId: id,
  dueDate: z.iso.date().nullable(),
  priority: issuePriority,
  time: z
    .string()
    .max(30)
    .regex(/^-?\d+(?:\.\d+)?$/)
    .nullable(),
});
const issueListInput = z
  .object({
    excludePrivateThreads: z.boolean().optional(),
    projectId: id.optional(),
    ancestorId: id.optional(),
    mine: z.boolean().default(false),
    status: issueStatus.optional(),
    /** Leave out Completed and Closed issues. */
    open: z.boolean().optional(),
    /** "recent" lists the most recently posted or edited issues first. */
    order: z.enum(["status", "recent"]).optional(),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(500).default(50),
    assigneeId: id.nullable().optional(),
    cursor: issueListCursor.optional(),
    includeCounts: z.boolean().optional(),
  })
  .refine(
    ({ cursor, status, order, ancestorId, offset }) =>
      !cursor ||
      (cursor.status === status &&
        order !== "recent" &&
        !ancestorId &&
        !offset),
    { error: "Continue the same issue status without an offset." },
  );
export const issueCommands = {
  forBranch: {
    name: "projects.issue.forBranch",
    description: "Find the visible issue assigned to this checkout",
    input: projectRef.extend({ branch: z.string().min(1).max(1024) }),
    output: issue.nullable(),
  },
  merging: {
    name: "projects.issue.merging",
    description: "Read visible issues with a merge in progress",
    input: z.object({ threadIds: z.array(id).max(500).optional() }),
    output: z.object({ threadIds: z.array(id) }),
  },
  completion: {
    name: "projects.issue.completion",
    description:
      "Preview pull requests that must be merged to complete an issue",
    agentReadable: true,
    input: issueRef,
    output: z.object({
      pulls: z.array(
        mergeConfirmation.extend({
          number: z.number().optional(),
          title: z.string(),
          branch: id,
          baseBranch: id,
          methods: z.array(mergeMethod).optional(),
          dataOnly: z.boolean().optional(),
          databaseNames: z.array(z.string()).optional(),
        }),
      ),
    }),
  },
  create: {
    name: "projects.issue.create",
    description: "Post a project issue",
    agentReadable: true,
    input: z.object({
      id: id.optional(),
      expectedMemberId: id.optional(),
      expectedWorkspaceId: id.optional(),
      channelId: id,
      parentThreadId: id.optional(),
      visibility: z.enum(["public", "private"]).default("public"),
      body: z.string().trim().min(1).max(100000),
      title: title.optional(),
      assigneeId: issueFields.shape.assigneeId.optional(),
      priority: issuePriority.optional(),
      dueDate: z.iso.date().nullable().optional(),
      status: issueStatus.optional(),
    }),
    output: issue,
  },
  attach: {
    name: "projects.issue.createFromThread",
    description: "Designate an existing thread as an issue",
    agentReadable: true,
    input: attachIssue,
    output: issue,
  },
  get: {
    name: "projects.issue.get",
    description:
      "Read a visible issue by threadId or displayed identifier (for example PRA-003)",
    agentReadable: true,
    input: issueLookup,
    output: issue.extend({
      canRemove: z.boolean().optional(),
      hasPullRequests: z.boolean().optional(),
    }),
  },
  update: {
    name: "projects.issue.update",
    description: "Edit issue properties",
    agentReadable: true,
    input: updateIssue.strict(),
    output: issue,
  },
  regenerateTitle: {
    name: "projects.issue.regenerateTitle",
    description: "Regenerate only the issue title from its discussion",
    agentReadable: true,
    input: issueRef.strict(),
    output: issue,
  },
  list: {
    name: "projects.issue.list",
    description: "List visible project, nested or assigned issues",
    agentReadable: true,
    input: issueListInput,
    output: z.object({
      issues: z.array(issue),
      hasMore: z.boolean(),
      nextCursor: issueListCursor.optional(),
      counts: z.object({ open: z.number(), done: z.number() }).optional(),
    }),
  },
  remove: {
    name: "projects.issue.remove",
    description: "Remove issue properties and retain the original thread",
    agentReadable: true,
    input: issueRef,
    output: ok,
  },
  branch: {
    name: "projects.issue.ensureBranch",
    description: "Create or reuse the shared issue branch",
    agentReadable: true,
    input: issueRef,
    output: issue,
  },
};

const projectAgentRef = projectRef.extend({ cloudAgentId: z.uuid() }).strict();
const projectAgentRole = z.enum(["member", "admin"]);

export const projectAgentCommands = {
  list: {
    name: "projects.listAgents",
    description: "List Cloud Agent roles and eligible project invitees",
    input: projectRef.strict(),
    output: z.object({
      agents: z.array(
        z.object({
          id: z.uuid(),
          alias: z.string(),
          service: cloudAgentAuthor.shape.service,
          role: projectAgentRole.nullable(),
        }),
      ),
    }),
  },
  invite: {
    name: "projects.inviteAgent",
    description: "Invite a connected Cloud Agent as a project member",
    input: projectAgentRef,
    output: ok,
  },
  setRole: {
    name: "projects.setAgentRole",
    description: "Change a Cloud Agent's role in this project",
    input: projectAgentRef.extend({ role: projectAgentRole }),
    output: ok,
  },
  remove: {
    name: "projects.removeAgent",
    description: "Remove a Cloud Agent from this project",
    input: projectAgentRef,
    output: ok,
  },
};

export const managementCommands = {
  addMembers: {
    name: "projects.addMembers",
    description: "Invite connected members to this project",
    input: projectRef.extend({ memberIds: z.array(id).min(1).max(200) }),
    output: ok,
  },
  identifier: {
    name: "projects.identifier",
    description:
      "Suggest an available project identifier and validate the edited value",
    input: z.object({
      name: z.string().max(80),
      repository: z.string().max(210),
      candidate: z.string().max(20).optional(),
    }),
    output: z.object({ suggestion: projectIdentifier, taken: z.boolean() }),
  },
  create: {
    name: "projects.create",
    description: "Connect a GitHub repository and create its default channel",
    input: createProject,
    output: project.extend({ channelId: id }),
  },
  update: {
    name: "projects.update",
    description: "Change project settings",
    input: editProject,
    output: project,
  },
  join: {
    name: "projects.join",
    description: "Join a project with an eligible GitHub account",
    input: projectRef,
    output: project,
  },
  leave: {
    name: "projects.leave",
    description: "Leave a project",
    input: projectRef,
    output: ok,
  },
  changeMember: {
    name: "projects.changeMember",
    description: "Invite, remove or change a project member's role",
    input: changeMember,
    output: ok,
  },
  archive: {
    name: "projects.archive",
    description: "Archive or restore a project",
    input: projectRef.extend({ archived: z.boolean() }),
    output: project,
  },
  delete: {
    name: "projects.delete",
    description: "Delete an archived project after confirming its name",
    input: projectRef.extend({ confirmName: title }),
    output: ok,
  },
  accounts: {
    name: "projects.github.members",
    description: "List linked workspace member IDs for invitations",
    input: z.object({}),
    output: z.object({ memberIds: z.array(id) }),
  },
};

const pullRef = z.object({ pullId: id });
const requestedReviewer = z.object({
  kind: z.enum(["user", "team"]),
  id: z.string().nullable(),
  login: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
});
export type RequestedReviewer = z.infer<typeof requestedReviewer>;
export function requestedIdentities(pull: {
  reviewers: string[];
  reviewerProfiles?: RequestedReviewer[] | null;
}): RequestedReviewer[] {
  if (pull.reviewerProfiles?.length) return pull.reviewerProfiles;
  return pull.reviewers.map((login) => ({
    kind: "user",
    id: null,
    login,
    name: login,
    avatarUrl: null,
  }));
}
export const pullRequest = z.object({
  dataVersion: z.number().int().nonnegative().optional(),
  threadId: id,
  issueId: id,
  projectId: id,
  number: z.number(),
  authorId: id.nullable(),
  githubAuthor: githubAuthor.nullish(),
  /**
   * The cloud Agent that opened the pull request with its own credential
   * (P-249). authorId is then the member who connected it and authorAgent its
   * current alias. Only projects.pull.list fills these.
   */
  authorCloudAgent: cloudAgentAuthor.nullish(),
  authorAgent: z.string().nullish(),
  title: z.string(),
  url: z.url(),
  state: z.enum(["draft", "open", "files_merged", "closed", "merged"]),
  headSha: id,
  expectedDataVersion,
  headBranch: id,
  baseBranch: id,
  mergeability: z.string(),
  checksState: z.enum(["none", "passing", "pending", "failing"]).nullish(),
  reviewRequired: z.boolean().nullish(),
  reviewers: z.array(z.string()),
  requestedMemberIds: z.array(id).optional(),
  // Only Home Reviews returns this. Older reviewer records can omit it.
  viewerGitHubReviewRequested: z.boolean().optional(),
  /**
   * When each pending reviewer was requested, by lower-case GitHub login or
   * member ID. It orders the reviewer group (03 PT-03).
   */
  reviewerRequestedAt: z.record(z.string(), z.string()).optional(),
  reviewerProfiles: z.array(requestedReviewer).optional(),
  additions: z.number(),
  deletions: z.number(),
  changedFiles: z.number(),
  lastSyncedAt: z.string(),
  updatedAt: z.string(),
});
export type PullRequest = z.infer<typeof pullRequest>;

/** Side effects of an issue transition on a linked file, mixed or data pull.
 * The selection UI and the server's write-time check must agree. */
export function issuePullEffect(
  status: IssueStatus,
  state: PullRequest["state"],
) {
  if (state === "closed" || state === "merged") return;
  if (status === "need_review" && state === "draft") return "ready";
  if (status === "closed" && state !== "files_merged") return "close";
  if (status === "completed")
    return state === "files_merged" ? "apply" : "merge";
}
const reviewBody = z.string().trim().max(64000);
const reviewVerdict = z.enum(["comment", "approve", "request_changes"]);
const inline = z.object({
  headSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/i)
    .optional(),
  diffPosition: z.number().int().positive().optional(),
  path: relativeFilePath,
  line: z.number().int().positive(),
  side: z.enum(["LEFT", "RIGHT"]),
  body: reviewBody.min(1),
  hunk: z.string().max(4096).default(""),
});
const privateReviewRef = pullRef.extend({ id: z.uuid() });
const privateReviewContent = privateReviewRef.extend({
  expectedDataVersion,
  dataComments: z
    .array(reviewDataComments.element.extend({ id: z.uuid() }))
    .max(100)
    .optional(),
  // A data-only pull request has no Git head; its review binds a data version.
  headSha: id.optional(),
  verdict: reviewVerdict,
  body: reviewBody,
  comments: z.array(inline.extend({ id: z.uuid() })).max(100),
});
const privateReview = privateReviewContent.extend({
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PrivateReview = z.infer<typeof privateReview>;
const privateReviewRevision = privateReviewRef.extend({
  expectedVersion: z.number().int().positive(),
});
export const privateReviewCommands = {
  fromThread: {
    name: "review.createFromThread",
    description:
      "Turn a private reply directly below a pull request into its review draft",
    input: z.strictObject({
      threadId: z.uuid(),
      review: z.strictObject({
        head_sha: z
          .string()
          .regex(/^[0-9a-f]{40}$/i)
          .optional(),
        data_version: expectedDataVersion,
        verdict: reviewVerdict,
        comments: z
          .array(
            inline
              .pick({ path: true, line: true, side: true, body: true })
              .extend({
                id: z.uuid().optional(),
                diff_hunk: inline.shape.hunk,
              }),
          )
          .max(100)
          .default([]),
        data_comments: reviewDataComments.optional(),
      }),
    }),
    output: z.object({ threadId: z.uuid() }),
  },
  save: {
    name: "projects.review.savePrivate",
    description: "Save a private review for its author",
    input: privateReviewContent
      .extend({ expectedVersion: z.number().int().nonnegative() })
      .refine(
        ({ id, comments, dataComments }) => {
          const ids = [
            id,
            ...comments.map((c) => c.id),
            ...(dataComments ?? []).map((c) => c.id),
          ];
          return new Set(ids).size === ids.length;
        },
        { message: "Each review and inline comment needs its own ID." },
      ),
    output: privateReview,
  },
  list: {
    name: "projects.review.listPrivate",
    description: "List your private reviews of a pull request",
    input: pullRef,
    output: z.object({ reviews: z.array(privateReview) }),
  },
  get: {
    name: "projects.review.getPrivate",
    description: "Read your private review",
    input: privateReviewRef,
    output: privateReview,
  },
  remove: {
    name: "projects.review.deletePrivate",
    description: "Delete your private review at the expected version",
    input: privateReviewRevision,
    output: ok,
  },
  publish: {
    name: "projects.review.publishPrivate",
    description: "Submit the private review and its inline comments",
    input: privateReviewRevision.extend({
      scope: z.enum(["thread_only", "with_replies"]),
      includeWorkLogs: z.boolean().optional(),
    }),
    output: z.object({ threadId: id }),
  },
};
const changeFileType = z.object({
  pluginId: id,
  pluginName: id,
  pluginDisplayName: id.optional(),
  releaseId: id,
  extension: z.string(),
  kind: z.enum(["folder", "file"]),
  name: id,
  required: z.array(relativeFilePath),
  template: relativeFilePath.nullish(),
  preferred: z.boolean().optional(),
  explicitDefault: z.boolean().optional(),
  isDefault: z.boolean(),
});
export const projectFileTypesCommand = {
  name: "projects.files.customTypes",
  description: "List active file types for grouping repository changes",
  input: projectRef,
  output: z.object({ types: z.array(changeFileType) }),
};
const descriptionRef = z.object({ issueId: id, requestId: z.uuid() });
export const pullReplySummary = z.object({
  threadId: id,
  issueId: id,
  headSha: id.nullable(),
  isPrivate: z.boolean(),
  /**
   * The data version of a pull request with data changes. The status shown
   * adds that version's data lines of 08 DR-12 (03 PT-02, PT-08).
   */
  dataVersion: z.number().int().positive().optional(),
  state: z.enum([
    "merged",
    "closed",
    "merging",
    "draft",
    "conflicts",
    "data-conflicts",
    "changes-requested",
    "checks-failing",
    "checks-running",
    "review-required",
    "blocked",
    "ready-to-merge",
    "ready-for-review",
    "data-not-applied",
  ]),
  baseBranch: id,
  reviewers: z.array(
    z.object({
      name: z.string(),
      avatarSrc: z.string().optional(),
      isGitHub: z.boolean().optional(),
      /**
       * A cloud Agent reviewer, shown without a state dot (P-260): the service
       * name, the member who connected it and whether it was disconnected.
       */
      cloudAgent: z
        .object({
          service: z.string(),
          connectedBy: z.string(),
          disconnected: z.boolean(),
        })
        .optional(),
      review: z.enum(["approved", "changes-requested", "commented", "pending"]),
    }),
  ),
});
export type PullReplySummary = z.infer<typeof pullReplySummary>;

type ReviewDecision = {
  authorId: string | null;
  githubAuthor?: PullRequest["githubAuthor"];
  /**
   * The cloud Agent that wrote the review with its own credential. authorId is
   * then the member who connected it, and authorAgent its name.
   */
  authorCloudAgent?: z.infer<typeof cloudAgentAuthor> | null;
  authorAgent?: string | null;
  verdict: "approve" | "request_changes" | "comment" | "dismissed";
};

function reviewerKey(review: ReviewDecision) {
  if (review.authorCloudAgent)
    return `cloud-agent:${review.authorCloudAgent.id}`;
  return (
    review.authorId ??
    (review.githubAuthor ? `github:user:${review.githubAuthor.id}` : undefined)
  );
}
export function submittedPeople(
  reviews: readonly ReviewDecision[],
  person: (id: string) => { name: string; avatarSrc?: string },
) {
  const people = new Map<string, PullReplySummary["reviewers"][number]>();
  const results = reviewResults(reviews);
  for (const review of reviews) {
    const key = reviewerKey(review);
    if (!key) continue;
    const decision = results.get(key) ?? "commented";
    if (review.authorCloudAgent)
      people.set(key, {
        name: review.authorAgent ?? "Agent",
        cloudAgent: {
          service: cloudAgentServiceNames[review.authorCloudAgent.service],
          connectedBy: review.authorId
            ? person(review.authorId).name
            : "Member",
          disconnected: review.authorCloudAgent.disconnected,
        },
        review: decision,
      });
    else
      people.set(key, {
        ...(review.authorId
          ? person(review.authorId)
          : {
              name: review.githubAuthor?.login ?? "GitHub",
              avatarSrc: review.githubAuthor?.avatarUrl ?? undefined,
              isGitHub: true,
            }),
        review: decision,
      });
  }
  return people;
}

function reviewResults(reviews: readonly ReviewDecision[]) {
  const results = new Map<
    string,
    "approved" | "changes-requested" | "commented"
  >();
  for (const review of reviews) {
    const key = reviewerKey(review);
    if (!key || review.verdict === "dismissed") continue;
    if (review.verdict === "approve") results.set(key, "approved");
    else if (review.verdict === "request_changes")
      results.set(key, "changes-requested");
    else if (!results.has(key)) results.set(key, "commented");
  }
  return results;
}

/**
 * The latest decision of each reviewer that counts toward merging. A cloud
 * Agent's review shows in the reviewer group but never approves or blocks a
 * merge (P-260).
 */
export function latestReviewResults(reviews: readonly ReviewDecision[]) {
  return reviewResults(reviews.filter((review) => !review.authorCloudAgent));
}
export function pullState(
  pr: Pick<
    PullRequest,
    "state" | "mergeability" | "checksState" | "reviewRequired"
  >,
  reviews: ReturnType<typeof latestReviewResults>,
  dataBlock?:
    | "conflicts"
    | "review_required"
    | "stale_approval"
    | "membership_required",
): PullReplySummary["state"] {
  if (pr.state === "files_merged") return "data-not-applied";
  if (pr.state !== "open") return pr.state;
  if (pr.mergeability === "dirty") return "conflicts";
  if (dataBlock === "conflicts") return "data-conflicts";
  if (dataBlock === "review_required" || dataBlock === "stale_approval")
    return "review-required";
  const decisions = [...reviews.values()];
  if (decisions.includes("changes-requested")) return "changes-requested";
  if (
    pr.checksState === "failing" ||
    (pr.checksState == null && pr.mergeability === "unstable")
  )
    return "checks-failing";
  if (pr.checksState === "pending") return "checks-running";
  if (pr.reviewRequired) return "review-required";
  if (pr.mergeability === "blocked" || pr.mergeability === "behind")
    return "blocked";
  return decisions.includes("approved") ? "ready-to-merge" : "ready-for-review";
}
export function requestedPeople(
  pr: Parameters<typeof requestedIdentities>[0] & {
    requestedMemberIds?: string[];
    reviewerRequestedAt?: Record<string, string>;
  },
  members: readonly { userId: string; githubLogin?: string | null }[],
  person: (id: string) => { name: string; avatarSrc?: string },
) {
  const people = requestedIdentities(pr).map((target) => {
    const member =
      target.kind === "user" &&
      members.find(
        (m) => m.githubLogin?.toLowerCase() === target.login.toLowerCase(),
      );
    const requestedAt = pr.reviewerRequestedAt?.[target.login.toLowerCase()];
    return member
      ? { key: member.userId, requestedAt, ...person(member.userId) }
      : {
          key: `github:${target.kind}:${target.id ?? target.login.toLowerCase()}`,
          requestedAt,
          name: target.name,
          avatarSrc: target.avatarUrl ?? undefined,
        };
  });
  const shown = new Set(people.map((p) => p.key));
  for (const key of pr.requestedMemberIds ?? [])
    if (!shown.has(key))
      people.push({
        key,
        requestedAt: pr.reviewerRequestedAt?.[key],
        ...person(key),
      });
  return people;
}

/**
 * 03 PT-03: the reviewer group in the order each person was requested or
 * first reviewed, whichever came first. A pending request shows over an
 * earlier result (RV-14). People without a known time keep their order last.
 */
export function reviewerGroup(
  submitted: ReturnType<typeof submittedPeople>,
  reviews: readonly (ReviewDecision & { createdAt?: string })[],
  requested: readonly {
    key: string;
    requestedAt?: string;
    name: string;
    avatarSrc?: string;
  }[],
) {
  const firstAt = new Map<string, number>();
  const note = (key: string, at?: string) => {
    const time = Date.parse(at ?? "");
    if (Number.isNaN(time)) return;
    const known = firstAt.get(key);
    if (known === undefined || time < known) firstAt.set(key, time);
  };
  for (const review of reviews) {
    const key = reviewerKey(review);
    if (key) note(key, review.createdAt);
  }
  const people = new Map(submitted);
  for (const { key, requestedAt, ...profile } of requested) {
    note(key, requestedAt);
    people.set(key, { ...profile, review: "pending" });
  }
  const at = (key: string) => firstAt.get(key) ?? Number.POSITIVE_INFINITY;
  // Array#sort is stable, so equal times keep the order above.
  return [...people]
    .sort(([a], [b]) => {
      if (at(a) === at(b)) return 0;
      return at(a) < at(b) ? -1 : 1;
    })
    .map(([, reviewer]) => reviewer);
}

const conflictCommit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);
const conflictText = z.string().max(64 * 1024);
const conflictTarget = z.strictObject({
  pullId: z.uuid(),
  expectedHeadSha: conflictCommit,
  expectedBaseSha: conflictCommit,
});

const homeDataPull = z.object({
  threadId: id,
  issueId: id,
  issueIdentifier: z.string(),
  issueTitle: z.string(),
  authorId: id.nullable(),
  state: pullReplySummary.shape.state,
  dataVersion: pullReplySummary.shape.dataVersion,
  activityAt: z.string(),
  requested: z.boolean(),
  reviewers: pullReplySummary.shape.reviewers,
});
export type HomeDataPull = z.infer<typeof homeDataPull>;

const privateDataTargets = z
  .array(z.uuidv7())
  .max(10000)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    "Choose each data target once.",
  )
  .optional();

export const pullCommands = {
  prepareBaseMerge: {
    name: "projects.pull.prepareBaseMerge",
    description:
      "Check the revisions and permissions of a conflicting pull request",
    input: conflictTarget.omit({ expectedBaseSha: true }),
    output: conflictTarget.extend({
      projectId: z.uuid(),
      branch: id,
      baseBranch: id,
    }),
  },
  suggestResolution: {
    name: "pullRequest.suggestResolution",
    description: "Suggest a resolution for one conflicting file",
    input: conflictTarget.extend({
      path: relativeFilePath,
      ancestor: conflictText.nullable(),
      issue: conflictText.nullable(),
      base: conflictText.nullable(),
    }),
    output: z.strictObject({ content: conflictText }),
  },
  description: {
    name: "pullRequest.generateDescription",
    description:
      "Draft a pull request description from the issue and the selected changes",
    input: z
      .object({
        issueId: id,
        requestId: z.uuid().optional(),
        diffs: z.array(z.object({ path: relativeFilePath, diff: z.string() })),
        commitMessages: z.array(z.string()),
        privateData: privateDescriptionCounts.optional(),
        dataSelections: descriptionDataSelections.optional(),
      })
      .refine((input) => !(input.privateData && input.dataSelections)),
    output: z.object({
      description: z.string(),
      pendingId: z.uuid().optional(),
    }),
  },
  descriptionStatus: {
    name: "projects.pull.descriptionStatus",
    description: "Read your queued description for this issue",
    input: descriptionRef,
    output: z.discriminatedUnion("state", [
      z.object({ state: z.literal("ready"), description: z.string() }),
      z.object({ state: z.enum(["waiting", "cancelled", "failed"]) }),
    ]),
  },
  cancelDescription: {
    name: "projects.pull.cancelDescription",
    description: "Discard your description request",
    input: descriptionRef,
    output: z.object({ ok: z.literal(true) }),
  },
  fromThread: {
    name: "pullRequest.createFromThread",
    description:
      "Turn a private reply directly below an Issue into its pull request draft",
    input: z.strictObject({
      threadId: z.uuid(),
      pull_request: z.strictObject({
        draft: z.boolean().default(true),
        title: title.optional(),
        included_paths: z.array(relativeFilePath).default([]),
        data_targets: privateDataTargets,
        branch: z.string().min(1).optional(),
      }),
    }),
    output: z.object({ threadId: z.uuid() }),
  },
  createPrivate: {
    name: "projects.pull.createPrivate",
    description:
      "Save an author-only pull request with selected file paths and device data targets",
    input: z.object({
      id: z.uuid(),
      issueId: id,
      branch: z.string(),
      data_targets: privateDataTargets,
      body: reviewBody.min(1),
      file_mentions: z.array(selectedFileMention).optional(),
      draft: z.boolean(),
      title: title.optional(),
      paths: z.array(relativeFilePath),
    }),
    output: z.object({ threadId: id }),
  },
  privateDraft: {
    name: "projects.pull.privateDraft",
    description: "Read the author's unpublished file selection",
    input: issueRef,
    output: z.object({
      projectId: id,
      issueId: id,
      branch: z.string(),
      data_targets: privateDataTargets,
      title: z.string(),
      paths: z.array(relativeFilePath),
      draft: z.boolean(),
    }),
  },
  create: {
    name: "projects.pull.create",
    description: "Open a GitHub pull request from the issue branch",
    agentReadable: true,
    input: z.object({
      sendToChannel: z.boolean().default(false),
      issueId: id,
      title: title.optional(),
      body: reviewBody.min(1),
      file_mentions: z.array(selectedFileMention).optional(),
      draft: z.boolean().default(true),
      id: z.uuid(),
    }),
    output: pullRequest,
  },
  get: {
    name: "projects.pull.get",
    description: "Read a linked pull request",
    agentReadable: true,
    input: pullRef,
    output: pullRequest,
  },
  refresh: {
    name: "projects.pull.refresh",
    description: "Refresh a pull request from GitHub",
    agentReadable: true,
    input: pullRef,
    output: pullRequest,
  },
  change: {
    name: "projects.pull.change",
    description: "Change a GitHub pull request state",
    agentReadable: true,
    input: pullRef.extend({
      action: z.enum(["ready", "draft", "close", "reopen"]),
    }),
    output: z.union([
      pullRequest,
      z.strictObject({
        hasGithub: z.literal(false),
        threadId: id,
        issueId: id,
        projectId: id,
        title: id,
        state: z.enum(["draft", "open", "closed", "merged"]),
        dataVersion: z.number().int().positive(),
      }),
    ]),
  },
  update: {
    name: "pullRequest.update",
    description:
      "Update a pull request title, or update a Private pull request draft",
    agentReadable: true,
    input: z
      .strictObject({
        pullRequestId: id,
        title: title.optional(),
        body: reviewBody.min(1).optional(),
        draft: z.boolean().optional(),
        paths: z.array(relativeFilePath).optional(),
        data_targets: privateDataTargets,
      })
      .refine(
        (v) =>
          v.title !== undefined ||
          v.body !== undefined ||
          v.draft !== undefined ||
          v.paths !== undefined ||
          v.data_targets !== undefined,
        "Provide at least one field to update.",
      ),
    output: z.union([
      pullRequest,
      z.strictObject({
        hasGithub: z.literal(false),
        threadId: id,
        issueId: id,
        projectId: id,
        title: id,
        state: z.enum(["draft", "open", "closed", "merged"]),
        dataVersion: z.number().int().positive(),
      }),
      z.strictObject({
        private: z.literal(true),
        threadId: id,
        issueId: id,
        projectId: id,
        branch: z.string(),
        data_targets: privateDataTargets,
        title: z.string(),
        body: z.string(),
        paths: z.array(relativeFilePath),
        draft: z.boolean(),
      }),
    ]),
  },
  mergeOptions: {
    name: "projects.pull.mergeOptions",
    description:
      "Read the current GitHub merge methods, head and change requesters",
    input: pullRef,
    output: z.object({
      methods: z.array(mergeMethod),
      mergeAllowed: z.boolean().optional(),
      mergeBlockReason: z.string().nullable().optional(),
      headSha: id,
      dataVersion: z.number().int().nonnegative(),
      requesters: z.array(z.object({ id, name: id })),
    }),
  },
  mergeStatus: {
    name: "projects.pull.mergeStatus",
    description: "Check whether a merge is in progress",
    input: pullRef,
    output: z.object({ merging: z.boolean() }),
  },
  merge: {
    name: "projects.pull.merge",
    description: "Merge the reviewed version using a repository-allowed method",
    input: pullRef.extend({
      headSha: id,
      expectedDataVersion,
      method: mergeMethod.optional(),
      confirmedRequesters: z.array(id).optional(),
    }),
    output: pullRequest,
  },
  files: {
    name: "projects.pull.files",
    description: "Inspect changed files and their patches",
    agentReadable: true,
    input: pullRef.extend({ includeFolderEntries: z.boolean().optional() }),
    output: z.object({
      headSha: id,
      /**
       * The merge base of the open PR's base branch and head, which Before
       * shows in the Diff section's Preview pair (07 CF-16, CF-22). Left out
       * when GitHub does not return it or the PR is closed.
       */
      mergeBaseSha: id.optional(),
      folderEntries: z
        .object({
          before: z.array(relativeFilePath),
          after: z.array(relativeFilePath),
        })
        .optional(),
      folders: z
        .array(
          z.object({
            path: relativeFilePath,
            type: changeFileType,
            presentAtHead: z.boolean().default(false),
            paths: z.array(relativeFilePath),
          }),
        )
        .default([]),
      files: z.array(
        z.object({
          filename: z.string(),
          previous_filename: z.string().optional(),
          status: z.string(),
          additions: z.number(),
          deletions: z.number(),
          patch: z.string().optional(),
          isBinary: z.literal(true).optional(),
        }),
      ),
    }),
  },
  review: {
    name: "projects.review.submit",
    description: "Submit a GitHub review with inline comments",
    agentReadable: true,
    input: pullRef.extend({
      id: z.uuid(),
      headSha: id,
      expectedDataVersion,
      verdict: reviewVerdict,
      body: reviewBody,
      dataComments: reviewDataComments.optional(),
      comments: z.array(inline).max(100).default([]),
    }),
    output: z.object({ threadId: id }),
  },
  reviewers: {
    name: "projects.pull.requestReview",
    description: "Request a GitHub review from a project member",
    agentReadable: true,
    input: pullRef.extend({ memberId: id, remove: z.boolean().default(false) }),
    output: pullRequest,
  },
  list: {
    name: "projects.pull.list",
    description: "Find requested, authored or issue pull requests",
    agentReadable: true,
    input: z.object({
      issueId: id.optional(),
      includeDataPull: z.literal(true).optional(),
      includeHomeReviews: z.literal(true).optional(),
      section: z.enum(["toReview", "created"]).optional(),
    }),
    output: z.object({
      pulls: z.array(pullRequest),
      homeReviews: z
        .object({
          dataPulls: z.array(homeDataPull),
          commentActivity: z.record(z.string(), z.string()),
        })
        .optional(),
      replySummaries: z.array(pullReplySummary).optional(),
      dataPull: z
        .object({
          threadId: id,
          state: z.enum(["draft", "open"]),
          dataVersion: z.int().positive(),
        })
        .nullable()
        .optional(),
    }),
  },
};

export const appCreation = {
  install: {
    name: "projects.github.beginInstallation",
    description: "Start installing the registered workspace GitHub App",
    input: z.object({ recoverExisting: z.literal(true).optional() }),
    output: z.object({
      url: z.url(),
      state: id,
      installationId: numericId.optional(),
    }),
  },
  begin: {
    name: "projects.github.beginApp",
    description: "Start creating a workspace GitHub App",
    input: z.object({
      organization: z.union([organization, z.literal("")]),
      callback: callback.optional(),
      workspaceName: title.max(50),
    }),
    output: z.object({ url: z.url(), manifest: z.string() }),
  },
  created: {
    name: "projects.github.finishApp",
    description: "Exchange the GitHub manifest confirmation",
    input: z.object({ state: id, code: id }),
    output: z.object({ url: z.url(), state: id }),
  },
  installed: {
    name: "projects.github.installApp",
    description: "Verify and save the GitHub installation",
    input: z.object({ state: id, installationId: numericId }),
    output: ok,
  },
};

export const summarySection = z.object({
  title: z.string().min(1).max(160),
  description: z.string().min(1).max(2400),
  changes: z
    .array(
      z.object({
        path: relativeFilePath,
        startLine: z.number().int().positive(),
        endLine: z.number().int().positive(),
      }),
    )
    .max(30),
  /** A section about one database that not every member can read (PR-16.5). */
  rdbId: id.optional(),
});
export const pullActivityDetails = z.object({
  githubActor: githubAuthor.optional(),
  commitCount: z.number().int().nonnegative().optional(),
  commitMessage: z.string().optional(),
  reviewerLogin: z.string().optional(),
  reviewerProfile: requestedReviewer.optional(),
  byIssueStatus: z.boolean().optional(),
  /** The cloud Agent that acted with its own credential, and its name then (P-249). */
  cloudAgentId: z.string().optional(),
  agentAlias: z.string().optional(),
  /** The member who allowed the cloud Agent's request (P-134). */
  allowedBy: z.string().optional(),
});

export const reviewDetails = {
  summary: {
    name: "projects.pull.summary",
    description:
      "Read or generate a pull request summary for the current revision",
    input: pullRef.extend({ regenerate: z.boolean().default(false) }),
    output: z.object({
      headSha: id,
      sections: z.array(summarySection),
      state: z.enum(["ready", "generating", "updating", "failed"]).optional(),
    }),
  },
  timeline: {
    name: "projects.pull.timeline",
    description: "Read pull request activities, reviews and anchored comments",
    agentReadable: true,
    input: pullRef.extend({
      includeDataComments: z.literal(true).optional(),
      includeDataContext: z.literal(true).optional(),
    }),
    output: z.object({
      dataComments: z
        .array(
          savedDataComment.extend({
            threadId: z.uuid().optional(),
            reviewId: id,
            outdated: z.boolean(),
            currentChange: reviewedChange.optional(),
          }),
        )
        .optional(),
      hiddenDataComments: z
        .array(z.object({ reviewId: id, count: z.int().positive() }))
        .optional(),
      activities: z.array(
        z
          .object({
            id,
            kind: id,
            actorId: id.nullable(),
            /** Set when a cloud Agent acted; actorId is its connector (P-249). */
            actorCloudAgent: cloudAgentAuthor.nullish(),
            actorAgent: z.string().nullish(),
            headSha: id,
            createdAt: z.string(),
          })
          .extend(pullActivityDetails.shape),
      ),
      reviews: z.array(
        z.object({
          threadId: id,
          authorId: id.nullable(),
          githubAuthor: githubAuthor.nullish(),
          /** Set when a cloud Agent wrote the review (P-260). */
          authorCloudAgent: cloudAgentAuthor.nullish(),
          authorAgent: z.string().nullish(),
          verdict: z.enum([
            "comment",
            "approve",
            "request_changes",
            "dismissed",
          ]),
          headSha: id,
          body: z.string(),
          /** A generated parent label. The discussion itself contains the data notes. */
          generatedDataSummary: z.literal(true).optional(),
          createdAt: z.string(),
        }),
      ),
      comments: z.array(
        z.object({
          threadId: id,
          reviewId: id,
          authorId: id.nullish(),
          githubAuthor: githubAuthor.nullish(),
          createdAt: z.string().optional(),
          replyCount: z.number().int().nonnegative().default(0),
          githubCommentId: id.optional(),
          originalHunk: z.string().optional(),
          positionHeadSha: id.optional(),
          position: z
            .object({
              headSha: id,
              path: relativeFilePath,
              side: z.enum(["LEFT", "RIGHT"]),
              line: z.number().int().positive(),
            })
            .nullable()
            .optional(),
          path: relativeFilePath,
          line: z.number(),
          side: z.enum(["LEFT", "RIGHT"]),
          headSha: id,
          body: z.string(),
        }),
      ),
    }),
  },
};

export const grantCommands = {
  repository: {
    name: "projects.github.checkRepository",
    description: "Check whether the app can read this repository",
    input: projectRef,
    output: z.object({ accessible: z.boolean() }),
  },
  retry: {
    name: "projects.github.retryAccess",
    description: "Retry repository access for a project member",
    input: projectRef.extend({ userId: id }),
    output: ok,
  },
  list: {
    name: "projects.github.repositoryGrants",
    description: "Inspect managed and inherited access for this project",
    input: projectRef,
    output: z.object({
      grants: z.array(
        z.object({
          memberId: id,
          login: id,
          invitationUrl: z.url().optional(),
          managed: z.boolean(),
          inherited: z.boolean().nullable(),
          directPermission: z.string().nullable(),
          state: z.string(),
        }),
      ),
    }),
  },
  get: {
    name: "projects.github.access",
    description: "Read your GitHub repository invitation status",
    input: projectRef,
    output: z.object({
      state: z.enum([
        "pending",
        "granted",
        "failed",
        "revoke",
        "retained",
        "unlinked",
      ]),
      invitation: z.number().nullable(),
      invitationUrl: z.url().optional(),
    }),
  },
  accept: {
    name: "projects.github.acceptInvitation",
    description:
      "Accept the pending repository invitation using your connected GitHub account",
    input: projectRef,
    output: ok,
  },
};

export type ProjectFileType = {
  pluginId: string;
  pluginName: string;
  pluginDisplayName?: string;
  releaseId: string;
  extension: string;
  kind: "folder" | "file";
  name: string;
  required: readonly string[];
  template?: string | null;
  preferred?: boolean;
  explicitDefault?: boolean;
  isDefault: boolean;
};
/** A viewer without a template may remain the default for opening a new document. */
export function selectFileTemplate<T extends ProjectFileType>(
  types: readonly T[],
  extension: string,
  kind?: ProjectFileType["kind"],
) {
  const eligible = types.filter(
    (t) =>
      t.extension === extension &&
      (!kind || t.kind === kind) &&
      (t.template || (t.kind === "folder" && t.template === undefined)),
  );
  return (
    eligible.find((t) => t.isDefault) ??
    eligible.find((t) => t.preferred) ??
    eligible[0]
  );
}

export type ProjectChangeGroup<T> = {
  path: string;
  type: ProjectFileType | null;
  files: T[];
};
export function pathsWithFolders(paths: Iterable<string>) {
  const result = new Set<string>();
  for (const path of paths) {
    result.add(path);
    for (
      let end = path.lastIndexOf("/");
      end > 0;
      end = path.lastIndexOf("/", end - 1)
    ) {
      const folder = path.slice(0, end);
      if (result.has(folder)) break;
      result.add(folder);
    }
  }
  return result;
}
export function groupProjectChanges<
  T extends { path: string; previousPath?: string },
>(
  files: readonly T[],
  types: readonly ProjectFileType[],
  before: Iterable<string>,
  after: Iterable<string>,
): ProjectChangeGroup<T>[] {
  const enabled = types
    .filter((t) => t.kind === "folder" && t.required.length)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  if (!enabled.length)
    return files.map((file) => ({
      path: file.path,
      type: null,
      files: [file],
    }));
  const oldPaths = pathsWithFolders(before),
    newPaths = pathsWithFolders(after);
  function match(path: string, paths: ReadonlySet<string>) {
    let dir = "";
    for (const part of path.split("/").slice(0, -1)) {
      dir = dir ? `${dir}/${part}` : part;
      const dot = part.lastIndexOf(".");
      if (dot < 0) continue;
      const ext = part.slice(dot + 1).toLowerCase();
      const type = enabled.find(
        (t) =>
          t.extension === ext &&
          t.required.every((r) => paths.has(`${dir}/${r}`)),
      );
      if (type) return { path: dir, type };
    }
    return null;
  }
  const groups: ProjectChangeGroup<T>[] = [],
    roots = new Map<string, ProjectChangeGroup<T>>();
  for (const file of files) {
    const root =
      match(file.path, newPaths) ??
      match(file.previousPath ?? file.path, oldPaths);
    if (!root) {
      groups.push({ path: file.path, type: null, files: [file] });
      continue;
    }
    const known = roots.get(root.path);
    if (known) {
      known.files.push(file);
      continue;
    }
    const group = { ...root, files: [file] };
    roots.set(root.path, group);
    groups.push(group);
  }
  return groups;
}

export function pullFileFolders(
  files: readonly { filename: string; previous_filename?: string }[],
  types: readonly ProjectFileType[],
  entries: { before: string[]; after: string[] },
) {
  const groups = groupProjectChanges(
    files.map((file) => ({
      path: file.filename,
      previousPath: file.previous_filename,
    })),
    types,
    entries.before,
    entries.after,
  );
  const headPaths = pathsWithFolders(entries.after);
  return groups.flatMap(({ path, type, files }) =>
    type
      ? [
          {
            path,
            type: { ...type, required: [...type.required] },
            presentAtHead: type.required.every((required) =>
              headPaths.has(`${path}/${required}`),
            ),
            paths: files.map((file) => file.path),
          },
        ]
      : [],
  );
}
