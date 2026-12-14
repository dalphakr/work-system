import type { accountCommands } from "@work-system/protocol/account";
import type { settingsCommands } from "@work-system/protocol/account-settings";
import type { conversationCommands } from "@work-system/protocol/conversations";
import type {
  dataChange,
  dataPullCommands,
} from "@work-system/protocol/data-pulls";
import type { recordDeviceChanges } from "@work-system/protocol/device-data";
import type { issueCommands } from "@work-system/protocol/projects";
import type { rdbCommands } from "@work-system/protocol/rdb";
import type { tableCommands } from "@work-system/protocol/rdb-structure";
import type { insertRow } from "@work-system/protocol/row-edits";
import type { createTable } from "@work-system/protocol/table-create";
import type { z } from "zod";
import type { openDatabase } from "../../../packages/db/src/connection";

type HttpAccount = {
  id: string;
  state: { headers: Headers };
};
type FixtureAccount = HttpAccount & {
  signInAgain(origin: string): Promise<HttpAccount>;
  signInDesktop(host: {
    login(
      name: string,
      input: { email: string; password: string },
    ): Promise<string>;
  }): Promise<string>;
};
type FixtureDevice = {
  discovery: { baseUrl: string; token: string };
  disconnect(): Promise<void>;
  reconnect(): Promise<void>;
  insert(table: string, values: Record<string, string | null>): Promise<void>;
  recordCalculated(
    changes: z.input<typeof recordDeviceChanges>["changes"],
  ): Promise<unknown>;
  seedStructure(create?: "schema" | "table"): Promise<void>;
  updateLabel(label: string | null, id?: string): Promise<void>;
  uploadNewPull(
    body: string,
  ): Promise<{ requestId: string; dataVersion: number }>;
  restart(): Promise<void>;
  stageCustomerDeals(): Promise<void>;
  list(branch?: string): Promise<{
    changes: z.output<typeof dataChange>[];
    hash: string;
    pendingApplies?: { requestId: string; targetIds: string[] }[];
  }>;
};
type InsertFixture = {
  a: FixtureAccount;
  b: FixtureAccount;
  db: Awaited<ReturnType<typeof openDatabase>>["db"];
  rdb: string;
  branch: string;
  origin: string;
  channelId: string;
  dropNextMoveCheck(): void;
  loseNextApplyReply(): void;
  dropNextApplyBeforeCommit(): void;
  applyAttempts(): number;
  setRequireReview(value: boolean): Promise<void>;
  seedReaderAdmin(): Promise<void>;
  setDatabasePrivate(value: boolean): Promise<void>;
  prepareRowTracking(table: string): Promise<void>;
  seedHistoryWithUnkeptData(): Promise<void>;
  addOriginalLabel(label: string): Promise<void>;
  createOriginalConflictTable(name: string): Promise<void>;
  dropOriginalConflictTable(name: string): Promise<void>;
  replaceOriginalLabel(label: string, id?: number): Promise<void>;
  restoreReader(): Promise<unknown>;
  revokeReader(): Promise<void>;
  addProjectMember(name: string): Promise<FixtureAccount>;
  createDevice(account: FixtureAccount, branch: string): Promise<FixtureDevice>;
  author: FixtureDevice;
  reader: FixtureDevice;
  invoke(
    account: HttpAccount,
    command: "me.get",
    input: z.input<typeof accountCommands.getSession.input>,
  ): Promise<z.output<typeof accountCommands.getSession.output>>;
  invoke(
    account: HttpAccount,
    command: "rdb.get",
    input: z.input<typeof rdbCommands.get.input>,
  ): Promise<z.output<typeof rdbCommands.get.output>>;
  invoke(
    account: HttpAccount,
    command: "rdb.refreshStructure",
    input: z.input<typeof rdbCommands.refreshStructure.input>,
  ): Promise<z.output<typeof rdbCommands.refreshStructure.output>>;
  invoke(
    account: HttpAccount,
    command: "workspace.update",
    input: z.input<typeof settingsCommands.rename.input>,
  ): Promise<z.output<typeof settingsCommands.rename.output>>;
  invoke(
    account: FixtureAccount,
    command: "projects.issue.create",
    input: z.input<typeof issueCommands.create.input>,
  ): Promise<z.output<typeof issueCommands.create.output>>;
  invoke(
    account: FixtureAccount,
    command: "projects.issue.remove",
    input: { threadId: string },
  ): Promise<{ ok: boolean }>;
  invoke(
    account: FixtureAccount,
    command: "dataDiff.get",
    input: z.input<typeof dataPullCommands.diff.input>,
  ): Promise<z.output<typeof dataPullCommands.diff.output>>;
  invoke(
    account: FixtureAccount,
    command: "thread.create",
    input: z.input<typeof conversationCommands.createThread.input>,
  ): Promise<z.output<typeof conversationCommands.createThread.output>>;
  invoke(
    account: FixtureAccount,
    command: "pullRequest.merge",
    input: z.input<typeof dataPullCommands.merge.input>,
  ): Promise<z.output<typeof dataPullCommands.merge.output>>;
  invoke(
    account: FixtureAccount,
    command: "rdb.update",
    input: z.input<typeof rdbCommands.update.input>,
  ): Promise<z.output<typeof rdbCommands.update.output>>;
  invoke(
    account: FixtureAccount,
    command: "rdb.leave" | "rdb.join",
    input: z.input<typeof rdbCommands.leave.input>,
  ): Promise<z.output<typeof rdbCommands.leave.output>>;
  invoke(
    account: FixtureAccount,
    command: "table.rows",
    input: z.input<typeof tableCommands.rows.input>,
  ): Promise<z.output<typeof tableCommands.rows.output>>;
  invoke(
    account: FixtureAccount,
    command: "row.insert",
    input: z.input<typeof insertRow.input>,
  ): Promise<z.output<typeof insertRow.output>>;
  invoke(
    account: FixtureAccount,
    command: "table.create",
    input: z.input<typeof createTable.input>,
  ): Promise<z.output<typeof createTable.output>>;
  invoke(
    account: FixtureAccount,
    command: "table.list",
    input: z.input<typeof tableCommands.list.input>,
  ): Promise<z.output<typeof tableCommands.list.output>>;
};

export function withInsertFixture(
  exercise: (fixture: InsertFixture) => Promise<void>,
  options?: {
    gitAccess?: boolean;
    readerIsMember?: boolean;
    original?: boolean;
    liveEvents?: boolean;
    identityAlways?: boolean;
  },
): Promise<void>;
