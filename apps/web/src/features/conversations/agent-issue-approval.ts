import {
  actionGroup,
  confirmReason,
  delegatedIssueAction,
  localAttachmentUpload,
  localAttachmentUploadName,
} from "@work-system/protocol/agent-runs";
import {
  applyBackfillPreview,
  applyDeletion,
  applyStructurePreview,
} from "@work-system/protocol/data-apply";
import { issueFields } from "@work-system/protocol/projects";
import { sqlCell } from "@work-system/protocol/row-key";
import type {
  ApprovalPropertyChange,
  ApprovalRequest,
} from "@work-system/ui/patterns/agent/index";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import {
  issuePriorityLabel,
  issueStatusLabel,
} from "@work-system/ui/patterns/issue/issue-types";
import { pluralize } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DataChangeTarget,
  DataColumn,
  DataDiffRow,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { workSystemActionGroups } from "@work-system/ui/screens/ai-models/work-system-actions-dialog";
import { z } from "zod";

const fieldLabels = {
  title: "Title",
  status: "Status",
  priority: "Priority",
  assigneeId: "Assignee",
  dueDate: "Due date",
};
const affectedPull = z.union([
  z.object({ number: z.int() }).transform((p) => `Pull request #${p.number}`),
  z
    .object({ title: z.string(), expectedDataVersion: z.int().positive() })
    .transform((p) => `${p.title} · Data version ${p.expectedDataVersion}`),
]);
const proposal = z.object({
  command: delegatedIssueAction,
  effect: z.object({
    before: issueFields.nullable(),
    after: issueFields,
    generate: z.array(issueFields.keyof()).default([]),
    readyPulls: z.array(affectedPull).default([]),
    mergePulls: z.array(affectedPull).default([]),
    closePulls: z.array(affectedPull).default([]),
  }),
});
const regenerateTitleProposal = z.object({
  command: z.literal("projects.issue.regenerateTitle"),
  effect: z.object({ before: z.string() }),
});
// A new Issue post: projects.issue.create, or thread.create with an issue
// input (04 9-4).
const newIssueProposal = z.object({
  command: z.enum(["projects.issue.create", "thread.create"]),
  effect: z.object({
    channelName: z.string(),
    body: z.string(),
    before: z.null(),
    after: issueFields,
    generate: z.array(issueFields.keyof()).default([]),
  }),
});
const statusLabels = {
  ...issueStatusLabel,
  in_progress: issueStatusLabel["in-progress"],
  need_review: issueStatusLabel["need-review"],
};
// The Agent's reason on the second call of a two-step action (04 9-15).
const twoStepReason = z.object({ reason: confirmReason });

const cells = z.record(z.string(), sqlCell);
const count = z.int().nonnegative();
const applyTitle = "Apply changes to ";
const dataApplyProposal = z.object({
  command: z.literal("data.apply"),
  effect: z.object({
    title: z.string().regex(/^Apply changes to [\s\S]+\?$/u),
    rdbId: z.uuid(),
    tables: z.array(
      z
        .object({
          schema: z.string().min(1),
          table: z.string().min(1),
          insert: count,
          update: count,
          delete: count,
          sample: z
            .array(
              z.discriminatedUnion("op", [
                z.object({
                  op: z.literal("insert"),
                  before: z.null(),
                  after: cells,
                }),
                z.object({
                  op: z.literal("update"),
                  before: cells,
                  after: cells,
                }),
                z.object({
                  op: z.literal("delete"),
                  before: cells,
                  after: z.null(),
                }),
              ]),
            )
            .max(5),
        })
        .refine(
          ({ sample, insert, update, delete: deleted }) =>
            sample.length === Math.min(5, insert + update + deleted),
        ),
    ),
    structure: z.array(applyStructurePreview).min(1).optional(),
    backfills: z.array(applyBackfillPreview).optional(),
    structureChanges: z.array(z.string()).optional(),
    irreversible: z.array(z.string()).optional(),
    deletions: z.array(applyDeletion).optional(),
    metricViews: z
      .array(
        z.object({
          name: z.string().min(1),
          operation: z.enum(["add", "edit", "delete"]),
        }),
      )
      .optional(),
  }),
});
const rowChange = {
  insert: "added",
  update: "modified",
  delete: "deleted",
} as const;
const metricAction = { add: "Add", edit: "Edit", delete: "Delete" };

