// Minimal RFC 6455 WebSocket server (no dependencies).
//
// Only what GRIT needs: binary/text messages, fragmentation, ping/pong and
// close. Frames from clients are masked (required); frames we send are not.

import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1 << 20; // 1 MiB
const PROBE_MS = 10000;
const PONG_TIMEOUT_MS = 30000;

export function attachWebSocket(httpServer, handlers) {
  httpServer.on('upgrade', (req, socket, head) => {
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    if (!key || upgrade !== 'websocket') {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    const conn = new WsConnection(socket);
    handlers.onConnection(conn, req);
    if (head && head.length) conn.feed(head);
  });
}

class WsConnection {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.closed = false;
    this.onMessage = null;
    this.onClose = null;

    // A background browser answers control frames even when requestAnimationFrame
    // is suspended. Only start the deadline once a probe has actually gone out.
    this.awaitingPong = null;
    this.heartbeat = setInterval(() => {
      if (this.awaitingPong !== null) return;
      this.awaitingPong = crypto.randomBytes(4);
      this.sendFrame(0x9, this.awaitingPong);
      this.pongDeadline = setTimeout(() => this.close(1001, 'heartbeat timeout'), PONG_TIMEOUT_MS).unref();
    }, PROBE_MS).unref();

    socket.on('data', (chunk) => this.feed(chunk));
    socket.on('close', () => this.handleClose());
    socket.on('error', () => this.handleClose());
  }

  feed(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    // Parse as many complete frames as the buffer holds.
    for (;;) {
      const frame = this.parseFrame();
      if (!frame) break;
      this.handleFrame(frame);
    }
  }

  parseFrame() {
    const b = this.buffer;
    if (b.length < 2) return null;
    const b0 = b[0];
    const b1 = b[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (b.length < offset + 2) return null;
      len = b.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (b.length < offset + 8) return null;
      const hi = b.readUInt32BE(offset);
      const lo = b.readUInt32BE(offset + 4);
      if (hi !== 0) return this.protocolError(1009, 'message too big');
      len = lo;
      offset += 8;
    }
    if (len > MAX_MESSAGE) return this.protocolError(1009, 'message too big');
    let mask = null;
    if (masked) {
      if (b.length < offset + 4) return null;
      mask = b.subarray(offset, offset + 4);
      offset += 4;
    }
    if (b.length < offset + len) return null;
    let payload = b.subarray(offset, offset + len);
    if (mask) {
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    }
    this.buffer = b.subarray(offset + len);
    return { fin, opcode, payload };
  }

  protocolError(code, reason) {
    this.close(code, reason);
    this.buffer = Buffer.alloc(0);
    return null;
  }

  handleFrame({ fin, opcode, payload }) {
    switch (opcode) {
      case 0x0: { // continuation
        this.fragments.push(payload);
        if (fin) {
          const data = Buffer.concat(this.fragments);
          this.fragments = [];
          this.deliver(this.fragmentOpcode, data);
        }
        break;
      }
      case 0x1: // text
      case 0x2: { // binary
        if (fin) this.deliver(opcode, payload);
        else {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
        }
        break;
      }
      case 0x8: // close
        this.close(1000, '');
        break;
      case 0x9: // ping
        this.sendFrame(0xa, payload);
        break;
      case 0xa: // pong
        if (this.awaitingPong !== null && payload.equals(this.awaitingPong)) {
          clearTimeout(this.pongDeadline);
          this.awaitingPong = null;
        }
        break;
      default:
        this.close(1002, 'unknown opcode');
    }
  }

  deliver(opcode, data) {
    if (this.closed) return;
    // Both text and binary are handed to GRIT as bytes: the protocol is
    // binary, and HELLO-only clients may send text.
    this.onMessage?.(new Uint8Array(data), opcode);
  }

  send(data) {
    if (this.closed) return;
    this.sendFrame(0x2, Buffer.from(data));
  }

  sendFrame(opcode, payload) {
    if (this.closed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeUInt32BE(0, 2);
      header.writeUInt32BE(len, 6);
    }
    header[0] = 0x80 | opcode;
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this.handleClose();
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(String(reason));
    const payload = Buffer.allocUnsafe(2 + r.length);
    payload.writeUInt16BE(code, 0);
    r.copy(payload, 2);
    this.sendFrame(0x8, payload);
    this.closed = true;
    try { this.socket.end(); } catch { /* already gone */ }
    this.handleClose();
  }

  handleClose() {
    if (this.onClosed) return;
    this.onClosed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.pongDeadline);
    this.closed = true;
    this.onClose?.();
    try { this.socket.destroy(); } catch { /* already gone */ }
  }
}
