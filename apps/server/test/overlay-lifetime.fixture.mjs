// Invoked by the disposable desktop supervisor test. Production admission is
// checked separately by starting stock start.ts with the same descriptors.
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { register } from "tsx/esm/api";

register();
if ((await readFile("mode", "utf8")) === "stock") {
  await import("../src/start.ts");
} else {
  const { inheritedHostProof } = await import("../src/integrated-host.ts");
  const { inheritedOverlayLifetime } = await import(
    "../src/modules/structured-data/overlay-lifetime.ts"
  );
  const life = await inheritedOverlayLifetime(
    process.env.WORK_SYSTEM_DATA_DIR,
    Boolean(await inheritedHostProof()),
  );
  if (!life) throw Error("Missing test generation.");
  const server = createServer(async (req, res) => {
    if (req.url === "/healthz") return res.end('{"ok":true}');
    if (req.url !== "/preview" && req.url !== "/hold")
      return res.writeHead(404).end();
    try {
      const role = await life.overlay.preview(async (conn) => {
        const [row] =
          await conn`select current_user as role, pg_backend_pid() as pid`;
        if (req.url === "/hold") {
          await writeFile("holding", String(row.pid));
          await conn`select pg_sleep(25)`;
        }
        return row.role;
      });
      res.end(JSON.stringify({ role }));
    } catch {
      res.writeHead(503).end();
    }
  });
  life.signal.addEventListener("abort", () => server.close(), { once: true });
  server.listen(Number(process.env.PORT), "127.0.0.1", () => {
    console.log("WORK_SYSTEM_URL=http://127.0.0.1:" + server.address().port);
  });
}
