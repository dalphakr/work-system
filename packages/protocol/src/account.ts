import { z } from "zod";
import { defineCommand } from "./command.ts";

const empty = z.object({});
const name = z.string().trim().min(1).max(50);
const email = z.string().trim().toLowerCase().pipe(z.email());
const password = z.string().min(8).max(128);
const inviteRole = z.enum(["admin", "member"]);
export const pinnedPlugins = z
  .array(z.uuid())
  .refine(
    (ids) => new Set(ids).size === ids.length,
    "Duplicate plugin installation.",
  );
export const sidebarOpenMode = z.enum([
  "preview",
  "current_tab",
  "tab_per_item",
]);
export const diffView = z.enum(["unified", "split"]);
/** What a pointer press outside an open floating tab Dialog does (S-42). */
export const floatingClickOutside = z.enum(["keepOpen", "minimize"]);
export type FloatingClickOutside = z.infer<typeof floatingClickOutside>;
export type DiffView = z.infer<typeof diffView>;
export const role = z.enum(["owner", "admin", "member"]);
export const member = z.object({
  id: z.string(),
  email: z.email(),
  name: z.string(),
  role,
  active: z.boolean(),
  avatar: z.string().nullable().optional(),
});
export const workspace = z.object({ id: z.string(), name: z.string() });
export const identity = z.object({ member, workspace });
export const invitation = z.object({
  id: z.string(),
  email: z.email(),
  role: inviteRole,
  expiresAt: z.iso.datetime(),
  status: z.enum(["pending", "accepted", "revoked", "expired"]),
  link: z.string().nullable(),
});
export const device = {
  deviceName: z.string().trim().max(100).optional(),
  client: z.enum(["web", "desktop"]).optional(),
};
const ok = z.object({ ok: z.literal(true) });
export const releaseVersion = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
export const releaseIdentity = z.object({
  version: releaseVersion,
  build: z.string().regex(/^[0-9a-f]{12}$/),
});
export const serverPluginCapability = z.object({
  available: z.boolean(),
  reason: z.string().nullable().default(null),
});
const networkSettings = z.object({
  status: z.literal("running"),
  lanEnabled: z.boolean(),
  lanNameOrigin: z.string().nullable(),
  lanIpOrigins: z.array(z.string()),
  publicAddress: z.string().nullable(),
  shareOrigin: z.string().nullable(),
  lanAccess: z.boolean().optional(),
});
export const accountCommands = {
  getNetworkSettings: defineCommand({
    name: "server.getNetworkSettings",
    description: "Read the host Mac's sharing settings",
    input: empty,
    output: networkSettings,
  }),
  setPublicAddress: defineCommand({
    name: "server.setPublicAddress",
    description: "Verify or apply the host Mac's public address",
    input: z.object({
      address: z.string().max(2048).nullable(),
      mode: z.enum(["check", "apply"]),
    }),
    output: networkSettings,
  }),
  setLanAccess: defineCommand({
    name: "server.setLanAccess",
    description:
      "Allow or block connections to the host Mac from the local network",
    input: z.object({ enabled: z.boolean() }),
    output: networkSettings,
  }),
  getInfo: defineCommand({
    name: "server.getInfo",
    description: "Get workspace setup status",
    input: z.object({ includeShareOrigin: z.boolean().optional() }),
    output: z.object({
      shareOrigin: z.string().nullable().optional(),
      setupRequired: z.boolean(),
      setup_state: z.enum(["owner_required", "model_required", "ready"]),
      workspaceModelRequired: z.boolean(),
      setupCodeRequired: z.boolean(),
      version: z.union([releaseVersion, z.literal("0.1")]),
      build: releaseIdentity.shape.build.nullable().default(null),
      minClientVersion: releaseVersion.default("0.1.0"),
      emailEnabled: z.boolean(),
      workspace: workspace.nullable(),
      serverPlugins: serverPluginCapability.optional(),
    }),
  }),
  createOwner: defineCommand({
    name: "setup.createOwner",
    description: "Initialize the workspace and sign in its owner",
    input: z.object({
      ...device,
      workspaceName: name,
      name,
      email,
      password,
      setupCode: z.string().optional(),
    }),
    output: identity,
  }),
  signIn: defineCommand({
    name: "auth.signIn",
    description: "Sign in with email and password",
    input: z.object({ ...device, email, password: z.string().max(128) }),
    output: identity,
  }),
  signOut: defineCommand({
    name: "auth.signOut",
    description: "Sign out this session",
    input: empty,
    output: ok,
  }),
  getSession: defineCommand({
    name: "me.get",
    description: "Get the current member and workspace",
    input: empty.extend({
      includeReadStamp: z.literal(true).optional(),
      includeDiscussionScope: z.literal(true).optional(),
    }),
    output: identity.extend({
      initialReadStamp: z.string().length(43).optional(),
      supportsDiscussionScope: z.literal(true).optional(),
      preferences: z.object({
        navigation: z.record(z.string(), z.string()),
        floatingClickOutside: floatingClickOutside.default("keepOpen"),
        sidebarOpenMode: sidebarOpenMode.default("preview"),
        diffView: diffView.default("unified"),
        pinnedPlugins: pinnedPlugins.default([]),
      }),
    }),
    agentReadable: true,
  }),
  listMembers: defineCommand({
    name: "member.list",
    description: "List workspace members",
    input: z.object({
      includeDeactivated: z.boolean().optional(),
      status: z.enum(["active", "deactivated", "all"]).optional(),
    }),
    output: z.object({
      members: z.array(
        member.extend({ needsOwnerTransfer: z.literal(true).optional() }),
      ),
    }),
    agentReadable: true,
  }),
  createInvite: defineCommand({
    name: "invitation.create",
    description: "Invite a member to this workspace",
    input: z.object({
      email,
      role: inviteRole.default("member"),
      request_id: z.uuid().optional(),
    }),
    output: invitation.extend({
      emailStatus: z.enum(["disabled", "sent", "failed"]).default("disabled"),
      emailSent: z.boolean().default(false),
    }),
  }),
  listInvites: defineCommand({
    name: "invitation.list",
    description: "List recent workspace invitations",
    input: empty,
    output: z.object({
      invites: z.array(invitation.extend({ inviterName: z.string() })),
    }),
  }),
  revokeInvite: defineCommand({
    name: "invitation.revoke",
    description: "Revoke a pending invitation",
    input: z.object({ id: z.string() }),
    output: ok,
  }),
  getInvite: defineCommand({
    name: "invitation.get",
    description: "Inspect an invitation link",
    input: z.object({ token: z.string().min(1) }),
    output: invitation
      .omit({ link: true })
      .extend({ workspaceName: z.string(), inviterName: z.string() }),
  }),
  acceptInvite: defineCommand({
    name: "invitation.accept",
    description: "Accept an invitation and sign in",
    input: z.object({ ...device, token: z.string().min(1), name, password }),
    output: identity,
  }),
};
