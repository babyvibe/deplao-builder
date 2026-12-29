/**
 * sendJson: the JSON answers of the employee REST API (HttpRelayService).
 *
 * `data` may still be on its way (a handler that reads the database in the read worker): the answer goes out when it arrives. A failed read
 * answers 500, so the employee app shows an error instead of waiting for its own timeout.
 */
import type { ServerResponse } from 'http';
import Logger from '../../utils/Logger';

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
    if (data instanceof Promise) {
        data.then((value) => sendJson(res, status, value)).catch((err: any) => {
            Logger.error(`[HttpRelayService] Rest API error: ${err?.message || err}`);
            if (!res.headersSent) sendJson(res, 500, { success: false, error: String(err?.message || err) });
        });
        return;
    }
    // The employee closed the connection while the data was being read
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
}
