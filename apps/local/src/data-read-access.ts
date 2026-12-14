import type { DatabaseSync } from "node:sqlite";
import { recordingProof } from "@work-system/protocol/data-apply";

// An older in-flight success must not restore evidence after a newer denial.
const denials = new WeakMap<DatabaseSync, number>();
export function denialGeneration(db: DatabaseSync) {
  return denials.get(db) ?? 0;
}
export function allowDataRead(
  db: DatabaseSync,
  member: string,
  rdb: string,
  branch: string,
) {
  db.prepare(
    "INSERT OR IGNORE INTO data_read_access(member,rdb,branch) VALUES(?,?,?)",
  ).run(member, rdb, branch);
}
export function forgetDataRead(
  db: DatabaseSync,
  member: string,
  rdb: string,
  branch?: string,
) {
  denials.set(db, denialGeneration(db) + 1);
  if (branch === undefined)
    db.prepare("DELETE FROM data_read_access WHERE member=? AND rdb=?").run(
      member,
      rdb,
    );
  else
    db.prepare(
      "DELETE FROM data_read_access WHERE member=? AND rdb=? AND branch=?",
    ).run(member, rdb, branch);
}
export function rememberCheckout(
  db: DatabaseSync,
  project: string,
  checkout: string,
  branch: string,
) {
  db.prepare(
    "INSERT INTO data_checkout_issues(project,checkout,branch) VALUES(?,?,?) ON CONFLICT(project,checkout) DO UPDATE SET branch=excluded.branch WHERE branch<>excluded.branch",
  ).run(project, checkout, branch);
}
export function rememberIssue(
  db: DatabaseSync,
  issue: { threadId: string; projectId: string; branch: string | null },
) {
  db.prepare(
    "INSERT INTO data_issue_projects(issue,project) VALUES(?,?) ON CONFLICT(issue) DO UPDATE SET project=excluded.project WHERE project<>excluded.project",
  ).run(issue.threadId, issue.projectId);
  db.prepare(
    "DELETE FROM data_checkout_issues WHERE branch=? AND (project<>? OR checkout IS NOT ?)",
  ).run(issue.threadId, issue.projectId, issue.branch);
  if (issue.branch)
    rememberCheckout(db, issue.projectId, issue.branch, issue.threadId);
}
export function forgetProjectReads(
  db: DatabaseSync,
  member: string,
  rdb: string,
  project: string,
) {
  denials.set(db, denialGeneration(db) + 1);
  // Legacy proofs contain no project ID. A project refusal also invalidates
  // those Issue grants until their own visibility can be checked again.
  db.prepare(`DELETE FROM data_read_access WHERE member=? AND rdb=? AND branch<>'original'
   AND NOT EXISTS (SELECT 1 FROM data_issue_projects WHERE issue=data_read_access.branch AND project<>?)`).run(
    member,
    rdb,
    project,
  );
  db.prepare("DELETE FROM data_checkout_issues WHERE project=?").run(project);
}
export function initializeDataReads(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS data_issue_projects(issue TEXT PRIMARY KEY,project TEXT NOT NULL)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS data_checkout_issues(project TEXT NOT NULL,checkout TEXT NOT NULL,branch TEXT NOT NULL,PRIMARY KEY(project,checkout))",
  );
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_read_access'",
      )
      .get()
  )
    return;
  db.exec(
    "CREATE TABLE data_read_access(member TEXT NOT NULL,rdb TEXT NOT NULL,branch TEXT NOT NULL,PRIMARY KEY(member,rdb,branch))",
  );
  // Import only exact-version server attestations from pre-existing registrations.
  // This runs once, so a later denial cannot be undone by reopening the database.
  for (const row of db
    .prepare(`SELECT c.rdb_id,c.branch,json_extract(c.data,'$.recordedBy') AS member,p.proof
    FROM data_recording_proofs p JOIN working_data_changes c ON c.id=p.change_id
    AND json_extract(c.data,'$.version')=p.version WHERE json_extract(c.data,'$.recordedAgent') IS NOT NULL`)
    .iterate()) {
    const parsed = recordingProof.safeParse(row.proof);
    if (
      !parsed.success ||
      typeof row.member !== "string" ||
      typeof row.rdb_id !== "string"
    )
      continue;
    const parts = parsed.data.split(".");
    const branch =
      parts[0] === "issue1"
        ? parts[2]
        : parts[0] === "move1"
          ? parts[3]
          : "original";
    if (branch && branch === row.branch)
      allowDataRead(db, row.member, row.rdb_id, branch);
  }
}
