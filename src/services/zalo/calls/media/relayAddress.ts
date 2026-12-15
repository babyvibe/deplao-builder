/**
 * A relay address Zalo's call setup may name: IPv4 "ip:port", a real port, and not an address of this machine or its local
 * network, so call setup data can never make Deplao send UDP into the LAN. Ported from zcall-web `session.rs` relay_addr
 * (BSD-3-Clause, see ../NOTICE). Tests pass `allowLocal` to talk to a fake relay on loopback.
 */
import * as net from 'net';

export interface RelayAddress {
    host: string;
    port: number;
    /** "ip:port", the form Zalo uses (`rtpaddr`, `rtpSerIp`). */
    key: string;
}

function isLocalIpv4(octets: number[]): boolean {
    const [a, b, c] = octets;
    return a === 127                                  // loopback
        || a === 10                                    // private
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)
        || (a === 169 && b === 254)                    // link local
        || (a >= 224 && a <= 239)                      // multicast
        || octets.every((o) => o === 255)              // broadcast
        || a === 0                                     // unspecified / "this network"
        || (a === 100 && (b & 0xc0) === 64)            // 100.64/10 CGNAT
        || (a === 192 && b === 0 && c === 0)           // 192.0.0/24 protocol assignments
        || (a === 198 && (b & 0xfe) === 18)            // 198.18/15 benchmarking
        || a >= 240;                                   // 240/4 reserved
}

export function parseRelayAddress(value: unknown, allowLocal = false): RelayAddress | null {
    if (typeof value !== 'string') return null;
    const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(value.trim());
    if (!m) return null;
    const host = m[1];
    const port = Number(m[2]);
    if (!net.isIPv4(host) || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
    if (!allowLocal && isLocalIpv4(host.split('.').map(Number))) return null;
    return { host, port, key: `${host}:${port}` };
}