type DataApplyPreview = {
  title: string;
  tables: {
    target: DataChangeTarget;
    columns: DataColumn[];
    rows: DataDiffRow[];
    caption?: string;
  }[];
  irreversible: string[];
  structureChanges?: string[];
  deletions?: z.output<typeof applyDeletion>[];
  affected?: string[];
  reason?: string;
};

export function dataApplyPreview(
  params: unknown,
): DataApplyPreview | undefined {
  const { data } = dataApplyProposal.safeParse(params);
  if (!data) return undefined;
  const {
    title,
    tables,
    metricViews,
    structure,
    backfills = [],
    structureChanges,
    irreversible,
    deletions,
  } = data.effect;
  if (!tables.length && !metricViews?.length && !structure?.length)
    return undefined;
  const databaseName = title.slice(applyTitle.length, -1);
  const deleted = tables.reduce((total, table) => total + table.delete, 0);
  return {
    title,
    tables: [
      ...tables.map((table) => ({
        ...table,
        id: JSON.stringify([table.schema, table.table]),
        caption: undefined,
      })),
      ...backfills.map(({ id, schema, table, column, count, sample }) => ({
        id,
        schema,
        table,
        insert: 0,
        update: count,
        delete: 0,
        sample: sample.map(({ key, value }) => ({
          op: "update" as const,
          before: key,
          after: { ...key, [column]: value },
        })),
        caption: `Generated values for ${column}`,
      })),
    ].map((table) => {
      const columns = new Map<string, DataColumn>();
      const rows = table.sample.map(({ op, before, after }, index) => {
        const values = Object.fromEntries(
          Object.entries({ ...before, ...after }).map(([name, cell]) => {
            if (!columns.has(name))
              columns.set(name, { name, type: cell.type, kind: "text" });
            return [name, cell.text];
          }),
        );
        const previousValues =
          op === "update"
            ? Object.fromEntries(
                Object.entries(before).flatMap(([name, cell]) =>
                  values[name] === cell.text ? [] : [[name, cell.text]],
                ),
              )
            : undefined;
        return {
          key: String(index),
          change: rowChange[op],
          values,
          previousValues,
        };
      });
      return {
        target: {
          id: table.id,
          kind: "table",
          name: table.table,
          schemaName: table.schema,
          databaseName,
          counts: {
            added: table.insert,
            modified: table.update,
            deleted: table.delete,
          },
        },
        columns: [...columns.values()],
        rows,
        caption: table.caption,
      };
    }),
    irreversible:
      irreversible ??
      (deleted ? [`Delete ${pluralize(deleted, "row", "rows")}`] : []),
    structureChanges,
    deletions,
    affected: metricViews?.map(
      ({ name, operation }) => `${metricAction[operation]} metric view ${name}`,
    ),
    reason: twoStepReason.safeParse(params).data?.reason,
  };
}

export function issueApproval(
  params: unknown,
  people: readonly { id: string; name: string }[],
): ApprovalRequest | undefined {
  const regeneration = regenerateTitleProposal.safeParse(params);
  if (regeneration.success)
    return {
      type: "public-change",
      group: "Issues and pull requests",
      title: "Regenerate the issue title?",
      changes: [
        {
          property: "Title",
          from: regeneration.data.effect.before,
          to: "A new title from the workspace model",
        },
      ],
    };
  const creation = newIssueProposal.safeParse(params);
  const result = proposal.safeParse(params);
  const parsed = creation.success
    ? {
        command: creation.data.command,
        effect: {
          ...creation.data.effect,
          readyPulls: [],
          mergePulls: [],
          closePulls: [],
        },
      }
    : result.data;
  if (!parsed) return undefined;
  const { command, effect } = parsed;
  const { before, after, generate, readyPulls, mergePulls, closePulls } =
    effect;
  function display(values: z.output<typeof issueFields>) {
    return {
      title: values.title,
      status: statusLabels[values.status],
      priority: issuePriorityLabel[values.priority],
      assigneeId: values.assigneeId
        ? (people.find((person) => person.id === values.assigneeId)?.name ??
          "Unknown member")
        : "Unassigned",
      dueDate: values.dueDate ?? "No due date",
    };
  }
  const previous = before ? display(before) : undefined;
  const proposed = display(after);
  const changes: ApprovalPropertyChange[] = issueFields
    .keyof()
    .options.flatMap((field) =>
      before?.[field] === after[field] && !generate.includes(field)
        ? []
        : [
            {
              property: fieldLabels[field],
              from: previous?.[field],
              to: generate.includes(field)
                ? `${proposed[field]} (may be refined by the workspace model)`
                : proposed[field],
            },
          ],
    );
  if (creation.success)
    changes.unshift({ property: "Content", to: creation.data.effect.body });
  for (const pull of readyPulls)
    changes.push({
      property: pull,
      from: "Draft",
      to: "Ready for review",
    });
  for (const pull of mergePulls)
    changes.push({
      property: pull,
      from: "Open",
      to: "Merge",
    });
  for (const pull of closePulls)
    changes.push({
      property: pull,
      from: "Open",
      to: "Close",
    });
  return {
    type: "public-change",
    group: "Issues and pull requests",
    title: creation.success
      ? `Create issue in #${creation.data.effect.channelName}?`
      : command === "projects.issue.createFromThread"
        ? "Create issue on this thread?"
        : "Change this issue?",
    changes,
    reason: twoStepReason.safeParse(params).data?.reason,
  };
}

