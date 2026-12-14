import { once } from "node:events";
import net from "node:net";

// Relay a disposable, unencrypted PostgreSQL session. Drop only the server's
// completed COMMIT response following an INSERT, never the request itself.
export async function interruptInsertCommit(port) {
  let armed = false;
  let dropped = 0;
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(port, "127.0.0.1");
    sockets.add(client);
    let inserted = false;
    let pending = Buffer.alloc(0);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => {
      sockets.delete(client);
      upstream.destroy();
    });
    upstream.on("close", () => client.end());
    client.pipe(upstream);
    upstream.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5) {
        const size = 1 + pending.readUInt32BE(1);
        if (pending.length < size) break;
        const frame = pending.subarray(0, size);
        pending = pending.subarray(size);
        if (frame[0] === 67) {
          const command = frame.toString("utf8", 5, size - 1);
          if (command.startsWith("INSERT ")) inserted = true;
          if (command === "COMMIT") {
            if (armed && inserted) {
              armed = false;
              dropped++;
              client.destroy();
              upstream.destroy();
              return;
            }
            inserted = false;
          }
        }
        client.write(frame);
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    arm() {
      armed = true;
    },
    get dropped() {
      return dropped;
    },
    async close() {
      for (const client of sockets) client.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
