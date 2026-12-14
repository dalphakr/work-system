import { createRequire } from "node:module";
import { join } from "node:path";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";

// This fixture owns a separate warehouse postmaster. The application's own
// server/database stays online while the warehouse stops and restarts.
export async function openStoppableExternalRdbFixture() {
  const fixture = await openExternalRdbFixture();
  const { default: EmbeddedPostgres } = createRequire(
    import.meta.resolve("@work-system/db/connection"),
  )("embedded-postgres");
  const restarted = new EmbeddedPostgres({
    databaseDir: join(fixture.dir, "postgres"),
    port: fixture.writer.port,
    persistent: true,
    postgresFlags: ["-h", "127.0.0.1", "-c", "unix_socket_directories="],
    onLog: () => {},
    onError: () => {},
  });
  let original = true,
    online = true;
  return {
    ...fixture,
    async stop() {
      if (!online) return;
      if (original) {
        await fixture.host.close();
        original = false;
      } else await restarted.stop();
      online = false;
    },
    async start() {
      if (online) return;
      await restarted.start();
      online = true;
    },
    async close() {
      try {
        if (!original && online) await restarted.stop();
      } finally {
        await fixture.close();
      }
    },
  };
}
