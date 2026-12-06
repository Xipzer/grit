import { ByteReader, OP, encodeDescribe, decodeWorld, type WorldIdentity } from './protocol.ts';

/** No player, predictor or World is allocated for this preflight. */
export function discoverServerWorld(url: string): Promise<WorldIdentity> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const timeout = setTimeout(() => fail(new Error('Timed out requesting server world')), 8000);
    function finish() {
      clearTimeout(timeout);
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
    function fail(error: unknown) { finish(); reject(error); }
    ws.onopen = () => ws.send(encodeDescribe());
    ws.onerror = ws.onclose = () => fail(new Error('Cannot discover server world (check connection/protocol)'));
    ws.onmessage = ev => {
      try {
        const r = new ByteReader(new Uint8Array(ev.data));
        if (r.u8() !== OP.WORLD) throw new Error('Unexpected discovery response');
        const world = decodeWorld(r);
        finish(); resolve(world);
      } catch (e) { fail(e); }
    };
  });
}