const change = z.object({
  command: z.string(),
  effect: z.record(z.string(), z.json()),
  group: actionGroup.optional(),
});
const fields = z.record(z.string(), z.json());
type Fields = z.output<typeof fields>;
const outsideUpload = z.object({
  command: z.literal(localAttachmentUploadName),
  effect: z.object({ input: localAttachmentUpload }),
});

function shown(value: Fields[string]) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

type Named = readonly { id: string; name: string }[];
export type ChangeLookups = { people?: Named; channels?: Named };

// The target a command acts on, named by the last word of its namespace
// (`channel.archive` → `this channel`).
const targetNouns: Record<string, string> = {
  thread: "post",
  channel: "channel",
  dm: "message",
  member: "member",
  invitation: "invitation",
  workspace: "workspace",
  projects: "project",
  issue: "issue",
  pull: "pull request",
  pullRequest: "pull request",
  review: "review",
  github: "repository access",
  plugin: "plugin",
  aiModel: "model",
  context: "context",
  rdb: "database",
  repo: "local folder",
  reaction: "reaction",
  me: "profile",
};

function words(name: string) {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(" ");
}

// 04 9-5: the card's title is `{action} {target}?`. Commands that name their
// target get it from the effect, the rest name the kind of target.
export function changeTitle(
  command: string,
  effect: Fields,
  lookups: ChangeLookups = {},
) {
  const input = fields.safeParse(effect.input).data ?? effect;
  const text = (value: Fields[string] | undefined) =>
    typeof value === "string" && value ? value : undefined;
  const channelId = text(input.channelId) ?? text(effect.channelId);
  const channel = lookups.channels?.find((item) => item.id === channelId);
  const inChannel = channel ? `#${channel.name}` : "this channel";
  const memberId = text(input.memberId) ?? text(input.userId);
  const person =
    lookups.people?.find((item) => item.id === memberId)?.name ?? "this member";
  const named: Record<string, string | undefined> = {
    "thread.create": effect.parentThreadId
      ? `Post a reply in ${inChannel}?`
      : `Post in ${inChannel}?`,
    "thread.publish":
      effect.group === "issues_prs"
        ? "Publish this pull request or review?"
        : "Publish this post?",
    "thread.delete": effect.removesIssue
      ? "Delete this post and its issue?"
      : `Delete this post in ${inChannel}?`,
    "thread.update": "Edit this post?",
    "thread.share": `Share this post to ${inChannel}?`,
    "projects.issue.remove": "Remove the issue from this thread?",
    "context.editThread": "Edit this thread's context?",
    "context.editChannel": `Edit the context of ${inChannel}?`,
    "context.refresh": "Refresh the context?",
    "channel.create": text(input.name) && `Create channel #${input.name}?`,
    "channel.join": `Join ${inChannel}?`,
    "channel.leave": `Leave ${inChannel}?`,
    "channel.update": `Change ${inChannel}?`,
    "channel.addMembers": `Add members to ${inChannel}?`,
    "channel.archive": `Archive ${inChannel}?`,
    "channel.unarchive": `Unarchive ${inChannel}?`,
    "channel.move": `Move ${inChannel}?`,
    "channel.setMain": `Make ${inChannel} the main channel?`,
    "dm.createGroup": "Start a group message?",
    "reaction.add": "Add a reaction?",
    "reaction.remove": "Remove the reaction?",
    "plugin.setRunOn": "Change where this plugin runs?",
    "me.updateProfile": "Update your profile?",
    "workspace.update": "Change the workspace settings?",
    "member.setRole": `Change ${person}'s role?`,
    "member.reactivate": `Reactivate ${person}?`,
    "member.deactivate": `Deactivate ${person}?`,
    "invitation.create": text(input.email) && `Invite ${input.email}?`,
    "projects.create": text(input.name) && `Create project ${input.name}?`,
    "projects.changeMember": "Change a project member's role?",
    "projects.github.retryAccess": "Retry repository access?",
    "projects.issue.ensureBranch": "Create the issue branch?",
    "projects.pull.create": "Create a pull request?",
    "projects.pull.requestReview": "Request a review on this pull request?",
    "projects.review.submit": "Submit this review?",
    "projects.review.publishPrivate": "Publish this review?",
    "plugin.setEnabled":
      input.enabled === false
        ? "Turn off this plugin?"
        : "Turn on this plugin?",
    "plugin.setDefaultForExtension": "Make this plugin the default?",
    "aiModel.setWorkspaceDefault": "Change the workspace default model?",
    "aiModel.setWorkspaceFallbackOrder": "Change the model fallback order?",
    "aiModel.create": text(effect.provider) && `Add ${effect.provider} models?`,
    "aiModel.connect": text(effect.provider) && `Connect ${effect.provider}?`,
    "aiModel.update": text(effect.alias) && `Change model ${effect.alias}?`,
    "aiModel.refresh": text(effect.alias) && `Refresh model ${effect.alias}?`,
    "aiModel.remove": text(effect.alias) && `Remove model ${effect.alias}?`,
    "local.repo.link":
      text(input.name) && `Link ${input.name} to a local folder?`,
  };
  const title = named[command];
  if (title) return title;
  const parts = command.split(".");
  const [verb = command, ...rest] = words(parts.at(-1) ?? command);
  const noun =
    targetNouns[parts.at(-2) ?? ""] ?? words(parts.at(-2) ?? "").join(" ");
  const preposition = verb === "add" ? "to" : "on";
  const object = rest.length
    ? `${rest.join(" ")} ${preposition} this ${noun}`
    : `this ${noun}`;
  return `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${object}?`;
}

