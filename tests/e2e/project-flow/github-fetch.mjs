const fixture = new URL(process.env.WORK_SYSTEM_E2E_GITHUB_URL);
if (
  fixture.protocol !== "http:" ||
  fixture.hostname !== "127.0.0.1" ||
  !fixture.port
) {
  throw new Error(
    "The GitHub test double must run on an ephemeral loopback port.",
  );
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "github.com" || url.hostname === "api.github.com") {
    const original = new Request(input, init);
    const destination = new URL(fixture);
    destination.pathname = url.pathname;
    destination.search = url.search;
    return originalFetch(new Request(destination, original));
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(
      "Unexpected non-loopback request in the project flow fixture.",
    );
  }
  return originalFetch(input, init);
};
