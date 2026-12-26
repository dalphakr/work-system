import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { fileCommands } from "@work-system/protocol/projects";
import { readDocumentData } from "@work-system/protocol/reader-document";
import { reportPath, reportText, test } from "./samples";

test.skip(
  !process.env.WORK_SYSTEM_REFERENCE_PACKAGES,
  "Set WORK_SYSTEM_REFERENCE_PACKAGES to the built-in plugin catalog.",
);

test("the same named report reads from a GitHub file and its posted counterpart", async ({
  scenario,
}) => {
  const { guest, owner, channelId, projectId } = scenario;
  const post = conversationCommands.createThread.output.parse(
    await owner(conversationCommands.createThread.name, {
      id: randomUUID(),
      channelId,
      body: reportText,
    }),
  );
  const file = fileCommands.read.output.parse(
    await guest(fileCommands.read.name, { projectId, path: reportPath }),
  );
  expect(file.content).toEqual(reportText);
  for (const source of [
    { kind: "file", projectId, path: reportPath, revision: file.revision },
    { kind: "thread", threadId: post.id, revision: post.createdAt },
  ] as const) {
    const read = async (request: object) =>
      readDocumentData.output.parse(
        await guest(readDocumentData.name, { source, request }),
      );
    const defaults = await read({ kind: "query", block: "orders" });
    expect(defaults).toMatchObject({
      kind: "query",
      data: {
        rows: [["Seoul", "1240.00"]],
        branch: "original",
        truncated: false,
      },
    });
    expect(
      await read({ kind: "dropdown", inputId: "market", query: "USA" }),
    ).toMatchObject({
      kind: "dropdown",
      data: { options: [{ label: "Busan", value: "Busan" }] },
    });
    expect(
      await read({
        kind: "query",
        block: "orders",
        variables: { market: "Busan" },
      }),
    ).toMatchObject({ kind: "query", data: { rows: [["Busan", "2185.00"]] } });
    const metric = await read({ kind: "metric", metric: "revenue" });
    expect(metric).toMatchObject({
      kind: "metric",
      data: { value: "598220.00", label: "Revenue" },
    });
    await expect(
      read({ kind: "query", block: "unpublished" }),
    ).rejects.toThrow();
  }
});
