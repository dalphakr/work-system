import { createServer } from "node:net";
import { createInterface } from "node:readline";
export async function smtpFixture() {
  const messages = [];
  const server = createServer((socket) => {
    let message = null;
    socket.write("220 fixture.test ESMTP\r\n");
    const input = createInterface({ input: socket });
    input.on("line", (line) => {
      if (message !== null) {
        if (line === ".") {
          messages.push(message.join("\n"));
          message = null;
          socket.write("250 queued\r\n");
        } else message.push(line);
        return;
      }
      if (line.startsWith("EHLO")) socket.write("250 fixture.test\r\n");
      else if (line === "DATA") {
        message = [];
        socket.write("354 End with dot\r\n");
      } else if (line === "QUIT") socket.end("221 Bye\r\n");
      else socket.write("250 OK\r\n");
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `smtp://127.0.0.1:${server.address().port}`,
    messages,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
