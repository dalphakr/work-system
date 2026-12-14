// The integrated HTTPS round trip is covered by the address-setting test.
// Route only the verification probe to this fixture's isolated HTTP listener.
const upstream = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    ["address-a.example.test", "address-b.example.test"].includes(
      url.hostname,
    ) &&
    url.pathname.startsWith("/.well-known/work-system/address-check/")
  ) {
    return upstream(
      new URL(url.pathname, process.env.WORK_SYSTEM_TEST_ADDRESS_ROUTER),
      {
        ...init,
        headers: { "x-forwarded-host": url.host },
      },
    );
  }
  return upstream(input, init);
};