// `channelId` → `Channel`, `parentThreadId` → `Parent thread`.
function propertyLabel(property: string) {
  const label = words(property.replace(/Ids?$/, "")).join(" ");
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

// Any other Work System change shows the effect the server previewed (04 9-5).
export function workSystemChange(
  params: unknown,
  lookups: ChangeLookups = {},
): ApprovalRequest | undefined {
  // An Agent's upload of a file outside its folders (04 9-11).
  const upload = outsideUpload.safeParse(params).data;
  if (upload) {
    const file = upload.effect.input;
    return {
      type: "public-change",
      title: `Upload ${file.name}?`,
      changes: [
        { property: "File", to: file.path },
        { property: "Size", to: formatFileSize(file.size) },
      ],
    };
  }
  const result = change.safeParse(params);
  if (!result.success) return undefined;
  const { command, effect, group } = result.data;
  const { before, after, ...rest } = effect;
  const detail = fields.safeParse(rest.input).data ?? rest;
  const names = [...(lookups.people ?? []), ...(lookups.channels ?? [])];
  const changes: ApprovalPropertyChange[] = Object.entries(detail)
    .filter(
      ([property, value]) =>
        property !== "command" && property !== "group" && value !== null,
    )
    .map(([property, value]) => ({
      property: propertyLabel(property),
      to: names.find((item) => item.id === value)?.name ?? shown(value),
    }));
  if (after !== undefined)
    changes.unshift({
      property: "Content",
      from: before === undefined || before === null ? undefined : shown(before),
      to: shown(after),
    });
  return {
    type: "public-change",
    group: workSystemActionGroups.find((row) => row.group === group)?.name,
    title: changeTitle(command, effect, lookups),
    changes,
    reason: twoStepReason.safeParse(params).data?.reason,
  };
}
