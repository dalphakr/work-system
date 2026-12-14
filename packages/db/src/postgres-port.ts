import { createServer } from "node:net";

export async function availablePort() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) =>
    probe.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = probe.address();
  await new Promise<void>((resolve, reject) =>
    probe.close((err) => (err ? reject(err) : resolve())),
  );
  if (!address || typeof address === "string")
    throw new Error("No TCP port available");
  return address.port;
}
