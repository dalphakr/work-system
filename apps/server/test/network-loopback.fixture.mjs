// Only loaded in the isolated integrated-server child. Keep its listener on
// loopback while exercising wildcard-listener discovery against a fixture NIC.
import dns from "node:dns";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

const lookup = dns.lookup;
dns.lookup = (name, options, callback) =>
  lookup(
    name === "share.workspace.test" ? "127.0.0.1" : name,
    options,
    callback,
  );
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  if (args[1] === "0.0.0.0") args[1] = "127.0.0.1";
  return listen.apply(this, args);
};
os.networkInterfaces = () => ({
  en0: [{ internal: false, family: "IPv4", address: "192.0.2.10" }],
});
syncBuiltinESMExports();
