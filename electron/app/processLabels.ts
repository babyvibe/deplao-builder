/**
 * Names Deplao's renderer processes for the "[Hiệu năng] RAM …" log lines (src/utils/startup/memoryMonitor.ts): pid → which
 * window it draws (main window, in-app browser, DevTools, Facebook login…). Only the host of a page is written, never the
 * full URL: the Logs can be sent to support.
 */
export interface ContentsLike {
    isDestroyed(): boolean;
    getOSProcessId(): number;
    getURL(): string;
}

export interface ProcessLabelDeps {
    mainContents: () => ContentsLike | null | undefined;
    inAppBrowserContents: () => ContentsLike | null | undefined;
    allContents: () => ContentsLike[];
}

/** "DevTools", the host of a web page, or the scheme of anything else ("trang trống" for a page not loaded yet). */
export function labelForUrl(url: string): string {
    try {
        const u = new URL(url);
        if (u.protocol === 'devtools:') return 'DevTools';
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) return u.hostname;
        return u.protocol.replace(/:$/, '');
    } catch {
        return 'trang trống';
    }
}

/** Builds pid → label at each call (windows open and close; one process can draw several pages). */
export function createProcessLabeler(deps: ProcessLabelDeps): () => Map<number, string> {
    const safe = <T>(fn: () => T): T | null => {
        try {
            return fn();
        } catch {
            return null;
        }
    };
    return () => {
        const main = safe(deps.mainContents);
        const browser = safe(deps.inAppBrowserContents);
        const byPid = new Map<number, string[]>();
        for (const wc of safe(deps.allContents) || []) {
            try {
                if (wc.isDestroyed()) continue;
                const pid = wc.getOSProcessId();
                if (!pid) continue;
                const label = wc === main
                    ? 'chính'
                    : wc === browser
                        ? `trình duyệt trong app: ${labelForUrl(wc.getURL())}`
                        : labelForUrl(wc.getURL());
                const list = byPid.get(pid) || [];
                if (!list.includes(label)) list.push(label);
                byPid.set(pid, list);
            } catch {
                // closed while measuring
            }
        }
        return new Map([...byPid].map(([pid, list]) => [pid, list.join(', ')]));
    };
}
