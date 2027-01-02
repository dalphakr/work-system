import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { pgTable, text } from "drizzle-orm/pg-core";
import { openDatabase } from "../src/connection.ts";
import { verifyMigrationsMatchSchema } from "../src/migrate.ts";
import * as schema from "../src/schema/index.ts";
import * as legacySchema from "../src/schema/legacy-baseline.ts";
import { projects } from "../src/schema/projects.ts";

const repoMigrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

async function serverUrl(db, dir) {
  const [server] = await db.execute(sql`select inet_server_port() as port`);
  const password = await readFile(join(dir, "postgres.secret"), "utf8");
  return `postgres://work_system:${password}@127.0.0.1:${server.port}/postgres`;
}

const pluginScopeId = "20261202T1130_plugin_sql_scope";
const dataUploadId = "20261202T1135_data_pull_uploads";
const reviewEligibilityId = "20261202T1150_data_review_eligibility";
const historyWitnessId = "20261202T1230_history_insert_witnesses";
const pullApplyId = "20261202T1600_pull_rdb_apply";
const threadLifetimeId = "20261202T1645_thread_reference_lifetime";
const entitiesId = "20261202T1630_entities";
const manualLinksId = "20261202T1715_entity_manual_links";
const cloudAgentsId = "20261202T1730_cloud_agents";
const cloudAgentConversationsId = "20261202T1745_cloud_agent_conversations";
const cloudAgentAliasId = "20261202T1750_cloud_agent_active_alias";
const cloudAgentActionsId = "20261202T1800_cloud_agent_actions";
const cloudAgentRequestsId = "20261202T1815_cloud_agent_requests";
const widerWitnessId = "20261202T1845_wider_row_witnesses";
const dataHistoryAgentId = "20261202T1855_data_history_cloud_agent";
const requestKindsId = "20261202T1915_cloud_agent_request_kinds";
const homeDataPullReviewsId = "20261206T1900_home_data_pull_reviews";
const modelLimitsId = "20261207T0545_model_limits";
const externalRdbChannelsId = "20261207T0530_external_rdb_channels";
const dmNotificationLevelAllId = "20261207T0700_dm_notification_level_all";
const channelReadCursorId = "20261207T0705_channel_read_cursor";
const privateTitleId = "20261207T1220_private_pull_title";
const threadPrecedingId = "20261207T1400_thread_context_preceding";
const githubInstallationsId = "20261207T1500_github_installations";
const pullSummaryDataVersionId = "20261207T1740_pull_summary_data_version";
const remainingAccessId = "20261207T1730_repository_remaining_access";
const threadBodyEditedId = "20261207T1600_thread_body_edited_at";
const dataChannelsDirectoryId = "20261207T1800_data_channels_directory";
const cloudAgentOAuthId = "20261207T1840_cloud_agent_oauth";
const cloudAgentEventsId = "20261207T1845_cloud_agent_events";
const publicationId = "20261212T1300_private_pull_publication";
const transcriptPostsId = "20261231T0400_transcript_posts";
const projectCloudAgentsId = "20270103T0100_project_cloud_agents";
const agentFollowUpsId = "20270103T0110_cloud_agent_follow_ups";
const transcriptConsentId = "20261231T1400_transcription_model_consent";
const mobilePushId = "20261230T0120_mobile_push";
const agentContextAccessId = "20261228T0640_agent_context_access";
const contextMemoryId = "20261228T0630_context_memory";
const deletedAttachmentsId = "20261213T1345_deleted_attachments";
const externalReviewReadersId = "20261208T2247_external_review_readers";
const channelRefreshId = "20261207T1430_channel_context_refresh";
const privateReviewDataPullsId = "20261207T1750_private_review_data_pulls";
const dataPullActivityId = "20261207T1200_data_pull_state_activity";
const privateTargetsId = "20261207T1100_private_pull_data_targets";
const repositoryInvitationId = "20261207T0720_repository_invitation_url";
const channelReadsSeparationId = "20261207T0710_channel_reads_separation";
const recordingAgentsId = "20261202T1930_data_recording_agents";
const revokedNotificationsCleanupId =
  "20261206T1800_cleanup_revoked_notifications";
const inviteRequestId = "20261206T1815_cloud_agent_invite_request";
const projectDeleteRequestId =
  "20261206T1830_cloud_agent_project_delete_request";
const dataReviewDiscussionsId = "20261202T1700_data_review_discussions";
const pullDescriptionDataId = "20261202T1615_pull_description_data";
const rosterId = "20261202T1530_external_rdb_members";
const healthId = "20261202T1515_external_rdb_health";
const externalRdbId = "20261202T1500_external_rdb";
const timestampWitnessId = "20261202T1440_timestamp_row_witnesses";
const mixedReviewId = "20261202T1425_mixed_review_head";
const dataReviewCommentsId = "20261202T1430_data_review_comments";
const registrationDeviceId = "20261202T1415_session_registration_device";
const metricChannelsId = "20261202T1400_metric_view_channels";
const metricViewsId = "20261202T1345_metric_views";
const mentionReplyId = "20261202T1330_agent_mention_replies";
const anchorPrivilegesId = "20261202T1315_anchor_reference_privileges";
const tableIdentityId = "20261202T1300_table_channel_identity";
const dataDisplayId = "20261202T1245_data_channel_display";
const resolutionId = "20261202T1215_data_pull_resolutions";
const directApplyId = "20261202T1200_data_apply_requests";
const tableCommentsId = "20261202T1145_table_channel_comments";
const issuePullViewsId = "20261202T1115_issue_pull_views";
const threadsViewId = "20261202T1100_threads_view";
const rowWitnessId = "20261202T1030_original_row_witnesses";
const githubAddressId = "20261202T0845_github_address_confirmation";
const dataPullId = "20261202T1000_data_only_pulls";
const structureCacheId = "20261202T0830_builtin_rdb_structure_cache";
const channelsViewMigrationId = "20261202T0815_channels_view";
const projectViewsMigrationId = "20261202T0800_project_views";
const builtinRdbMigrationId = "20261202T0745_builtin_rdb_access";
const membersViewMigrationId = "20261202T0700_members_view";
const anchorsMigrationId = "20261202T0606_reference_anchors";
const internalSchemaMigrationId = "20261202T0345_internal_product_schema";

function toLegacyPublicSnapshot(internalSnapshot) {
  const legacy = structuredClone(internalSnapshot);
  legacy.schemas = {};
  legacy.tables = {};
  for (const [, orig] of Object.entries(internalSnapshot.tables)) {
    const table = structuredClone(orig);
    table.schema = "";
    for (const fk of Object.values(table.foreignKeys ?? {})) {
      if (fk.schemaTo === "work_system_internal") delete fk.schemaTo;
    }
    const qualifiedRef = `"work_system_internal"."${table.name}".`;
    const unqualifiedRef = `"${table.name}".`;
    for (const idx of Object.values(table.indexes ?? {})) {
      if (idx.where)
        idx.where = idx.where.replaceAll(qualifiedRef, unqualifiedRef);
    }
    for (const chk of Object.values(table.checkConstraints ?? {})) {
      if (chk.value)
        chk.value = chk.value.replaceAll(qualifiedRef, unqualifiedRef);
    }
    legacy.tables[`public.${table.name}`] = table;
  }
  return legacy;
}

