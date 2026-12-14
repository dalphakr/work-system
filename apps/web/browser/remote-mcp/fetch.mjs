// Preloaded only in the isolated acceptance workspace. Substitute the fixture service's transport.
const provider = new URL(process.env.WORK_SYSTEM_E2E_REMOTE_MCP);
if (
  provider.protocol !== "http:" ||
  provider.hostname !== "127.0.0.1" ||
  !provider.port
)
  throw new Error("Expected an ephemeral loopback MCP fixture.");
const fetchOriginal = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === "https://markdown.example.test") {
    const local = new URL(url.pathname + url.search, provider);
    return fetchOriginal(new Request(local, new Request(input, init)));
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
    throw new Error("Unexpected non-loopback request in the MCP fixture.");
  return fetchOriginal(input, init);
};
