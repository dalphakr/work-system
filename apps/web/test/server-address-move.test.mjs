import assert from "node:assert/strict";
import test from "node:test";
import { planAddress } from "../src/features/account/open-address.ts";
import {
  candidateWorkspaceLocation,
  conversationLocation,
  mayLinkConversation,
  postedDataLocation,
  workspaceLocation,
} from "../src/features/conversations/conversation-link-resolver.ts";
import { createFileMentionContext } from "../src/file-mentions/context.ts";
import { snapshotRegistrations } from "../src/unread.ts";

const lanOrigin = "http://192.168.1.20:3000";
const externalOrigin = "https://work.example.com";
const spoofOrigin = "https://spoof.example.com";
const threadId = "11111111-1111-4111-8111-111111111111";
const channelId = "22222222-2222-4222-8222-222222222222";
const tablePath = "/data/analytics/schemas/public/tables/orders";

test("A-63 1: planAddress matches verifiedOrigins for link and worksystem:// URLs without creating a new registration", () => {
  const reg = {
    origin: lanOrigin,
    workspaceId: "w1",
    memberId: "m1",
    current: true,
    verifiedOrigins: [externalOrigin],
  };

  assert.deepEqual(
    planAddress(`${externalOrigin}/#/thread/${threadId}`, "link", [reg]),
    {
      kind: "select",
      registration: reg,
      path: `/#/thread/${threadId}`,
    },
  );

  const deepLink = `worksystem://open?url=${encodeURIComponent(`${externalOrigin}/#/channel/${channelId}`)}`;
  assert.deepEqual(planAddress(deepLink, "link", [reg]), {
    kind: "select",
    registration: reg,
    path: `/#/channel/${channelId}`,
  });

  // Unverified origin is never matched as an existing registration.
  assert.deepEqual(
    planAddress(`${spoofOrigin}/#/thread/${threadId}`, "link", [reg]),
    {
      kind: "add",
      server: spoofOrigin,
      path: `/#/thread/${threadId}`,
    },
  );
});

test("A-63 1: verified additional origins resolve conversation, data, and workspace links internally", () => {
  const origins = [lanOrigin, externalOrigin];

  assert.deepEqual(
    conversationLocation(`${externalOrigin}/#/thread/${threadId}`, origins),
    { kind: "thread", id: threadId },
  );
  assert.deepEqual(
    conversationLocation(`${externalOrigin}/threads/${threadId}`, origins),
    { kind: "thread", id: threadId },
  );
  assert.equal(
    conversationLocation(`${spoofOrigin}/#/thread/${threadId}`, origins),
    undefined,
  );

  const tableLoc = postedDataLocation(`${externalOrigin}${tablePath}`, origins);
  assert.ok(tableLoc);
  assert.equal(tableLoc.kind, "database-table");
  assert.equal(
    postedDataLocation(`${spoofOrigin}${tablePath}`, origins),
    undefined,
  );

  const issueLoc = workspaceLocation(
    `${externalOrigin}/#/issue/WS-42`,
    origins,
  );
  assert.ok(issueLoc);
  assert.equal(issueLoc.kind, "issue");
  assert.equal(
    workspaceLocation(`${spoofOrigin}/#/issue/WS-42`, origins),
    undefined,
  );

  assert.equal(mayLinkConversation(`${externalOrigin}/#/issue/WS-42`), true);
  assert.equal(
    mayLinkConversation(`${externalOrigin}/projects/WS/files/README.md`),
    true,
  );
  assert.equal(mayLinkConversation(`${externalOrigin}${tablePath}`), true);
});

test("A-63 1: candidateWorkspaceLocation detects unverified Work System URLs and ignores verified or external URLs", () => {
  const origins = [lanOrigin, externalOrigin];

  assert.equal(
    candidateWorkspaceLocation(
      `${externalOrigin}/#/thread/${threadId}`,
      origins,
    ),
    undefined,
  );
  assert.equal(
    candidateWorkspaceLocation("https://example.com/blog/post", origins),
    undefined,
  );

  const candidate = candidateWorkspaceLocation(
    `${spoofOrigin}/#/thread/${threadId}`,
    origins,
  );
  assert.ok(candidate);
  assert.equal(candidate.origin, spoofOrigin);
  assert.equal(candidate.location.kind, "thread");
});

test("A-63 1: FileMentionsProvider context resolves file URLs across verified origins only", () => {
  const ctx = createFileMentionContext({
    origin: lanOrigin,
    verifiedOrigins: [externalOrigin],
    sources: [
      {
        projectId: "proj-1",
        identifier: "WS",
        name: "Work System",
        paths: ["docs/plan.md"],
      },
    ],
    onFileAction: () => {},
  });

  assert.deepEqual(
    ctx.resolveFileLink?.(`${externalOrigin}/projects/WS/files/docs/plan.md`),
    {
      projectId: "proj-1",
      path: "docs/plan.md",
    },
  );
  assert.equal(
    ctx.resolveFileLink?.(`${spoofOrigin}/projects/WS/files/docs/plan.md`),
    undefined,
  );
});

test("A-63 3: snapshotRegistrations preserves signedIn, verifiedOrigins, and hasServerIdentity metadata", () => {
  const active = { origin: lanOrigin, workspaceId: "w1", memberId: "m1" };
  const event = {
    active,
    registrations: [
      {
        ...active,
        notifications: 3,
        signedIn: true,
        verifiedOrigins: [externalOrigin],
        hasServerIdentity: true,
      },
      {
        origin: lanOrigin,
        workspaceId: "w1",
        memberId: "m2",
        notifications: 0,
        signedIn: false,
        hasServerIdentity: false,
      },
    ],
  };

  const rows = snapshotRegistrations(event, active);
  assert.ok(rows);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].signedIn, true);
  assert.deepEqual(rows[0].verifiedOrigins, [externalOrigin]);
  assert.equal(rows[0].hasServerIdentity, true);
  assert.equal(rows[1].signedIn, false);
  assert.equal(rows[1].hasServerIdentity, false);
});
