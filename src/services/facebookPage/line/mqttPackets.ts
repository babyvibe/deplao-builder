/**
 * The few MQTT 3.1 packets the Page line needs, and a reader that puts packets back together from websocket frames.
 * (The mqtt package cannot be used here: it refuses the "MQIsdp" sign-in with Facebook's flags and sends its own.)
 */

const u16 = (n: number): Buffer => Buffer.from([(n >> 8) & 255, n & 255]);

/** A length-prefixed UTF-8 string. */
function text(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8');
  return Buffer.concat([u16(bytes.length), bytes]);
}

function lengthBytes(n: number): Buffer {
  const out: number[] = [];
  let left = n;
  do {
    let b = left % 128;
    left = Math.floor(left / 128);
    if (left > 0) b |= 128;
    out.push(b);
  } while (left > 0);
  return Buffer.from(out);
}

function packet(head: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([head]), lengthBytes(body.length), body]);
}

export const PACKET = { CONNACK: 2, PUBLISH: 3, PUBACK: 4, PINGRESP: 13 } as const;

/** Sign-in: MQTT 3.1, "clean session + user name", keep alive in seconds. */
export function connectPacket(clientId: string, userName: string, keepAliveSec: number): Buffer {
  return packet(0x10, text('MQIsdp'), Buffer.from([3, 0x82]), u16(keepAliveSec), text(clientId), text(userName));
}

/** One message at QoS 1: the server confirms it with a PUBACK of the same id. */
export function publishPacket(topic: string, packetId: number, body: string): Buffer {
  return packet(0x32, text(topic), u16(packetId), Buffer.from(body, 'utf8'));
}

export function pubackPacket(id: Buffer): Buffer {
  return packet(0x40, id);
}

export const PING_PACKET = Buffer.from([0xc0, 0]);

export interface MqttPacket {
  kind: number;
  /** First byte (flags in the low four bits). */
  head: number;
  body: Buffer;
}

/** One websocket frame may hold several packets, or only a part of one. */
export class PacketReader {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): MqttPacket[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const out: MqttPacket[] = [];
    for (;;) {
      const b = this.buffer;
      let size = 0;
      let at = 1;
      let scale = 1;
      let complete = false;
      while (at < b.length && at <= 4) {
        size += (b[at] & 127) * scale;
        scale *= 128;
        if (!(b[at++] & 128)) { complete = true; break; }
      }
      if (!complete || b.length < at + size) return out;
      this.buffer = b.subarray(at + size);
      out.push({ kind: b[0] >> 4, head: b[0], body: b.subarray(at, at + size) });
    }
  }
}

export interface PublishedMessage {
  topic: string;
  /** Packet id to confirm (QoS 1), null when none is wanted. */
  confirm: Buffer | null;
  payload: Buffer;
}

export function readPublish(p: MqttPacket): PublishedMessage {
  const size = p.body.readUInt16BE(0);
  const topic = p.body.subarray(2, 2 + size).toString('utf8');
  let at = 2 + size;
  let confirm: Buffer | null = null;
  if ((p.head >> 1) & 3) {
    confirm = p.body.subarray(at, at + 2);
    at += 2;
  }
  return { topic, confirm, payload: p.body.subarray(at) };
}
