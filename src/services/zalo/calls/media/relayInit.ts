/**
 * InitZRTP to the candidate relays of a call and pick the fastest, as Zalo's clients do (zcall-web `session.rs` prepare/tick,
 * BSD-3-Clause, see ../NOTICE): send to every server, retry each second up to 3 times; after the first answer wait 600 ms (or
 * until every server answered), then the lowest round trip wins.
 */
import type * as dgram from 'dgram';
import { parseZrtp } from './zrtp';
import type { RelayAddress } from './relayAddress';

export interface RelayReply {
    server: string;
    /** 0 = accepted. */
    res: number;
    /** Media token for this server (0 when refused). */
    token: number;
    rttMs: number;
    /** Our address as the relay saw it, "ip|port". */
    publicAddr: string | null;
}

export interface RelayInitResult {
    replies: RelayReply[];
    refused: number;
    /** The accepted reply with the lowest round trip. */
    best: RelayReply | null;
}

export interface RelayInitTiming {
    retryMs: number;
    tries: number;
    waitAfterFirstMs: number;
}

export const RELAY_INIT_TIMING: RelayInitTiming = { retryMs: 1000, tries: 3, waitAfterFirstMs: 600 };

export function sendUdp(socket: dgram.Socket, relay: RelayAddress, packet: Buffer): Promise<void> {
    return new Promise((resolve) => {
        socket.send(packet, relay.port, relay.host, () => resolve());
    });
}

export function initRelays(
    socket: dgram.Socket,
    relays: RelayAddress[],
    packet: Buffer,
    timing: RelayInitTiming = RELAY_INIT_TIMING,
    now: () => number = Date.now,
): Promise<RelayInitResult> {
    return new Promise((resolve) => {
        const replies: RelayReply[] = [];
        let refused = 0;
        let tries = 0;
        let sentAt = now();
        let retryTimer: NodeJS.Timeout | null = null;
        let finishTimer: NodeJS.Timeout | null = null;
        let done = false;

        const finish = () => {
            if (done) return;
            done = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (finishTimer) clearTimeout(finishTimer);
            socket.off('message', onMessage);
            const accepted = replies.filter((r) => r.res === 0);
            const best = accepted.reduce<RelayReply | null>((a, r) => (!a || r.rttMs < a.rttMs ? r : a), null);
            resolve({ replies, refused, best });
        };

        const onMessage = (msg: Buffer, rinfo: dgram.RemoteInfo) => {
            const key = `${rinfo.address}:${rinfo.port}`;
            if (!relays.some((r) => r.key === key) || replies.some((r) => r.server === key)) return;
            const parsed = parseZrtp(msg);
            if (!parsed || parsed.kind !== 'initReply') return;
            if (parsed.res !== 0) refused++;
            replies.push({ server: key, res: parsed.res, token: parsed.token, rttMs: Math.max(0, now() - sentAt), publicAddr: parsed.publicAddr });
            if (replies.length >= relays.length) {
                finish();
            } else if (!finishTimer) {
                finishTimer = setTimeout(finish, timing.waitAfterFirstMs);
            }
        };

        const sendAll = () => {
            if (done) return;
            if (finishTimer) return; // an answer came: only waiting for the others now
            if (tries >= timing.tries) {
                finish();
                return;
            }
            tries++;
            sentAt = now();
            for (const relay of relays) void sendUdp(socket, relay, packet);
            retryTimer = setTimeout(sendAll, timing.retryMs);
        };

        socket.on('message', onMessage);
        if (!relays.length) {
            finish();
            return;
        }
        sendAll();
    });
}
