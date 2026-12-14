import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { request } from "./github.ts";

const blobOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const confirmedBlob = z.object({ oid: z.string(), isBinary: z.literal(true) });
const response = z.object({
  data: z.object({ repository: z.record(z.string(), z.unknown()) }),
});

/** Inspect the immutable blobs in one page of an authorized PR's file list. */
export async function binaryPullBlobs(
  repo: string,
  token: string,
  candidates: (string | undefined)[],
) {
  const ids = [
    ...new Set(
      candidates.filter((id): id is string => !!id && blobOid.test(id)),
    ),
  ];
  const binary = new Set<string>();
  if (!ids.length) return binary;
  const [owner, name] = repo.split("/");
  const fields = ids.map(
    (oid, i) => `f${i}: object(oid: "${oid}") { ... on Blob { oid isBinary } }`,
  );
  try {
    const result = response.safeParse(
      await request("/graphql", token, "POST", {
        query: `query PullBinaryBlobs($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { ${fields.join("\n")} }
      }`,
        variables: { owner, name },
      }),
    );
    if (result.success) {
      ids.forEach((oid, i) => {
        const blob = confirmedBlob.safeParse(
          result.data.data.repository[`f${i}`],
        );
        if (blob.success && blob.data.oid === oid) binary.add(oid);
      });
    }
  } catch (error) {
    if (!(error instanceof CommandError || error instanceof SyntaxError))
      throw error;
    // An unavailable classification doesn't invalidate the PR's file list.
  }
  return binary;
}
