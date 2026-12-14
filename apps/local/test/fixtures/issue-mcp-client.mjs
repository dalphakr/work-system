import { connect } from "node:net";
import { createInterface } from "node:readline";

// The test drives this fixture through a Unix socket. MCP credentials stay in the harness.
export function connectMcpFixture(path, finish, notify) {
  const prefix = "mcp_servers.work_system.url=";
  const address = JSON.parse(
    process.argv.find((arg) => arg.startsWith(prefix)).slice(prefix.length),
  );
  const socket = connect(path);
  createInterface({ input: socket }).on("line", async (line) => {
    const packet = JSON.parse(line);
    if (packet.notification) {
      notify(packet.notification.method, packet.notification.params);
      socket.write(JSON.stringify({ serial: packet.serial }) + "\n");
      return;
    }
    if (packet.finish) {
      finish();
      return;
    }
    const { serial, message } = packet;
    try {
      const response = await fetch(address, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${process.env.WORK_SYSTEM_RUN_TOKEN}`,
        },
        body: JSON.stringify(message),
      });
      const body = await response.text();
      socket.write(
        `${JSON.stringify({
          serial,
          status: response.status,
          body: body ? JSON.parse(body) : null,
        })}\n`,
      );
    } catch {
      socket.write(`${JSON.stringify({ serial, unavailable: true })}\n`);
    }
  });
}
