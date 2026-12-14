export function runMcpClient() {
  const prefix = "mcp_servers.work_system.url=";
  const address = JSON.parse(
    process.argv.find((arg) => arg.startsWith(prefix)).slice(prefix.length),
  );
  async function rpc(id, method, params) {
    const response = await fetch(address, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        authorization: "Bearer " + process.env.WORK_SYSTEM_RUN_TOKEN,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const { result } = await response.json();
    return result;
  }
  return rpc;
}
