// Drive the server's actual 30-second timers from the parent process. Database
// transactions, the HTTP receiver, and outbound provider requests use real I/O.
const callbacks = [];
let seconds = 0;
const schedule = globalThis.setInterval;
performance.now = () => seconds * 1000;
globalThis.setInterval = (callback, interval, ...args) => {
  if (interval !== 30_000) return schedule(callback, interval, ...args);
  callbacks.push(callback);
  return schedule(() => {}, 2_147_483_647);
};
process.on("message", async (time) => {
  seconds = time;
  await Promise.all(callbacks.map((callback) => callback()));
  process.send(time);
});
process.channel.unref();