test("empty database runs all migrations and places product tables in work_system_internal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forward migrate empty "));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  host = await openDatabase(dir);
  const db = host.db;
  const rows = await db.execute(
    sql`select id, checksum, applied_at, compat from work_system_internal.ws_migrations order by id`,
  );
  const baselineText = await readFile(
    join(repoMigrationsDir, "0000_baseline.sql"),
    "utf8",
  );
  const internalText = await readFile(
    join(repoMigrationsDir, `${internalSchemaMigrationId}.sql`),
    "utf8",
  );
  const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

  assert.equal(rows.length, 81);
  assert.equal(rows[61].id, threadPrecedingId);
  assert.equal(rows[62].id, channelRefreshId);
  assert.equal(rows[63].id, githubInstallationsId);
  assert.equal(rows[64].id, threadBodyEditedId);
  assert.equal(rows[65].id, remainingAccessId);
  assert.equal(rows[66].id, pullSummaryDataVersionId);
  assert.equal(rows[67].id, privateReviewDataPullsId);
  assert.equal(rows[68].id, dataChannelsDirectoryId);
  assert.equal(rows[69].id, cloudAgentOAuthId);
  assert.equal(rows[70].id, cloudAgentEventsId);
  assert.equal(rows[71].id, externalReviewReadersId);
  assert.equal(rows[72].id, publicationId);
  assert.equal(rows[72].compat, "additive");
  assert.equal(rows[73].id, deletedAttachmentsId);
  assert.equal(rows[73].compat, "additive");
  assert.equal(rows[74].id, contextMemoryId);
  assert.equal(rows[74].compat, "additive");
  assert.equal(rows[75].id, agentContextAccessId);
  assert.equal(rows[75].compat, "additive");
  assert.equal(rows[76].id, mobilePushId);
  assert.equal(rows[76].compat, "additive");
  assert.equal(rows[77].id, transcriptPostsId);
  assert.equal(rows[77].compat, "breaking");
  assert.equal(rows[78].id, transcriptConsentId);
  assert.equal(rows[78].compat, "breaking");
  for (const [index, id] of [
    [79, projectCloudAgentsId],
    [80, agentFollowUpsId],
  ]) {
    assert.equal(rows[index].id, id);
    assert.equal(rows[index].compat, "additive");
    assert.equal(
      rows[index].checksum,
      sha(await readFile(join(repoMigrationsDir, `${id}.sql`), "utf8")),
    );
  }
  assert.equal(
    rows[78].checksum,
    sha(
      await readFile(
        join(repoMigrationsDir, `${transcriptConsentId}.sql`),
        "utf8",
      ),
    ),
  );
  assert.equal(
    rows[77].checksum,
    sha(
      await readFile(
        join(repoMigrationsDir, `${transcriptPostsId}.sql`),
        "utf8",
      ),
    ),
  );
  assert.equal(rows[58].id, privateTargetsId);
  assert.equal(rows[59].id, dataPullActivityId);
  assert.equal(rows[60].id, privateTitleId);
  assert.equal(rows[57].id, repositoryInvitationId);
  assert.equal(rows[56].id, channelReadsSeparationId);
  assert.equal(rows[55].id, channelReadCursorId);
  assert.equal(rows[54].id, dmNotificationLevelAllId);
  assert.equal(rows[53].id, modelLimitsId);
  assert.equal(rows[52].id, externalRdbChannelsId);
  assert.equal(rows[51].id, homeDataPullReviewsId);
  assert.equal(rows[50].id, projectDeleteRequestId);
  assert.equal(rows[49].id, inviteRequestId);
  assert.equal(rows[48].id, revokedNotificationsCleanupId);
  assert.equal(rows[47].id, recordingAgentsId);
  assert.equal(rows[46].id, requestKindsId);
  assert.equal(rows[45].id, dataHistoryAgentId);
  assert.equal(rows[44].id, widerWitnessId);
  assert.equal(rows[43].id, cloudAgentRequestsId);
  assert.equal(rows[42].id, cloudAgentActionsId);
  assert.equal(rows[41].id, cloudAgentAliasId);
  assert.equal(rows[40].id, cloudAgentConversationsId);
  assert.equal(rows[39].id, cloudAgentsId);
  assert.equal(rows[38].id, manualLinksId);
  assert.equal(rows[37].id, dataReviewDiscussionsId);
  assert.equal(rows[36].id, threadLifetimeId);
  assert.equal(rows[35].id, entitiesId);
  assert.equal(rows[34].id, pullDescriptionDataId);
  assert.equal(rows[33].id, pullApplyId);
  assert.equal(rows[32].id, rosterId);
  assert.equal(rows[31].id, healthId);
  assert.equal(rows[30].id, externalRdbId);
  assert.equal(rows[29].id, timestampWitnessId);
  assert.equal(rows[27].id, mixedReviewId);
  assert.equal(rows[28].id, dataReviewCommentsId);
  assert.equal(rows[26].id, registrationDeviceId);
  assert.equal(rows[25].id, metricChannelsId);
  assert.equal(rows[24].id, metricViewsId);
  assert.equal(rows[23].id, mentionReplyId);
  assert.equal(rows[22].id, anchorPrivilegesId);
  assert.equal(rows[19].id, historyWitnessId);
  assert.equal(rows[16].id, reviewEligibilityId);
  assert.equal(rows[17].id, directApplyId);
  assert.equal(rows[18].id, resolutionId);
  assert.equal(rows[20].id, dataDisplayId);
  assert.equal(rows[21].id, tableIdentityId);
  assert.equal(rows[15].id, tableCommentsId);
  assert.equal(rows[14].id, dataUploadId);
  assert.equal(rows[13].id, pluginScopeId);
  assert.equal(rows[12].id, issuePullViewsId);
  assert.equal(rows[11].id, threadsViewId);
  assert.equal(rows[10].id, rowWitnessId);
  assert.equal(rows[8].id, githubAddressId);
  assert.equal(rows[9].id, dataPullId);
  assert.equal(rows[7].id, structureCacheId);
  assert.equal(rows[6].id, channelsViewMigrationId);
  assert.equal(rows[5].id, projectViewsMigrationId);
  assert.equal(rows[4].id, builtinRdbMigrationId);
  assert.equal(rows[3].id, membersViewMigrationId);
  assert.equal(rows[2].id, anchorsMigrationId);
  assert.equal(rows[0].id, "0000_baseline");
  assert.equal(rows[0].checksum, sha(baselineText));
  assert.equal(rows[0].compat, "additive");
  assert.ok(rows[0].applied_at);
  assert.equal(rows[1].id, internalSchemaMigrationId);
  assert.equal(rows[1].checksum, sha(internalText));
  assert.equal(rows[1].compat, "breaking");
  assert.ok(rows[1].applied_at);

  const publicTables = (
    await db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
    )
  ).map((row) => row.table_name);
  assert.deepEqual(publicTables, []);

  const internalTables = (
    await db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'work_system_internal' and table_type = 'BASE TABLE' and table_name <> 'ws_migrations' order by 1`,
    )
  ).map((row) => row.table_name);
  assert.equal(internalTables.includes("ws_schema_version"), false);
  assert.deepEqual(
    internalTables.filter((name) => name.startsWith("transcript_")),
    [
      "transcript_batches",
      "transcript_corrections",
      "transcript_personal_grants",
      "transcript_posts",
      "transcript_topics",
      "transcript_turns",
    ],
  );
  assert.equal(
    internalTables.length,
    Object.keys(generateDrizzleJson(schema).tables).filter((t) =>
      t.startsWith("work_system_internal."),
    ).length,
  );

  const triggers = await db.execute(
    sql`select t.tgname, n.nspname as table_schema, fn.nspname as fn_schema, p.proconfig
        from pg_trigger t
        join pg_class c on c.oid = t.tgrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_proc p on p.oid = t.tgfoid
        join pg_namespace fn on fn.oid = p.pronamespace
        where t.tgname = 'ws_side_post_edited' and not t.tgisinternal`,
  );
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].table_schema, "work_system_internal");
  assert.equal(triggers[0].fn_schema, "work_system_internal");
  assert.ok(
    triggers[0].proconfig?.some((entry) =>
      entry.includes("work_system_internal"),
    ),
  );

  // Re-opening is idempotent and preserves applied_at.
  const url = await serverUrl(db, dir);
  const again = await openDatabase(dir, url);
  await again.close();
  const after = await db.execute(
    sql`select id, checksum, applied_at, compat from work_system_internal.ws_migrations order by id`,
  );
  assert.deepEqual(after, rows);
});

test("legacy database without ws_migrations records 0000_baseline only when snapshot diff is zero and migrates to work_system_internal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forward migrate legacy "));
  const baselineOnlyDir = join(dir, "baseline-only");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await mkdir(baselineOnlyDir, { recursive: true });
  await cp(
    join(repoMigrationsDir, "0000_baseline.sql"),
    join(baselineOnlyDir, "0000_baseline.sql"),
  );

  host = await openDatabase(dir, undefined, { migrationsDir: baselineOnlyDir });
  const db = host.db;
  const url = await serverUrl(db, dir);

  // Seed existing data in public.projects to prove baselining + schema relocation preserves rows.
  await db.execute(sql`
    insert into public.projects (id, workspace_id, name, identifier, repository, repository_id, default_branch, visibility)
    values ('legacy-project', 'w1', 'Legacy', 'LEG', 'org/legacy', 'repo-legacy', 'main', 'private')
  `);

  await db.execute(sql`
    insert into public.project_repository_grants (project_id, member_id, login, state, invitation)
    values ('legacy-project', 'a', 'owner', 'granted', null),
           ('legacy-project', 'b', 'invitee', 'pending', 17)
  `);

  // Pre-existing usage has only the registration's scope as evidence.
  // The migration snapshots that audience without altering measured tokens.
  await db.execute(
    sql`insert into public.ws_workspace (name) values ('Legacy models')`,
  );
  await db.execute(
    sql`insert into public.ws_user (id, name, email) values ('legacy-owner', 'Owner', 'owner@example.test')`,
  );
  await db.execute(sql`
    insert into public.ws_model (workspace_id, creator_id, model_id, alias, base_url, secret, key_last_4, scope)
    select w.id, 'legacy-owner', kind, kind, '', '', '', kind
    from public.ws_workspace w cross join (values ('personal'),('workspace')) kinds(kind)
  `);
  await db.execute(sql`
    insert into public.ws_model_usage (ai_model_id,model_id,purpose,member_id,input_tokens,output_tokens)
    select id,model_id,'agent_run','legacy-owner',23,5 from public.ws_model
  `);

  // Convert to a pre-runner legacy state: remove ws_migrations, install ws_schema_version in public.
  await db.execute(sql`drop table work_system_internal.ws_migrations`);
  await db.execute(
    sql`create table public.ws_schema_version (singleton boolean primary key check (singleton), definition jsonb not null, private_prompt_clock_repaired boolean not null default false, web_sessions_ended boolean not null default false)`,
  );
  const matchingSnapshot = toLegacyPublicSnapshot(
    generateDrizzleJson(legacySchema),
  );
  const driftedSnapshot = structuredClone(matchingSnapshot);
  const [optionalColumn] = Object.entries(
    driftedSnapshot.tables["public.projects"].columns,
  )
    .filter(([, column]) => !column.notNull && !column.primaryKey)
    .map(([name]) => name);
  assert.ok(optionalColumn, "projects needs a nullable column for drift test");
  delete driftedSnapshot.tables["public.projects"].columns[optionalColumn];

  const hasMigrationsTable = async () => {
    const [row] = await db.execute(
      sql`select exists (select 1 from information_schema.tables where table_schema = 'work_system_internal' and table_name = 'ws_migrations') as present`,
    );
    return row.present;
  };

  // Diff != 0 must refuse startup and leave ws_migrations uncreated.
  await db.execute(
    sql`insert into public.ws_schema_version (singleton, definition, private_prompt_clock_repaired, web_sessions_ended) values (true, ${JSON.stringify(driftedSnapshot)}::jsonb, true, true)`,
  );
  await assert.rejects(
    openDatabase(dir, url),
    /differs from the installed database|0000_baseline/,
  );
  assert.equal(await hasMigrationsTable(), false);

  // Incomplete legacy repair marker must also refuse startup.
  await db.execute(
    sql`update public.ws_schema_version set definition = ${JSON.stringify(matchingSnapshot)}::jsonb, private_prompt_clock_repaired = false`,
  );
  await assert.rejects(
    openDatabase(dir, url),
    /differs from the installed database|0000_baseline/,
  );
  assert.equal(await hasMigrationsTable(), false);

  // Diff == 0 and flags true records 0000_baseline, moves tables to work_system_internal, and preserves existing rows.
  await db.execute(
    sql`update public.ws_schema_version set private_prompt_clock_repaired = true, web_sessions_ended = true`,
  );
  const migrated = await openDatabase(dir, url);
  await migrated.close();

  const ledger = await db.execute(sql`
    select model_id, personal_owner_id, input_tokens, output_tokens
    from work_system_internal.ws_model_usage order by model_id
  `);
  assert.deepEqual(Array.from(ledger), [
    {
      model_id: "personal",
      personal_owner_id: "legacy-owner",
      input_tokens: 23,
      output_tokens: 5,
    },
    {
      model_id: "workspace",
      personal_owner_id: null,
      input_tokens: 23,
      output_tokens: 5,
    },
  ]);

  assert.equal(await hasMigrationsTable(), true);
  const rows = await db.execute(
    sql`select id, checksum, compat from work_system_internal.ws_migrations order by id`,
  );
  const baselineText = await readFile(
    join(repoMigrationsDir, "0000_baseline.sql"),
    "utf8",
  );
  const internalText = await readFile(
    join(repoMigrationsDir, `${internalSchemaMigrationId}.sql`),
    "utf8",
  );
  const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
  assert.deepEqual(Array.from(rows), [
    {
      id: "0000_baseline",
      checksum: sha(baselineText),
      compat: "additive",
    },
    {
      id: internalSchemaMigrationId,
      checksum: sha(internalText),
      compat: "breaking",
    },
    {
      id: anchorsMigrationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, anchorsMigrationId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: membersViewMigrationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, membersViewMigrationId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: builtinRdbMigrationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, builtinRdbMigrationId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: projectViewsMigrationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, projectViewsMigrationId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: channelsViewMigrationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, channelsViewMigrationId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: structureCacheId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${structureCacheId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: githubAddressId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, githubAddressId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: dataPullId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, dataPullId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: rowWitnessId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, rowWitnessId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: threadsViewId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, threadsViewId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: issuePullViewsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, issuePullViewsId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: pluginScopeId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, pluginScopeId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: dataUploadId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, dataUploadId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: tableCommentsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, tableCommentsId + ".sql"),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    {
      id: reviewEligibilityId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, reviewEligibilityId + ".sql"),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    {
      id: directApplyId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, directApplyId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: resolutionId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, resolutionId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: historyWitnessId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, historyWitnessId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: dataDisplayId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, dataDisplayId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: tableIdentityId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, tableIdentityId + ".sql"),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    {
      id: anchorPrivilegesId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, anchorPrivilegesId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: mentionReplyId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, mentionReplyId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: metricViewsId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, metricViewsId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: metricChannelsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, metricChannelsId + ".sql"),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    {
      id: registrationDeviceId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, registrationDeviceId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: mixedReviewId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, mixedReviewId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: dataReviewCommentsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, dataReviewCommentsId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: timestampWitnessId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, timestampWitnessId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: externalRdbId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, externalRdbId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: healthId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, healthId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: rosterId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, rosterId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: pullApplyId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, pullApplyId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: pullDescriptionDataId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, pullDescriptionDataId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: entitiesId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, entitiesId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: threadLifetimeId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, threadLifetimeId + ".sql"),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: dataReviewDiscussionsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, dataReviewDiscussionsId + ".sql"),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    {
      id: manualLinksId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, manualLinksId + ".sql"), "utf8"),
      ),
      compat: "breaking",
    },
    {
      id: cloudAgentsId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, cloudAgentsId + ".sql"), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: cloudAgentConversationsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${cloudAgentConversationsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: cloudAgentAliasId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${cloudAgentAliasId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: cloudAgentActionsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${cloudAgentActionsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: cloudAgentRequestsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${cloudAgentRequestsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: widerWitnessId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${widerWitnessId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: dataHistoryAgentId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${dataHistoryAgentId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: requestKindsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${requestKindsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: recordingAgentsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${recordingAgentsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: revokedNotificationsCleanupId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${revokedNotificationsCleanupId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: inviteRequestId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${inviteRequestId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: projectDeleteRequestId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${projectDeleteRequestId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: homeDataPullReviewsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${homeDataPullReviewsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: externalRdbChannelsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${externalRdbChannelsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: modelLimitsId,
      checksum: sha(
        await readFile(join(repoMigrationsDir, `${modelLimitsId}.sql`), "utf8"),
      ),
      compat: "additive",
    },
    {
      id: dmNotificationLevelAllId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${dmNotificationLevelAllId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: channelReadCursorId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${channelReadCursorId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: channelReadsSeparationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${channelReadsSeparationId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: repositoryInvitationId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${repositoryInvitationId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: privateTargetsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${privateTargetsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: dataPullActivityId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${dataPullActivityId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: privateTitleId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${privateTitleId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: threadPrecedingId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${threadPrecedingId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: channelRefreshId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${channelRefreshId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: githubInstallationsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${githubInstallationsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: threadBodyEditedId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${threadBodyEditedId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: remainingAccessId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${remainingAccessId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: pullSummaryDataVersionId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${pullSummaryDataVersionId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: privateReviewDataPullsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${privateReviewDataPullsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: dataChannelsDirectoryId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${dataChannelsDirectoryId}.sql`),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    {
      id: cloudAgentOAuthId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${cloudAgentOAuthId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: cloudAgentEventsId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${cloudAgentEventsId}.sql`),
          "utf8",
        ),
      ),
      compat: "additive",
    },
    {
      id: externalReviewReadersId,
      checksum: sha(
        await readFile(
          join(repoMigrationsDir, `${externalReviewReadersId}.sql`),
          "utf8",
        ),
      ),
      compat: "breaking",
    },
    ...(await Promise.all(
      [
        publicationId,
        deletedAttachmentsId,
        contextMemoryId,
        agentContextAccessId,
        mobilePushId,
        transcriptPostsId,
        transcriptConsentId,
        projectCloudAgentsId,
        agentFollowUpsId,
      ].map(async (id) => ({
        id,
        checksum: sha(
          await readFile(join(repoMigrationsDir, `${id}.sql`), "utf8"),
        ),
        compat: [transcriptPostsId, transcriptConsentId].includes(id)
          ? "breaking"
          : "additive",
      })),
    )),
  ]);
  const publicRemaining = await db.execute(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  assert.equal(publicRemaining.length, 0);
  const [savedProject] = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects);
  assert.deepEqual(savedProject, { id: "legacy-project", name: "Legacy" });
  const grants = await db.execute(sql`
    select member_id, invitation_url from work_system_internal.project_repository_grants
    where project_id = 'legacy-project' order by member_id
  `);
  assert.deepEqual(
    [...grants],
    [
      { member_id: "a", invitation_url: null },
      {
        member_id: "b",
        invitation_url: "https://github.com/org/legacy/invitations",
      },
    ],
  );
});

test("transcription upgrade preserves historical posts without granting paid access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "transcription-upgrade-"));
  const older = join(dir, "previous");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  await cp(repoMigrationsDir, older, {
    recursive: true,
    filter: (src) =>
      !src.endsWith(".sql") || basename(src) <= `${transcriptPostsId}.sql`,
  });
  host = await openDatabase(dir, undefined, { migrationsDir: older });
  const pg = host.db.$client;
  await pg`insert into work_system_internal.channels (id,workspace_id,type,name,creator_id)
    values ('channel','workspace','workspace','Planning','owner')`;
  await pg`insert into work_system_internal.threads (id,channel_id,root_id,path,author_id,body,is_private)
    select id,'channel',id,'{}','owner','Meeting',true from (values ('ready'),('organizing')) t(id)`;
  await pg`insert into work_system_internal.transcript_posts
    (root_id,is_private,source,status,duration_ms,model_scope,ai_model_id,model_id,allow_private)
    select id,true,'room',id,5000,'workspace',uuidv7(),'chosen',true from work_system_internal.threads`;
  await host.close();
  host = await openDatabase(dir);
  const saved = await host.db
    .$client`select root_id,status,model_id,allow_private,selection_key,confirmed_cost
    from work_system_internal.transcript_posts order by root_id`;
  assert.deepEqual(
    [...saved],
    ["organizing", "ready"].map((id) => ({
      root_id: id,
      status: id,
      model_id: "chosen",
      allow_private: true,
      selection_key: null,
      confirmed_cost: false,
    })),
  );
  const upgraded = host.db.$client;
  await upgraded`insert into work_system_internal.threads (id,channel_id,root_id,path,author_id,body,is_private)
    values ('selecting','channel','selecting','{}','owner','Meeting',true)`;
  await upgraded`insert into work_system_internal.transcript_posts (root_id,is_private,source,status,duration_ms)
    values ('selecting',true,'room','selecting',5000)`;
  await assert.rejects(
    upgraded`update work_system_internal.transcript_posts set status='organizing' where root_id='selecting'`,
    { code: "23514" },
  );
  await assert.rejects(
    upgraded`update work_system_internal.transcript_posts set confirmed_cost=true where root_id='selecting'`,
    { code: "23514" },
  );
  await assert.rejects(
    upgraded`update work_system_internal.transcript_posts set model_scope='workspace' where root_id='selecting'`,
    { code: "23514" },
  );
  await upgraded`update work_system_internal.transcript_posts set status='failed' where root_id='selecting'`;
  const url = await serverUrl(host.db, dir);
  for (const migrate of [true, false])
    await assert.rejects(
      openDatabase(dir, url, { migrationsDir: older, migrate }),
      new RegExp(`incompatible migration ${transcriptConsentId}`),
    );
});

test("1425 refuses an older server before it can sync or merge a mixed pull", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "mixed-pull-upgrade-"));
  const older = join(dir, "old-release");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  await cp(repoMigrationsDir, older, { recursive: true });
  for (const id of [
    mixedReviewId,
    dataReviewCommentsId,
    timestampWitnessId,
    externalRdbId,
    healthId,
    rosterId,
    pullApplyId,
    pullDescriptionDataId,
    entitiesId,
    threadLifetimeId,
    dataReviewDiscussionsId,
    manualLinksId,
    cloudAgentsId,
    projectCloudAgentsId,
    cloudAgentConversationsId,
    cloudAgentAliasId,
    cloudAgentActionsId,
    cloudAgentRequestsId,
    widerWitnessId,
    dataHistoryAgentId,
    requestKindsId,
    recordingAgentsId,
    revokedNotificationsCleanupId,
    inviteRequestId,
    projectDeleteRequestId,
    homeDataPullReviewsId,
    externalRdbChannelsId,
    modelLimitsId,
    dmNotificationLevelAllId,
    channelReadCursorId,
    channelReadsSeparationId,
    repositoryInvitationId,
    privateTargetsId,
    dataPullActivityId,
    privateTitleId,
    threadPrecedingId,
    channelRefreshId,
    githubInstallationsId,
    threadBodyEditedId,
    remainingAccessId,
    pullSummaryDataVersionId,
    privateReviewDataPullsId,
    dataChannelsDirectoryId,
    cloudAgentOAuthId,
    cloudAgentEventsId,
    externalReviewReadersId,
  ])
    await rm(join(older, id + ".sql"));
  host = await openDatabase(dir, undefined, { migrationsDir: older });
  await host.close();
  host = await openDatabase(dir);
  const url = await serverUrl(host.db, dir);
  for (const migrate of [true, false])
    await assert.rejects(
      openDatabase(dir, url, { migrationsDir: older, migrate }),
      new RegExp(`incompatible migration ${mixedReviewId}`),
    );
  const [column] =
    await host.db.execute(sql`select data_type from information_schema.columns
    where table_schema='work_system_internal' and table_name='data_pull_review' and column_name='head_sha'`);
  assert.equal(column?.data_type, "text");
});

test("1400 prevents servers without Metric View channel visibility from opening the database", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "metric channels upgrade "));
  const older = join(dir, "1345");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  await cp(repoMigrationsDir, older, { recursive: true });
  await rm(join(older, mixedReviewId + ".sql"));
  await rm(join(older, dataReviewCommentsId + ".sql"));
  await rm(join(older, pullApplyId + ".sql"));
  await rm(join(older, pullDescriptionDataId + ".sql"));
  await rm(join(older, threadLifetimeId + ".sql"));
  await rm(join(older, entitiesId + ".sql"));
  await rm(join(older, manualLinksId + ".sql"));
  await rm(join(older, cloudAgentsId + ".sql"));
  await rm(join(older, `${projectCloudAgentsId}.sql`));
  await rm(join(older, cloudAgentConversationsId + ".sql"));
  await rm(join(older, cloudAgentAliasId + ".sql"));
  await rm(join(older, cloudAgentActionsId + ".sql"));
  await rm(join(older, cloudAgentRequestsId + ".sql"));
  await rm(join(older, widerWitnessId + ".sql"));
  await rm(join(older, dataHistoryAgentId + ".sql"));
  await rm(join(older, requestKindsId + ".sql"));
  await rm(join(older, recordingAgentsId + ".sql"));
  await rm(join(older, revokedNotificationsCleanupId + ".sql"));
  await rm(join(older, inviteRequestId + ".sql"));
  await rm(join(older, projectDeleteRequestId + ".sql"));
  await rm(join(older, dataReviewDiscussionsId + ".sql"));
  await rm(join(older, rosterId + ".sql"));
  await rm(join(older, healthId + ".sql"));
  await rm(join(older, externalRdbId + ".sql"));
  await rm(join(older, externalRdbChannelsId + ".sql"));
  await rm(join(older, dataChannelsDirectoryId + ".sql"));
  await rm(join(older, cloudAgentOAuthId + ".sql"));
  await rm(join(older, cloudAgentEventsId + ".sql"));
  await rm(join(older, externalReviewReadersId + ".sql"));
  await rm(join(older, modelLimitsId + ".sql"));
  await rm(join(older, timestampWitnessId + ".sql"));
  await rm(join(older, registrationDeviceId + ".sql"));
  await rm(join(older, metricChannelsId + ".sql"));
  host = await openDatabase(dir, undefined, { migrationsDir: older });
  const url = await serverUrl(host.db, dir);
  const upgraded = await openDatabase(dir, url);
  try {
    const [row] = await upgraded.db.execute(sql`
      select data_type from information_schema.columns
      where table_schema = 'work_system_internal' and table_name = 'channels'
      and column_name = 'metric_view_id'
    `);
    assert.equal(row.data_type, "uuid");
    for (const migrate of [true, false]) {
      await assert.rejects(
        openDatabase(dir, url, { migrationsDir: older, migrate }),
        new RegExp(`incompatible migration ${metricChannelsId}`),
      );
    }
  } finally {
    await upgraded.close();
  }
});

test("1245 preserves published table IDs on upgrade and refuses a pre-hierarchy server", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "data-channel-upgrade-"));
  const older = join(dir, "older");
  // Keep this historical fixture fixed as new migrations are added.
  await cp(repoMigrationsDir, older, {
    recursive: true,
    filter: (path) => !path.endsWith(".sql") || basename(path) < dataDisplayId,
  });
  const host = await openDatabase(dir, undefined, { migrationsDir: older });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = await serverUrl(host.db, dir);
  const pg = host.db.$client;
  const workspace = "00000000-0000-4000-8000-000000000001";
  const name = 'Mixed."표"';
  await pg`insert into work_system_internal.channels(id,workspace_id,type,name,creator_id) values ('old-table',${workspace},'table','Mixed.items','writer')`;
  await pg`insert into work_system_internal.table_channels values ('old-table',${workspace},${name},'items')`;
  for (const [id, privatePost] of [
    ["old-root", false],
    ["old-draft", true],
  ]) {
    await pg`insert into work_system_internal.threads(id,root_id,path,channel_id,body,is_private,published_at,author_id) values (${id},${id},'{}','old-table','text',${privatePost},now(),'writer')`;
  }
  const [before] =
    await pg`select id from work_system_internal.ws_migrations order by id desc limit 1`;
  assert.equal(before.id, historyWitnessId);
  // Work from exact publication times, including a single publish of four
  // replies after eight independent ones. That closed batch has twelve.
  const rootTime = "2026-11-01T00:00:00Z";
  await pg`update work_system_internal.threads set published_at=${rootTime} where id='old-root'`;
  const add = (id, seconds, removed = null, privatePost = false) => pg`
    insert into work_system_internal.threads
      (id,root_id,parent_thread_id,path,channel_id,body,is_private,published_at,deleted_at,author_id)
    values (${id},'old-root','old-root','{old-root}','old-table','reply',${privatePost},
      ${rootTime}::timestamptz + ${seconds}::int * interval '1 second',
      ${rootTime}::timestamptz + ${removed}::int * interval '1 second','writer')`;
  await add("published-with-root", 0);
  for (let i = 1; i <= 8; i++) await add("early-" + i, i, i === 1 ? 11 : null);
  for (let i = 1; i <= 4; i++) await add("bundle-" + i, 10);
  await add("discard-before-threshold", 12, 14);
  await add("still-private", null, null, true);
  for (let i = 1; i <= 9; i++) await add("pending-" + i, 15 + i);
  const upgraded = await openDatabase(dir, url, {
    migrationsDir: repoMigrationsDir,
  });
  await upgraded.close();
  const pending =
    await pg`select reply_id from work_system_internal.channel_event_replies
    where thread_id='old-root' and not counted order by reply_id`;
  assert.deepEqual(
    pending.map((r) => r.reply_id),
    Array.from({ length: 9 }, (_, i) => "pending-" + (i + 1)),
  );
  const schemaId =
    "ds-" +
    createHash("sha256")
      .update(JSON.stringify([workspace, name]))
      .digest("hex");
  const events =
    await pg`select channel_id,source_channel_id,thread_id from work_system_internal.channel_events`;
  assert.deepEqual(
    events.map((e) => e.channel_id).sort(),
    ["dr-" + workspace, schemaId].sort(),
  );
  assert.ok(
    events.every(
      (e) => e.thread_id === "old-root" && e.source_channel_id === "old-table",
    ),
  );
  for (const migrate of [true, false])
    await assert.rejects(
      openDatabase(dir, url, { migrationsDir: older, migrate }),
      /incompatible|breaking|schema differs/i,
    );
});

test("1300 seeds existing channel OIDs from the last snapshot and live names without merging discussions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-identity-"));
  const older = join(dir, "1245");
  await cp(repoMigrationsDir, older, { recursive: true });
  await rm(join(older, tableIdentityId + ".sql"));
  await rm(join(older, anchorPrivilegesId + ".sql"));
  await rm(join(older, mentionReplyId + ".sql"));
  await rm(join(older, `${agentFollowUpsId}.sql`));
  await rm(join(older, `${transcriptConsentId}.sql`));
  await rm(join(older, `${transcriptPostsId}.sql`));
  await rm(join(older, `${mobilePushId}.sql`));
  await rm(join(older, `${agentContextAccessId}.sql`));
  await rm(join(older, `${contextMemoryId}.sql`));
  await rm(join(older, mixedReviewId + ".sql"));
  await rm(join(older, dataReviewCommentsId + ".sql"));
  await rm(join(older, pullApplyId + ".sql"));
  await rm(join(older, pullDescriptionDataId + ".sql"));
  await rm(join(older, threadLifetimeId + ".sql"));
  await rm(join(older, entitiesId + ".sql"));
  await rm(join(older, manualLinksId + ".sql"));
  await rm(join(older, cloudAgentsId + ".sql"));
  await rm(join(older, `${projectCloudAgentsId}.sql`));
  await rm(join(older, cloudAgentConversationsId + ".sql"));
  await rm(join(older, cloudAgentAliasId + ".sql"));
  await rm(join(older, cloudAgentActionsId + ".sql"));
  await rm(join(older, cloudAgentRequestsId + ".sql"));
  await rm(join(older, widerWitnessId + ".sql"));
  await rm(join(older, dataHistoryAgentId + ".sql"));
  await rm(join(older, requestKindsId + ".sql"));
  await rm(join(older, recordingAgentsId + ".sql"));
  await rm(join(older, revokedNotificationsCleanupId + ".sql"));
  await rm(join(older, inviteRequestId + ".sql"));
  await rm(join(older, projectDeleteRequestId + ".sql"));
  await rm(join(older, dataReviewDiscussionsId + ".sql"));
  await rm(join(older, rosterId + ".sql"));
  await rm(join(older, healthId + ".sql"));
  await rm(join(older, externalRdbId + ".sql"));
  await rm(join(older, externalRdbChannelsId + ".sql"));
  await rm(join(older, dataChannelsDirectoryId + ".sql"));
  await rm(join(older, cloudAgentOAuthId + ".sql"));
  await rm(join(older, cloudAgentEventsId + ".sql"));
  await rm(join(older, externalReviewReadersId + ".sql"));
  await rm(join(older, modelLimitsId + ".sql"));
  await rm(join(older, timestampWitnessId + ".sql"));
  await rm(join(older, registrationDeviceId + ".sql"));
  await rm(join(older, metricChannelsId + ".sql"));
  await rm(join(older, metricViewsId + ".sql"));
  const host = await openDatabase(dir, undefined, { migrationsDir: older });
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = await serverUrl(host.db, dir),
    pg = host.db.$client;
  const [{ id: ws }] =
    await pg`insert into work_system_internal.ws_workspace(name) values('Data') returning id`;
  await pg`create table public.live_name(id int)`;
  await pg`create table public.moved(id int)`;
  const [{ live, moved }] =
    await pg`select 'public.live_name'::regclass::oid::int as live,'public.moved'::regclass::oid::int as moved`;
  const snapshot = [
    {
      name: "public",
      tables: [
        { name: "old_name", oid: moved },
        { name: "occupied_source", oid: live },
      ],
    },
  ];
  await pg`insert into work_system_internal.builtin_rdb_structure_cache(workspace_id,schemas,fingerprint,sql_setup_required,fetched_at)
     values(${ws},${JSON.stringify(snapshot)}::jsonb,'fixture',true,now())`;
  for (const name of ["live_name", "old_name", "occupied_source", "dropped"]) {
    await pg`insert into work_system_internal.channels(id,workspace_id,type,name,creator_id) values(${name},${ws},'table',${name},'author')`;
    await pg`insert into work_system_internal.table_channels(channel_id,workspace_id,schema_name,table_name) values(${name},${ws},'public',${name})`;
  }
  const upgraded = await openDatabase(dir, url);
  await upgraded.close();
  const rows =
    await pg`select channel_id,last_known_oid::int as oid from work_system_internal.table_channels`;
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.channel_id, r.oid])), {
    live_name: live,
    old_name: moved,
    occupied_source: null,
    dropped: null,
  });
  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: older }),
    /incompatible|breaking/i,
  );
});

test("1630 to 1645 to 1700 keeps ordered data review comments and requires stopped backup rollback", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "review-upgrade-"));
  const baseline = {
    migrationsDir: join(dir, "1630"),
    release: "a".repeat(40),
  };
  const intermediate = {
    migrationsDir: join(dir, "1645"),
    release: "b".repeat(40),
  };
  const updated = { migrationsDir: join(dir, "1700"), release: "c".repeat(40) };
  const live = join(dir, "live");
  const backups = [join(dir, "backup-1630"), join(dir, "backup-1645")];
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  // Keep this historical fixture fixed as new migrations are added.
  await cp(repoMigrationsDir, updated.migrationsDir, {
    recursive: true,
    filter: (path) => !path.endsWith(".sql") || basename(path) < manualLinksId,
  });
  await cp(updated.migrationsDir, intermediate.migrationsDir, {
    recursive: true,
  });
  await rm(join(intermediate.migrationsDir, `${dataReviewDiscussionsId}.sql`));
  await cp(intermediate.migrationsDir, baseline.migrationsDir, {
    recursive: true,
  });
  await rm(join(baseline.migrationsDir, `${threadLifetimeId}.sql`));
  host = await openDatabase(live, undefined, baseline);
  const applied = async () =>
    (
      await host.db.$client`select id from work_system_internal.ws_migrations
    where id >= ${entitiesId} order by applied_at, id`
    ).map((row) => row.id);
  assert.deepEqual(await applied(), [entitiesId]);
  const pg = host.db.$client;
  const [{ id: ws }] =
    await pg`insert into work_system_internal.ws_workspace(name) values ('Data') returning id`;
  await pg`insert into work_system_internal.projects
    (id,workspace_id,name,identifier,repository,repository_id,default_branch,visibility)
    values('project',${ws},'Named','NUM','fixture/repo','1','main','public')`;
  await pg`insert into work_system_internal.channels(id,workspace_id,type,name,creator_id,project_id)
    values('channel',${ws},'project','General','author','project')`;
  await pg`insert into work_system_internal.threads(id,channel_id,parent_thread_id,root_id,path,author_id,body,is_private)
    values ('issue','channel',null,'issue','{}','author','Issue',false),
    ('pull','channel','issue','issue','{issue}','author','Pull',false),
    ('review','channel','pull','issue','{issue,pull}','author','Human review body',false)`;
  await pg`insert into work_system_internal.project_issues(thread_id,project_id,number,title)
    values('issue','project',1,'Issue')`;
  await pg`insert into work_system_internal.data_only_pull(thread_id,issue_id,title,state,version,changes,request_hash)
    values('pull','issue','Pull','open',1,'[]','hash')`;
  const anchor = {
    rdb: ws,
    schema: "public",
    table: "people",
    primaryKey: { id: 1 },
    newValue: null,
  };
  const original = [
    { body: "Review second row first", data_anchor: anchor },
    {
      body: "Then the selected column",
      data_anchor: { ...anchor, column: "name" },
    },
  ];
  await pg`insert into work_system_internal.data_pull_review(thread_id,pull_id,version,verdict,data_comments)
    values('review','pull',1,'comment',${JSON.stringify(original)}::jsonb)`;
  await host.close();
  host = undefined;
  await cp(live, backups[0], { recursive: true, preserveTimestamps: true });
  async function saved() {
    const [row] = await host.db
      .$client`select data_comments from work_system_internal.data_pull_review where thread_id='review'`;
    return row.data_comments;
  }
  host = await openDatabase(live, undefined, intermediate);
  assert.deepEqual(await applied(), [entitiesId, threadLifetimeId]);
  assert.deepEqual(await saved(), original);
  const same1630 = await openDatabase(
    live,
    await serverUrl(host.db, live),
    baseline,
  );
  await same1630.close();
  await host.close();
  host = undefined;
  await cp(live, backups[1], { recursive: true, preserveTimestamps: true });
  host = await openDatabase(live, undefined, updated);
  assert.deepEqual(await applied(), [
    entitiesId,
    threadLifetimeId,
    dataReviewDiscussionsId,
  ]);
  const upgraded = await saved();
  assert.deepEqual(
    upgraded.map(({ threadId, ...note }) => note),
    original,
  );
  const ids = upgraded.map((note) => note.threadId);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.every((id) => /^[\da-f-]{36}$/.test(id)));
  const discussions = await host.db
    .$client`select id,body,parent_thread_id,data_review_rdb_id
    from work_system_internal.threads where parent_thread_id='review'`;
  for (const [i, id] of ids.entries())
    assert.deepEqual(
      discussions.find((note) => note.id === id),
      {
        id,
        body: original[i].body,
        parent_thread_id: "review",
        data_review_rdb_id: ws,
      },
    );
  const url = await serverUrl(host.db, live);
  for (const version of [baseline, intermediate])
    for (const migrate of [true, false])
      await assert.rejects(
        openDatabase(live, url, { ...version, migrate }),
        new RegExp(`incompatible migration ${dataReviewDiscussionsId}`),
      );
  await host.close();
  host = await openDatabase(live, undefined, updated);
  assert.deepEqual(await saved(), upgraded);
  await host.close();
  for (const [i, version] of [baseline, intermediate].entries()) {
    host = await openDatabase(backups[i], undefined, version);
    assert.deepEqual(
      await applied(),
      [entitiesId, threadLifetimeId].slice(0, i + 1),
    );
    assert.deepEqual(await saved(), original);
    assert.equal(
      (
        await host.db
          .$client`select id from work_system_internal.threads where parent_thread_id='review'`
      ).length,
      0,
    );
    await host.close();
    host = undefined;
  }
});

test("runs each migration in its own transaction, rejects checksum changes, allows unknown additive, refuses unknown breaking", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forward migrate rules "));
  const migrationsOlder = join(dir, "migrations-older");
  const migrationsNewer = join(dir, "migrations-newer");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await cp(repoMigrationsDir, migrationsOlder, { recursive: true });
  await cp(repoMigrationsDir, migrationsNewer, { recursive: true });

  host = await openDatabase(dir, undefined, { migrationsDir: migrationsOlder });
  const db = host.db;
  const url = await serverUrl(db, dir);

  // File 1 succeeds, File 2 fails mid-way and must roll back completely while File 1 stays applied.
  const firstFile = join(migrationsNewer, "20990101T0000_add_demo_table.sql");
  const brokenFile = join(migrationsNewer, "20990101T0001_broken_tx.sql");
  await writeFile(
    firstFile,
    "-- compat: additive\nCREATE TABLE ws_migration_demo (id text PRIMARY KEY, note text);\n",
  );
  await writeFile(
    brokenFile,
    "-- compat: additive\nCREATE TABLE work_system_internal.ws_migration_partial (id text PRIMARY KEY);\nSELECT 1 / 0;\n",
  );

  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: migrationsNewer }),
    /division by zero/,
  );

  const [resolved] = await db.execute(sql`select
    to_regclass('work_system_internal.ws_migration_demo') is not null as internal,
    to_regclass('public.ws_migration_demo') is null as outside_public`);
  assert.deepEqual({ ...resolved }, { internal: true, outside_public: true });
  const afterPartial = (
    await db.execute(
      sql`select id, compat from work_system_internal.ws_migrations order by id`,
    )
  ).map((row) => ({ id: row.id, compat: row.compat }));
  assert.deepEqual(afterPartial, [
    { id: "0000_baseline", compat: "additive" },
    { id: internalSchemaMigrationId, compat: "breaking" },
    { id: anchorsMigrationId, compat: "additive" },
    { id: membersViewMigrationId, compat: "additive" },
    { id: builtinRdbMigrationId, compat: "additive" },
    { id: projectViewsMigrationId, compat: "additive" },
    { id: channelsViewMigrationId, compat: "additive" },
    { id: structureCacheId, compat: "additive" },
    { id: githubAddressId, compat: "additive" },
    { id: dataPullId, compat: "additive" },
    { id: rowWitnessId, compat: "breaking" },
    { id: threadsViewId, compat: "additive" },
    { id: issuePullViewsId, compat: "additive" },
    { id: pluginScopeId, compat: "breaking" },
    { id: dataUploadId, compat: "additive" },
    { id: tableCommentsId, compat: "breaking" },
    { id: reviewEligibilityId, compat: "breaking" },
    { id: directApplyId, compat: "breaking" },
    { id: resolutionId, compat: "additive" },
    { id: historyWitnessId, compat: "additive" },
    { id: dataDisplayId, compat: "breaking" },
    { id: tableIdentityId, compat: "breaking" },
    { id: anchorPrivilegesId, compat: "additive" },
    { id: mentionReplyId, compat: "additive" },
    { id: metricViewsId, compat: "additive" },
    { id: metricChannelsId, compat: "breaking" },
    { id: registrationDeviceId, compat: "additive" },
    { id: mixedReviewId, compat: "breaking" },
    { id: dataReviewCommentsId, compat: "additive" },
    { id: timestampWitnessId, compat: "additive" },
    { id: externalRdbId, compat: "additive" },
    { id: healthId, compat: "additive" },
    { id: rosterId, compat: "additive" },
    { id: pullApplyId, compat: "breaking" },
    { id: pullDescriptionDataId, compat: "additive" },
    { id: entitiesId, compat: "breaking" },
    { id: threadLifetimeId, compat: "additive" },
    { id: dataReviewDiscussionsId, compat: "breaking" },
    { id: manualLinksId, compat: "breaking" },
    { id: cloudAgentsId, compat: "additive" },
    { id: cloudAgentConversationsId, compat: "additive" },
    { id: cloudAgentAliasId, compat: "additive" },
    { id: cloudAgentActionsId, compat: "additive" },
    { id: cloudAgentRequestsId, compat: "additive" },
    { id: widerWitnessId, compat: "additive" },
    { id: dataHistoryAgentId, compat: "additive" },
    { id: requestKindsId, compat: "additive" },
    { id: recordingAgentsId, compat: "additive" },
    { id: revokedNotificationsCleanupId, compat: "additive" },
    { id: inviteRequestId, compat: "additive" },
    { id: projectDeleteRequestId, compat: "additive" },
    { id: homeDataPullReviewsId, compat: "additive" },
    { id: externalRdbChannelsId, compat: "additive" },
    { id: modelLimitsId, compat: "additive" },
    { id: dmNotificationLevelAllId, compat: "additive" },
    { id: channelReadCursorId, compat: "additive" },
    { id: channelReadsSeparationId, compat: "additive" },
    { id: repositoryInvitationId, compat: "additive" },
    { id: privateTargetsId, compat: "additive" },
    { id: dataPullActivityId, compat: "additive" },
    { id: privateTitleId, compat: "additive" },
    { id: threadPrecedingId, compat: "additive" },
    { id: channelRefreshId, compat: "additive" },
    { id: githubInstallationsId, compat: "additive" },
    { id: threadBodyEditedId, compat: "additive" },
    { id: remainingAccessId, compat: "additive" },
    { id: pullSummaryDataVersionId, compat: "additive" },
    { id: privateReviewDataPullsId, compat: "additive" },
    { id: dataChannelsDirectoryId, compat: "breaking" },
    { id: cloudAgentOAuthId, compat: "additive" },
    { id: cloudAgentEventsId, compat: "additive" },
    { id: externalReviewReadersId, compat: "breaking" },
    { id: publicationId, compat: "additive" },
    { id: deletedAttachmentsId, compat: "additive" },
    { id: contextMemoryId, compat: "additive" },
    { id: agentContextAccessId, compat: "additive" },
    { id: mobilePushId, compat: "additive" },
    { id: transcriptPostsId, compat: "breaking" },
    { id: transcriptConsentId, compat: "breaking" },
    { id: projectCloudAgentsId, compat: "additive" },
    { id: agentFollowUpsId, compat: "additive" },
    { id: "20990101T0000_add_demo_table", compat: "additive" },
  ]);
  const [partialExists] = await db.execute(
    sql`select exists (select 1 from information_schema.tables where table_schema = 'work_system_internal' and table_name = 'ws_migration_partial') as present`,
  );
  assert.equal(partialExists.present, false);

  await rm(brokenFile);

  // Unknown additive migration in DB must be allowed by an older server (both migrate: true and migrate: false).
  const olderBoot = await openDatabase(dir, url, {
    migrationsDir: migrationsOlder,
  });
  await olderBoot.close();
  const olderReadOnly = await openDatabase(dir, url, {
    migrate: false,
    migrationsDir: migrationsOlder,
  });
  await olderReadOnly.close();

  // Modifying an already-applied file must stop startup due to checksum mismatch.
  const originalFirst = await readFile(firstFile, "utf8");
  await writeFile(firstFile, `${originalFirst}-- tampered comment\n`);
  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: migrationsNewer }),
    /checksum/i,
  );
  await assert.rejects(
    openDatabase(dir, url, { migrate: false, migrationsDir: migrationsNewer }),
    /checksum|differs/i,
  );
  await writeFile(firstFile, originalFirst);

  // A file missing the first-line compat header must be rejected.
  const badHeaderFile = join(migrationsNewer, "20261202T1150_no_header.sql");
  await writeFile(badHeaderFile, "SELECT 1;\n");
  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: migrationsNewer }),
    /compat/i,
  );
  await rm(badHeaderFile);

  // Apply a breaking migration with the newer server; older server must refuse startup.
  const breakingFile = join(
    migrationsNewer,
    "20990101T0002_drop_demo_note.sql",
  );
  await writeFile(
    breakingFile,
    "-- compat: breaking\nALTER TABLE work_system_internal.ws_migration_demo DROP COLUMN note;\n",
  );
  const newerBoot = await openDatabase(dir, url, {
    migrationsDir: migrationsNewer,
  });
  await newerBoot.close();

  await assert.rejects(
    openDatabase(dir, url, { migrationsDir: migrationsOlder }),
    /incompatible|breaking/i,
  );
  await assert.rejects(
    openDatabase(dir, url, { migrate: false, migrationsDir: migrationsOlder }),
    /This checkout's schema differs from the installed database/,
  );
});

test("CI parity check verifies migrations applied to an empty PG match packages/db/src/schema with zero diff", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forward migrate parity "));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  host = await openDatabase(dir);
  const url = await serverUrl(host.db, dir);

  // Real migrations vs real schema must have 0 diff.
  const diffs = await verifyMigrationsMatchSchema(url, {
    migrationsDir: repoMigrationsDir,
    schema,
  });
  assert.deepEqual(diffs, []);

  // Drift in migrations (extra column not in Drizzle schema) must be caught.
  const driftedDir = join(dir, "drifted-migrations");
  await cp(repoMigrationsDir, driftedDir, { recursive: true });
  await writeFile(
    join(driftedDir, "20261202T1300_untracked_column.sql"),
    '-- compat: additive\nALTER TABLE "work_system_internal"."projects" ADD COLUMN "untracked_drift" text;\n',
  );
  const migrationDrift = await verifyMigrationsMatchSchema(url, {
    migrationsDir: driftedDir,
    schema,
  });
  assert.ok(
    migrationDrift.some((line) => line.includes("untracked_drift")),
    `Expected drift report to mention untracked_drift, got: ${migrationDrift.join("\n")}`,
  );

  // Drift in Drizzle schema (extra table not in migrations) must be caught.
  const schemaWithExtra = {
    ...schema,
    wsExtraParityProbe: pgTable("ws_extra_parity_probe", {
      id: text("id").primaryKey(),
    }),
  };
  const schemaDrift = await verifyMigrationsMatchSchema(url, {
    migrationsDir: repoMigrationsDir,
    schema: schemaWithExtra,
  });
  assert.ok(
    schemaDrift.some((line) => line.includes("ws_extra_parity_probe")),
    `Expected drift report to mention ws_extra_parity_probe, got: ${schemaDrift.join("\n")}`,
  );
});

test("1645 upgrades deleted threads and serializes the last two descendant deletions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "thread-lifetime-upgrade-"));
  const older = join(dir, "1630");
  const target = join(dir, "1645");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  await cp(repoMigrationsDir, target, { recursive: true });
  await rm(join(target, `${manualLinksId}.sql`));
  await rm(join(target, `${cloudAgentsId}.sql`));
  await rm(join(target, `${projectCloudAgentsId}.sql`));
  await rm(join(target, `${cloudAgentConversationsId}.sql`));
  await rm(join(target, `${cloudAgentAliasId}.sql`));
  await rm(join(target, `${cloudAgentActionsId}.sql`));
  await rm(join(target, `${cloudAgentRequestsId}.sql`));
  await rm(join(target, `${widerWitnessId}.sql`));
  await rm(join(target, `${dataHistoryAgentId}.sql`));
  await rm(join(target, `${requestKindsId}.sql`));
  await rm(join(target, `${recordingAgentsId}.sql`));
  await rm(join(target, `${revokedNotificationsCleanupId}.sql`));
  await rm(join(target, `${inviteRequestId}.sql`));
  await rm(join(target, `${cloudAgentOAuthId}.sql`));
  await rm(join(target, `${cloudAgentEventsId}.sql`));
  await rm(join(target, `${externalReviewReadersId}.sql`));
  await rm(join(target, `${projectDeleteRequestId}.sql`));
  await rm(join(target, `${dataReviewDiscussionsId}.sql`));
  await cp(target, older, { recursive: true });
  await rm(join(older, threadLifetimeId + ".sql"));
  host = await openDatabase(dir, undefined, { migrationsDir: older });
  const url = await serverUrl(host.db, dir);
  const pg = host.db.$client;
  await pg`insert into work_system_internal.channels(id,workspace_id,type,name,creator_id)
    values('channel','workspace','workspace','General','member')`;
  await pg`insert into work_system_internal.threads(id,root_id,path,channel_id,body,author_id,is_private,deleted_at)
    values ('leaf','leaf','{}','channel','','member',false,now()),('root','root','{}','channel','','member',false,now()),
      ('left','root','{root}','channel','reply','member',false,null),('right','root','{root}','channel','reply','member',false,null)`;
  const upgraded = await openDatabase(dir, url, { migrationsDir: target });
  await upgraded.close();
  const jobs = async () =>
    Array.from(
      await pg`select id from work_system_internal.reference_anchor_removals where kind='threads' order by id`,
      (r) => r.id,
    );
  assert.deepEqual(await jobs(), ["leaf"]);
  // An older installation may still boot and use its original cleanup worker.
  const oldApp = await openDatabase(dir, url, { migrationsDir: older });
  await oldApp.close();
  await pg`select work_system_internal.cleanup_next_reference_anchor()`;
  let arrived = 0;
  let ready;
  const both = new Promise((resolve) => {
    ready = resolve;
  });
  await Promise.all(
    ["left", "right"].map((id) =>
      pg
        .begin(async (tx) => {
          await tx`update work_system_internal.threads set deleted_at=now() where id=${id}`;
          if (++arrived === 2) ready();
          await both;
        })
        .catch((error) => {
          ready();
          throw error;
        }),
    ),
  );
  assert.deepEqual(await jobs(), ["left", "right", "root"]);
  await pg`insert into work_system_internal.threads(id,root_id,path,channel_id,body,author_id,is_private)
    values('another','root','{root}','channel','reply','member',false)`;
  assert.deepEqual(await jobs(), ["left", "right"]);
});

test("1715 preserves a 1700 Entity and requires its stopped backup for an older release", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "entity-links-upgrade-"));
  const live = join(dir, "live"),
    backup = join(dir, "backup");
  const older = { migrationsDir: join(dir, "1700"), release: "a".repeat(40) };
  const current = { release: "b".repeat(40) };
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  await cp(repoMigrationsDir, older.migrationsDir, { recursive: true });
  await rm(join(older.migrationsDir, manualLinksId + ".sql"));
  await rm(join(older.migrationsDir, cloudAgentsId + ".sql"));
  await rm(join(older.migrationsDir, `${projectCloudAgentsId}.sql`));
  await rm(join(older.migrationsDir, cloudAgentConversationsId + ".sql"));
  await rm(join(older.migrationsDir, cloudAgentAliasId + ".sql"));
  await rm(join(older.migrationsDir, cloudAgentActionsId + ".sql"));
  await rm(join(older.migrationsDir, cloudAgentRequestsId + ".sql"));
  await rm(join(older.migrationsDir, widerWitnessId + ".sql"));
  await rm(join(older.migrationsDir, dataHistoryAgentId + ".sql"));
  await rm(join(older.migrationsDir, requestKindsId + ".sql"));
  await rm(join(older.migrationsDir, recordingAgentsId + ".sql"));
  await rm(join(older.migrationsDir, revokedNotificationsCleanupId + ".sql"));
  await rm(join(older.migrationsDir, inviteRequestId + ".sql"));
  await rm(join(older.migrationsDir, cloudAgentOAuthId + ".sql"));
  await rm(join(older.migrationsDir, cloudAgentEventsId + ".sql"));
  await rm(join(older.migrationsDir, externalReviewReadersId + ".sql"));
  await rm(join(older.migrationsDir, projectDeleteRequestId + ".sql"));
  host = await openDatabase(live, undefined, older);
  const pg = host.db.$client;
  await pg`create table public.customers(id integer primary key,name text)`;
  const yaml =
    "name: customer\ndisplay_name: Customer\ndescription: ''\nsynonyms: []\nkey_schema: public\nkey_table: customers\nkey_columns:\n  - id\nlabel_column: name\n";
  const [entity] =
    await pg`with ws as (insert into work_system_internal.ws_workspace(name) values('Data') returning id), e as (select uuidv7() as id)
    insert into work_system_internal.entities(id,workspace_id,rdb_id,name,snapshot)
    select e.id,ws.id,ws.id,'customer',jsonb_build_object('id',e.id,'yaml',${yaml}::text,'relationOid','public.customers'::regclass::oid::int8,'keyAttnums',array[1],'labelAttnum',2) from ws,e
    returning id,name,snapshot`;
  const saved = async () =>
    (
      await host.db
        .$client`select id,name,snapshot from work_system_internal.entities`
    )[0];
  await host.close();
  host = undefined;
  await cp(live, backup, { recursive: true, preserveTimestamps: true });
  host = await openDatabase(live, undefined, current);
  assert.deepEqual(await saved(), entity);
  const url = await serverUrl(host.db, live);
  for (const migrate of [true, false])
    await assert.rejects(
      openDatabase(live, url, { ...older, migrate }),
      new RegExp("incompatible migration " + manualLinksId),
    );
  await host.close();
  host = undefined;
  host = await openDatabase(backup, undefined, older);
  assert.deepEqual(await saved(), entity);
});

test("20261206T1800 cleans verifiably revoked notifications while preserving readable, archived, disconnected, deactivated, and follow rows", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "revoked-notif-cleanup-"));
  const olderDir = join(dir, "pre-cleanup");
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await cp(repoMigrationsDir, olderDir, { recursive: true });
  await rm(join(olderDir, `${revokedNotificationsCleanupId}.sql`));
  await rm(join(olderDir, `${inviteRequestId}.sql`));
  await rm(join(olderDir, `${projectDeleteRequestId}.sql`));

  host = await openDatabase(dir, undefined, { migrationsDir: olderDir });
  const pg = host.db.$client;

  const wsId = "00000000-0000-4000-8000-0000000000aa";
  const extPrivId = "00000000-0000-4000-8000-0000000000bb";
  const extDiscId = "00000000-0000-4000-8000-0000000000cc";
  const extUnavailId = "00000000-0000-4000-8000-0000000000dd";

  await pg`insert into work_system_internal.ws_workspace(id, name) values (${wsId}::uuid, 'UpgradeCleanup')`;
  for (const [id, name, role, active] of [
    ["u-owner", "Owner", "owner", true],
    ["u-alice", "Alice", "member", true],
    ["u-bob", "Bob", "member", true],
    ["u-dave", "Dave", "member", false],
  ]) {
    await pg`insert into work_system_internal.ws_user(id, name, email) values (${id}, ${name}, ${`${id}@example.test`})`;
    await pg`insert into work_system_internal.ws_member(id, workspace_id, role, active) values (${id}, ${wsId}::uuid, ${role}, ${active})`;
  }

  // Private built-in RDB: owner (implicit), bob (active member), dave (deactivated member); alice is revoked.
  await pg`insert into work_system_internal.builtin_rdb_settings(workspace_id, display_name, private, require_review)
    values (${wsId}::uuid, 'VaultDB', true, true)`;
  await pg`insert into work_system_internal.builtin_rdb_members(member_id, admin) values ('u-bob', false), ('u-dave', false)`;

  // External RDBs:
  // 1) extPriv: private, included_schemas=['sales'], members: alice, bob, dave (owner u-owner)
  // 2) extDisc: private, archived_at=now() (disconnected, DX-08), included_schemas=['sales'], members: alice, bob
  // 3) extUnavail: private, unavailable=true, included_schemas=['sales'], members: alice
  await pg`insert into work_system_internal.external_rdb(id, workspace_id, owner_id, name, display_name, private, connection, included_schemas, server_version, can_write, unavailable, archived_at)
    values
      (${extPrivId}::uuid, ${wsId}::uuid, 'u-owner', 'warehouse', 'Warehouse', true, 'sealed', '["sales"]'::jsonb, '18.7', true, false, null),
      (${extDiscId}::uuid, ${wsId}::uuid, 'u-owner', 'disc_db', 'DisconnectedDB', true, 'sealed', '["sales"]'::jsonb, '18.7', true, false, now()),
      (${extUnavailId}::uuid, ${wsId}::uuid, 'u-owner', 'unavail_db', 'UnavailableDB', true, 'sealed', '["sales"]'::jsonb, '18.7', true, true, null)`;
  await pg`insert into work_system_internal.external_rdb_member(rdb_id, member_id, admin)
    values
      (${extPrivId}::uuid, 'u-alice', false),
      (${extPrivId}::uuid, 'u-bob', false),
      (${extPrivId}::uuid, 'u-dave', false),
      (${extDiscId}::uuid, 'u-alice', false),
      (${extDiscId}::uuid, 'u-bob', false),
      (${extUnavailId}::uuid, 'u-alice', false)`;

  // Projects:
  // - p-priv: private active (members: owner, bob, dave; alice revoked)
  // - p-pub-arch: public archived (PJ-16; member: owner; alice non-member reader)
  await pg`insert into work_system_internal.projects(id, workspace_id, name, identifier, repository, repository_id, archived, default_branch, visibility)
    values
      ('p-priv', ${wsId}, 'Secret', 'SEC', 'org/sec', 'r1', false, 'main', 'private'),
      ('p-pub-arch', ${wsId}, 'PubArch', 'PUB', 'org/pub', 'r2', true, 'main', 'public'),
      ('p-open', ${wsId}, 'OpenData', 'OPN', 'org/opn', 'r3', false, 'main', 'public')`;
  await pg`insert into work_system_internal.project_members(project_id, user_id, role)
    values
      ('p-priv', 'u-owner', 'owner'),
      ('p-priv', 'u-bob', 'member'),
      ('p-priv', 'u-dave', 'member'),
      ('p-pub-arch', 'u-owner', 'owner'),
      ('p-open', 'u-owner', 'owner')`;

  // Channels & threads
  await pg`insert into work_system_internal.channels(id, workspace_id, type, name, project_id, creator_id)
    values
      ('ch-priv', ${wsId}, 'project', 'general', 'p-priv', 'u-owner'),
      ('ch-pub-arch', ${wsId}, 'project', 'general', 'p-pub-arch', 'u-owner'),
      ('ch-open', ${wsId}, 'project', 'general', 'p-open', 'u-owner'),
      ('ch-rdb', ${wsId}, 'table', 'public.items', null, 'u-owner')`;
  await pg`insert into work_system_internal.threads(id, channel_id, root_id, path, author_id, body, is_private, data_review_rdb_id, published_at)
    values
      ('th-priv', 'ch-priv', 'th-priv', '{}', 'u-owner', 'secret', false, null, now()),
      ('th-pub-arch', 'ch-pub-arch', 'th-pub-arch', '{}', 'u-owner', 'archived pub', false, null, now()),
      ('th-open-pr', 'ch-open', 'th-open-pr', '{}', 'u-owner', 'data pr', false, null, now()),
      ('th-open-review', 'ch-open', 'th-open-pr', '{th-open-pr}', 'u-owner', 'builtin inline', false, ${wsId}::uuid, now()),
      ('th-rdb', 'ch-rdb', 'th-rdb', '{}', 'u-owner', 'rdb thread', false, null, now())`;
  await pg`insert into work_system_internal.thread_follows(thread_id, user_id, following)
    values ('th-priv', 'u-alice', true), ('th-rdb', 'u-alice', true)`;

  const insertNote = (id, userId, threadId, type, eventData = null) => pg`
    insert into work_system_internal.conversation_notifications(id, user_id, actor_id, thread_id, type, event_data)
    values (${id}, ${userId}, 'u-owner', ${threadId}, ${type}, ${eventData ? JSON.stringify(eventData) : null}::jsonb)`;

  // Should be DELETED:
  await insertNote("n-alice-priv-proj", "u-alice", "th-priv", "mention");
  await insertNote("n-alice-rdb-chan", "u-alice", "th-rdb", "mention");
  await insertNote("n-alice-rdb-inline", "u-alice", "th-open-review", "reply");
  await insertNote(
    "n-alice-builtin-only",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [{ rdbId: wsId }],
    },
  );
  await insertNote(
    "n-alice-excluded-schema-only",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [{ rdbId: extPrivId, schemaName: "public" }],
    },
  );

  // Should be PRUNED (partial dataTargets):
  await insertNote(
    "n-alice-multi-builtin-ext",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [{ rdbId: wsId }, { rdbId: extPrivId, schemaName: "sales" }],
    },
  );
  await insertNote(
    "n-alice-multi-builtin-disc",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [{ rdbId: wsId }, { rdbId: extDiscId, schemaName: "sales" }],
    },
  );
  await insertNote(
    "n-alice-multi-schema-prune",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [
        { rdbId: extPrivId, schemaName: "public" },
        { rdbId: extPrivId, schemaName: "sales" },
      ],
    },
  );

  // Should be PRESERVED unchanged:
  await insertNote("n-alice-pub-arch", "u-alice", "th-pub-arch", "mention");
  await insertNote(
    "n-alice-disc-only",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [{ rdbId: extDiscId, schemaName: "sales" }],
    },
  );
  await insertNote(
    "n-alice-unavail-only",
    "u-alice",
    "th-open-pr",
    "pr_activity",
    {
      type: "pr_activity",
      activity: "data_updated",
      dataTargets: [{ rdbId: extUnavailId, schemaName: "sales" }],
    },
  );
  await insertNote("n-bob-priv-proj", "u-bob", "th-priv", "mention");
  await insertNote("n-bob-rdb-chan", "u-bob", "th-rdb", "mention");
  await insertNote("n-bob-multi", "u-bob", "th-open-pr", "pr_activity", {
    type: "pr_activity",
    activity: "data_updated",
    dataTargets: [{ rdbId: wsId }, { rdbId: extPrivId, schemaName: "sales" }],
  });
  await insertNote("n-dave-deactivated-priv", "u-dave", "th-priv", "mention");
  await insertNote("n-dave-deactivated-rdb", "u-dave", "th-rdb", "mention");
  await insertNote("n-owner-rdb-chan", "u-owner", "th-rdb", "mention");

  const url = await serverUrl(host.db, dir);
  const upgraded = await openDatabase(dir, url, {
    migrationsDir: repoMigrationsDir,
  });
  await upgraded.close();

  const remaining = await pg`
    select id, event_data from work_system_internal.conversation_notifications order by id`;
  const byId = new Map(remaining.map((r) => [r.id, r.event_data]));

  assert.deepEqual(
    [...byId.keys()],
    [
      "n-alice-disc-only",
      "n-alice-multi-builtin-disc",
      "n-alice-multi-builtin-ext",
      "n-alice-multi-schema-prune",
      "n-alice-pub-arch",
      "n-alice-unavail-only",
      "n-bob-multi",
      "n-bob-priv-proj",
      "n-bob-rdb-chan",
      "n-dave-deactivated-priv",
      "n-dave-deactivated-rdb",
      "n-owner-rdb-chan",
    ],
  );
  assert.deepEqual(byId.get("n-alice-multi-builtin-ext")?.dataTargets, [
    { rdbId: extPrivId, schemaName: "sales" },
  ]);
  assert.deepEqual(byId.get("n-alice-multi-builtin-disc")?.dataTargets, [
    { rdbId: extDiscId, schemaName: "sales" },
  ]);
  assert.deepEqual(byId.get("n-alice-multi-schema-prune")?.dataTargets, [
    { rdbId: extPrivId, schemaName: "sales" },
  ]);
  assert.deepEqual(byId.get("n-alice-disc-only")?.dataTargets, [
    { rdbId: extDiscId, schemaName: "sales" },
  ]);
  assert.deepEqual(byId.get("n-bob-multi")?.dataTargets, [
    { rdbId: wsId },
    { rdbId: extPrivId, schemaName: "sales" },
  ]);

  // FW-07: thread_follows rows are untouched.
  const follows = await pg`
    select thread_id, following from work_system_internal.thread_follows
    where user_id = 'u-alice' order by thread_id`;
  assert.deepEqual(
    follows.map((r) => ({ threadId: r.thread_id, following: r.following })),
    [
      { threadId: "th-priv", following: true },
      { threadId: "th-rdb", following: true },
    ],
  );

  // Additive compat & idempotency: re-opening with current or pre-cleanup migrations succeeds.
  const reopenNew = await openDatabase(dir, url, {
    migrationsDir: repoMigrationsDir,
  });
  await reopenNew.close();
  const reopenOld = await openDatabase(dir, url, {
    migrationsDir: olderDir,
    migrate: false,
  });
  await reopenOld.close();
});

test("20261207T0700..0710 migrate DM levels to all, preserve channel read positions, and move file channel reads to channel_reads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forward migrate spec05 "));
  const olderDir = join(dir, "older-migrations");
  let host;
  let pg;
  t.after(async () => {
    try {
      await pg?.end({ timeout: 5 });
    } catch {}
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  const upgradedDir = join(dir, "through-channel-reads");
  await cp(repoMigrationsDir, olderDir, {
    recursive: true,
    filter: (path) =>
      !path.endsWith(".sql") || basename(path) < dmNotificationLevelAllId,
  });
  await cp(olderDir, upgradedDir, { recursive: true });
  for (const id of [
    dmNotificationLevelAllId,
    channelReadCursorId,
    channelReadsSeparationId,
  ]) {
    await cp(
      join(repoMigrationsDir, id + ".sql"),
      join(upgradedDir, id + ".sql"),
    );
  }

  host = await openDatabase(dir, undefined, { migrationsDir: olderDir });
  const url = await serverUrl(host.db, dir);
  const { default: postgres } = await import("postgres");
  pg = postgres(url, { max: 2, onnotice: () => {} });

  const wsId = "00000000-0000-4000-8000-000000000100";
  const readTime = "2026-12-06T12:34:56.789Z";
  await pg`
    insert into work_system_internal.channels (id, workspace_id, type, name, creator_id)
    values
      ('ch-ws', ${wsId}, 'workspace', 'general', 'u-1'),
      ('ch-dm', ${wsId}, 'dm', '', 'u-1'),
      ('ch-gdm', ${wsId}, 'group_dm', 'Team', 'u-1'),
      ('ch-file', ${wsId}, 'file', 'docs/spec.md', 'u-1')
  `;
  await pg`
    insert into work_system_internal.channel_members (channel_id, user_id, last_read_at, notification_level)
    values
      ('ch-ws', 'u-1', ${readTime}, 'mentions'),
      ('ch-dm', 'u-1', ${readTime}, 'mentions'),
      ('ch-dm', 'u-2', ${readTime}, 'muted'),
      ('ch-gdm', 'u-1', ${readTime}, 'mentions'),
      ('ch-file', 'u-1', ${readTime}, 'mentions')
  `;

  // Upgrade with the 3 additive spec05 followup migrations.
  const upgraded = await openDatabase(dir, url, {
    migrationsDir: upgradedDir,
  });
  await upgraded.close();

  const membersAfter = await pg`
    select channel_id, user_id, notification_level, last_read_at, last_read_created_at, last_read_id, last_read_exclusive
    from work_system_internal.channel_members
    order by channel_id, user_id
  `;
  assert.deepEqual(
    membersAfter.map((r) => ({
      channelId: r.channel_id,
      userId: r.user_id,
      level: r.notification_level,
      at: new Date(r.last_read_at).toISOString(),
      createdAt: r.last_read_created_at,
      id: r.last_read_id,
      exclusive: r.last_read_exclusive,
    })),
    [
      {
        channelId: "ch-dm",
        userId: "u-1",
        level: "all",
        at: readTime,
        createdAt: null,
        id: null,
        exclusive: false,
      },
      {
        channelId: "ch-dm",
        userId: "u-2",
        level: "muted",
        at: readTime,
        createdAt: null,
        id: null,
        exclusive: false,
      },
      {
        channelId: "ch-gdm",
        userId: "u-1",
        level: "all",
        at: readTime,
        createdAt: null,
        id: null,
        exclusive: false,
      },
      {
        channelId: "ch-ws",
        userId: "u-1",
        level: "mentions",
        at: readTime,
        createdAt: null,
        id: null,
        exclusive: false,
      },
    ],
  );

  const fileReadsAfter = await pg`
    select channel_id, user_id, last_read_at, last_read_created_at, last_read_id, last_read_exclusive
    from work_system_internal.channel_reads
    order by channel_id, user_id
  `;
  assert.deepEqual(
    fileReadsAfter.map((r) => ({
      channelId: r.channel_id,
      userId: r.user_id,
      at: new Date(r.last_read_at).toISOString(),
      createdAt: r.last_read_created_at,
      id: r.last_read_id,
      exclusive: r.last_read_exclusive,
    })),
    [
      {
        channelId: "ch-file",
        userId: "u-1",
        at: readTime,
        createdAt: null,
        id: null,
        exclusive: false,
      },
    ],
  );

  // Additive compat: pre-migration release still opens cleanly with migrate: false.
  const reopenOld = await openDatabase(dir, url, {
    migrationsDir: olderDir,
    migrate: false,
  });
  await reopenOld.close();
});
