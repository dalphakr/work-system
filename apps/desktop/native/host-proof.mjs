import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

const direct = new Set([
  "server.getInfo",
  "setup.createOwner",
  "server.getNetworkSettings",
  "server.setPublicAddress",
  "server.setLanAccess",
]);

export function webHostTickets(proof) {
  const tickets = new Map();
  return {
    rotate(next) {
      tickets.clear();
      proof = next;
    },
    issue(command) {
      if (!proof || !direct.has(command)) throw Error("No host command");
      for (const [id, record] of tickets)
        if (record.until <= Date.now()) tickets.delete(id);
      if (tickets.size >= 64) throw Error("Too many pending host requests");
      const id = randomBytes(32).toString("base64url");
      tickets.set(id, { command, until: Date.now() + 5000 });
      return id;
    },
    headers(command, id) {
      const row = tickets.get(id);
      if (!row) return {};
      tickets.delete(id);
      return row.command === command && row.until > Date.now()
        ? { "x-work-system-host-proof": proof }
        : {};
    },
  };
}

// Only the currently bound Runtime owns this duplex FD. Each request retains the
// existing user or run authorization independently of host provenance.
export function serveHostCommands(socket, upstream, proof, current) {
  const lines = createInterface({ input: socket });
  socket.on("error", () => lines.close());
  const cancelled = new AbortController();
  socket.once("close", () => cancelled.abort());
  void (async () => {
    for await (const line of lines) {
      let id = null;
      let status = 403;
      let body = {
        error: { code: "forbidden", message: "Host command unavailable." },
      };
      try {
        if (line.length > 65536) throw Error();
        const request = JSON.parse(line);
        id = request.id;
        if (typeof id !== "string" || !id || id.length > 128) throw Error();
        const { command, input, runToken } = request;
        const member = current();
        if (
          !member ||
          !input ||
          typeof input !== "object" ||
          Array.isArray(input)
        )
          throw Error();
        const action =
          ["agentRun.previewAction", "agentRun.approveAction"].includes(
            command,
          ) &&
          ["server.setPublicAddress", "server.setLanAccess"].includes(
            input.command,
          );
        if (
          !(
            command === "server.getNetworkSettings" ||
            command === "server.setPublicAddress" ||
            command === "server.setLanAccess" ||
            action
          )
        )
          throw Error();
        const approval = command === "agentRun.approveAction";
        if (
          approval
            ? runToken !== undefined || !member.cookie
            : typeof runToken !== "string" || !runToken || /\s/.test(runToken)
        )
          throw Error();
        const response = await fetch(
          new URL("/api/commands/" + command, upstream),
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([
              cancelled.signal,
              member.signal,
              AbortSignal.timeout(10000),
            ]),
            headers: {
              "content-type": "application/json",
              origin: upstream.origin,
              "x-work-system-host-proof":
                typeof proof === "function" ? proof() : proof,
              ...(approval
                ? { cookie: member.cookie }
                : { authorization: "Bearer " + runToken }),
            },
            body: JSON.stringify(input),
          },
        );
        body = await response.json();
        status = response.status;
      } catch {
        /* A failed or revoked request never retries as a human. */
      }
      if (!socket.destroyed)
        socket.write(JSON.stringify({ id, status, body }) + "\n");
    }
  })().catch(() => socket.destroy());
}
