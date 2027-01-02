import { z } from "zod";
import {
  diffView,
  floatingClickOutside,
  member,
  pinnedPlugins,
  sidebarOpenMode,
  workspace,
} from "./account.js";
import { defineCommand } from "./command.js";
import { pluginRun } from "./plugins.ts";

const target = z.object({ memberId: z.string().min(1) });
const memberOnly = target.strict();
const projectOwnerAssignment = target
  .extend({ projectId: z.string().min(1) })
  .strict();
export type ProjectOwnerAssignment = z.output<typeof projectOwnerAssignment>;
const empty = z.object({});
const ok = z.object({ ok: z.literal(true) });
const name = z.string().trim().min(1).max(50);
const password = z.string().min(8).max(128);
export const navigation = z.record(
  z
    .string()
    .regex(
      /^(main|mainSplitLeft|mainSplitRight|floating|drawer)\.(longPress|button|thread|link|file)$/,
    ),
  z.enum(["newTab", "split", "inPlace", "drawer", "floating", "none"]),
);
export const preferencesUpdated = z.object({
  navigation,
  floatingClickOutside: floatingClickOutside.default("keepOpen"),
  sidebarOpenMode: sidebarOpenMode.default("preview"),
  diffView: diffView.default("unified"),
  pinnedPlugins: pinnedPlugins.default([]),
});
export const settingsCommands = {
  requestReset: defineCommand({
    name: "auth.requestPasswordReset",
    description: "Request a password reset email",
    input: z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) }),
    output: ok,
  }),
  email: defineCommand({
    name: "me.changeEmail",
    description: "Change your email",
    input: z.object({
      currentPassword: z.string(),
      email: z.string().trim().toLowerCase().pipe(z.email()),
    }),
    output: member,
  }),
  transfer: defineCommand({
    name: "workspace.transferOwnership",
    description: "Transfer ownership to another member",
    input: target.extend({ password: z.string() }),
    output: z.object({ formerOwner: member, owner: member }),
  }),
  sessions: defineCommand({
    name: "session.list",
    description: "List your signed-in devices",
    input: empty,
    output: z.object({
      sessions: z.array(
        z.object({
          id: z.string(),
          client: z.enum(["web", "desktop"]),
          deviceName: z.string(),
          lastUsedAt: z.iso.datetime(),
          expiresAt: z.iso.datetime(),
          current: z.boolean(),
        }),
      ),
    }),
  }),
  endSession: defineCommand({
    name: "session.end",
    description: "End a session or all other sessions",
    input: z.union([
      z.object({ sessionId: z.string() }),
      z.object({ others: z.literal(true) }),
    ]),
    output: ok,
  }),
  getMember: defineCommand({
    name: "member.get",
    description: "Get a member",
    input: target,
    output: member,
    agentReadable: true,
  }),
  setRole: defineCommand({
    name: "member.setRole",
    description: "Set a member's workspace role",
    input: target.extend({ role: z.enum(["admin", "member"]) }),
    output: member,
  }),
  deactivationPlan: defineCommand({
    name: "member.deactivationPlan",
    description: "List owned projects and eligible replacement owners",
    input: target,
    output: z.object({
      projects: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          identifier: z.string(),
          candidates: z.array(
            member.pick({ id: true, name: true, email: true }),
          ),
        }),
      ),
    }),
  }),
  deactivate: defineCommand({
    name: "member.deactivate",
    description: "Deactivate a member",
    // The legacy form must reject extra fields instead of discarding an
    // assignment or the guard against a stale repair.
    input: z.union([
      memberOnly,
      memberOnly.extend({
        expectedActive: z.boolean(),
        projectOwners: z.array(projectOwnerAssignment).optional(),
      }),
    ]),
    agentInput: memberOnly,
    output: member,
  }),
  reactivate: defineCommand({
    name: "member.reactivate",
    description: "Reactivate a member",
    input: target,
    output: member,
  }),
  profile: defineCommand({
    name: "me.updateProfile",
    description: "Change your name",
    input: z
      .object({
        name: name.optional(),
        photo: z
          .string()
          .max(7 * 1024 * 1024)
          .nullable()
          .optional(),
      })
      .refine((i) => i.name !== undefined || i.photo !== undefined),
    output: member,
  }),
  preferences: defineCommand({
    name: "me.updatePreferences",
    description: "Change account preferences",
    input: z.union([
      z.object({ reset: z.literal(true) }).strict(),
      z
        .object({
          navigation: navigation.optional(),
          floatingClickOutside: floatingClickOutside.optional(),
          sidebarOpenMode: sidebarOpenMode.optional(),
          diffView: diffView.optional(),
          pinnedPlugins: pinnedPlugins.optional(),
        })
        .strict()
        .refine(
          (v) =>
            v.navigation !== undefined ||
            v.floatingClickOutside !== undefined ||
            v.sidebarOpenMode !== undefined ||
            v.diffView !== undefined ||
            v.pinnedPlugins !== undefined,
          "Choose a setting to update.",
        ),
    ]),
    output: preferencesUpdated,
  }),
  workspace: defineCommand({
    name: "workspace.get",
    description: "Get this workspace",
    input: empty,
    output: workspace,
    agentReadable: true,
  }),
  rename: defineCommand({
    name: "workspace.update",
    description: "Rename this workspace",
    input: z.object({ name }),
    output: workspace,
  }),
  password: defineCommand({
    name: "auth.changePassword",
    description: "Change your password",
    input: z.object({ currentPassword: z.string(), newPassword: password }),
    output: ok,
  }),
  createReset: defineCommand({
    name: "auth.createPasswordReset",
    description: "Create a password reset link",
    input: target,
    output: z.object({ link: z.string() }),
  }),
  getReset: defineCommand({
    name: "auth.getPasswordReset",
    description: "Inspect a password reset link",
    input: z.object({ token: z.string() }),
    output: z.object({ email: z.string() }),
  }),
  reset: defineCommand({
    name: "auth.resetPassword",
    description: "Set a new password",
    input: z.object({ token: z.string(), newPassword: password }),
    output: ok,
  }),
  delegate: defineCommand({
    name: "auth.delegate",
    description: "Delegate this session to a local agent",
    input: z.object({
      agentId: z.string().min(1).max(100),
      run: pluginRun.optional(),
      deviceKey: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    }),
    output: z.object({ token: z.string(), expiresAt: z.string() }),
  }),
};
