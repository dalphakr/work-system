import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Duplex } from "node:stream";
import { z } from "zod";

const wsMagic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const serverEvent = z.object({
  sequence: z.number().int().nonnegative(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type RealtimeEvent = z.infer<typeof serverEvent>;

function writeClientFrame(socket: Duplex, opcode: number, payload: Buffer) {
  if (socket.destroyed || !socket.writable) return;
  const mask = randomBytes(4);
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
  }
  socket.write(Buffer.concat([header, masked]));
}

/**
 * Minimal RFC 6455 WebSocket listener for Work System server events (04 13-12).
 * Uses Node's built-in HTTP/HTTPS upgrade so Cookie authentication works without
 * adding external dependencies to `@work-system/local`.
 */
export class RealtimeEventStream {
  private closed = false;
  private socket?: Duplex;
  private req?: ReturnType<typeof httpRequest>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private readonly origin: string;
  private readonly cookie: string;
  private readonly getCursor: () => number;
  private readonly onEvent: (event: RealtimeEvent) => void;
  private readonly onOpen: () => void;
  private readonly onUnauthorized: () => void;

  constructor(options: {
    origin: string;
    cookie: string;
    getCursor: () => number;
    onEvent: (event: RealtimeEvent) => void;
    onOpen: () => void;
    onUnauthorized: () => void;
  }) {
    this.origin = options.origin;
    this.cookie = options.cookie;
    this.getCursor = options.getCursor;
    this.onEvent = options.onEvent;
    this.onOpen = options.onOpen;
    this.onUnauthorized = options.onUnauthorized;
    this.connect();
  }

  private scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    const delay = Math.min(15_000, 1000 * 2 ** Math.min(this.attempt, 4));
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private connect() {
    if (this.closed) return;
    let url: URL;
    try {
      const cursor = this.getCursor();
      url = new URL(
        cursor > 0 ? `/ws?after=${cursor}` : "/ws?from=latest",
        this.origin,
      );
    } catch {
      return;
    }

    const key = randomBytes(16).toString("base64");
    const expectedAccept = createHash("sha1")
      .update(key + wsMagic)
      .digest("base64");
    const requester = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = requester(url, {
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        Cookie: this.cookie,
        Origin: this.origin,
      },
    });
    this.req = req;

    req.on("upgrade", (res, socket, head) => {
      this.req = undefined;
      if (this.closed) {
        socket.destroy();
        return;
      }
      if (res.headers["sec-websocket-accept"] !== expectedAccept) {
        socket.destroy();
        this.scheduleReconnect();
        return;
      }
      this.socket = socket;
      this.attempt = 0;
      this.onOpen();

      let buffer: Buffer = Buffer.from(head);
      let fragmented: Buffer[] = [];
      let closeCode: number | undefined;

      const processFrames = () => {
        while (buffer.length >= 2) {
          const b0 = buffer[0] ?? 0;
          const b1 = buffer[1] ?? 0;
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let length = b1 & 0x7f;
          let offset = 2;
          if (length === 126) {
            if (buffer.length < 4) return;
            length = buffer.readUInt16BE(2);
            offset = 4;
          } else if (length === 127) {
            if (buffer.length < 10) return;
            const big = buffer.readBigUInt64BE(2);
            if (big > 16_777_216n) {
              socket.destroy();
              return;
            }
            length = Number(big);
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buffer.length < offset + maskLen + length) return;
          const payload = Buffer.from(
            buffer.subarray(offset + maskLen, offset + maskLen + length),
          );
          if (masked) {
            const mask = buffer.subarray(offset, offset + 4);
            for (let i = 0; i < payload.length; i++) {
              payload[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
            }
          }
          buffer = buffer.subarray(offset + maskLen + length);

          if (opcode === 0x9) {
            // Ping -> Pong
            writeClientFrame(socket, 0xa, payload);
            continue;
          }
          if (opcode === 0xa) continue; // Pong
          if (opcode === 0x8) {
            if (payload.length >= 2) closeCode = payload.readUInt16BE(0);
            writeClientFrame(socket, 0x8, Buffer.alloc(0));
            socket.end();
            return;
          }
          if (opcode === 0x1 || opcode === 0x0) {
            fragmented.push(payload);
            if (fin) {
              const text = Buffer.concat(fragmented).toString("utf8");
              fragmented = [];
              try {
                const parsed = serverEvent.safeParse(JSON.parse(text));
                if (parsed.success && !this.closed) this.onEvent(parsed.data);
              } catch {
                // Ignore malformed JSON frames.
              }
            }
          }
        }
      };

      socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        processFrames();
      });
      socket.on("close", () => {
        if (this.socket === socket) this.socket = undefined;
        if (this.closed) return;
        if (closeCode === 4401) {
          this.closed = true;
          this.onUnauthorized();
          return;
        }
        this.scheduleReconnect();
      });
      socket.on("error", () => {
        socket.destroy();
      });
      processFrames();
    });

    req.on("response", (res) => {
      this.req = undefined;
      res.resume();
      if (this.closed) return;
      if (res.statusCode === 401) {
        this.closed = true;
        this.onUnauthorized();
        return;
      }
      this.scheduleReconnect();
    });

    req.on("error", () => {
      this.req = undefined;
      if (!this.closed) this.scheduleReconnect();
    });

    req.end();
  }

  close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.req?.destroy();
    this.req = undefined;
    if (this.socket) {
      writeClientFrame(this.socket, 0x8, Buffer.alloc(0));
      this.socket.destroy();
      this.socket = undefined;
    }
  }
}
