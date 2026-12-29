/**
 * Live streams on the line of a Page: requests go out on /br_sr, answers come in on /sr_res. One stream follows one
 * thing, for instance the new comments of one post. The server may stop, restart or move a stream at any time and says
 * after how long to ask again (docs/facebook-page/05-binh-luan-giao-thuc.md, section 6). It knows a stream only on the
 * line it was asked for on: after a break every stream has to be asked for again.
 */

export interface StreamQuestion {
  method: string;
  docId: string;
  hint?: string;
  variables: Record<string, unknown>;
  /** Followed as this Page. */
  actorId?: string;
}

const FRAME = { request: 1, data: 2, dataAck: 3, status: 4, rewrite: 5 } as const;
const STATUS = { rejected: 2, started: 3, stopped: 4, closed: 5 } as const;
const MAX_RETRIES = 4;
/** A stream that held this long was a good one: its next break starts counting again. */
const STEADY_MS = 60_000;

interface Stream {
  id: number;
  key: string;
  headers: Record<string, string>;
  payload: string;
  tries: number;
  /** Runs without a break since then; 0 = it does not. */
  since: number;
  /** The server does not want it on this line. */
  refused: boolean;
}

export interface LiveStreamsOptions {
  publish: (topic: string, body: string) => Promise<unknown>;
  referer: string;
  onData: (key: string, data: any) => void;
  now?: () => number;
  later?: (run: () => void, ms: number) => void;
}

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

export class LiveStreams {
  private readonly o: LiveStreamsOptions;
  private readonly byKey = new Map<string, Stream>();
  private readonly byId = new Map<number, Stream>();
  private lastId = 0;
  private batch = 0;
  /** A line is there to ask on. */
  private on = false;
  /** Counts the lines: a second try that waited belongs to the line it was made on. */
  private round = 0;

  constructor(options: LiveStreamsOptions) {
    this.o = options;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  get keys(): string[] {
    return [...this.byKey.keys()];
  }

  /** Follows something until close(). Asked for at once, or as soon as there is a line. */
  open(key: string, { method, docId, hint, variables, actorId }: StreamQuestion): void {
    if (this.byKey.has(key)) return;
    const headers: Record<string, string> = {
      method, doc_id: docId, ...(hint ? { routing_hint: hint } : {}), ...(actorId ? { actor_id: actorId, page_id: actorId, request_stream_retry: 'false' } : {}),
      http_referer: this.o.referer,
    };
    const body = actorId ? { variables } : { ...variables, '%options': { useOSSResponseFormat: true, client_has_ods_usecase_counters: true } };
    const stream: Stream = { id: ++this.lastId, key, headers, payload: base64(JSON.stringify(body)), tries: 0, since: 0, refused: false };
    this.byKey.set(key, stream);
    this.byId.set(stream.id, stream);
    this.ask(stream);
  }

  close(key: string): void {
    const stream = this.byKey.get(key);
    if (!stream) return;
    this.byKey.delete(key);
    this.byId.delete(stream.id);
    this.send({ type: FRAME.status, statusUpdate: { streamId: stream.id, status: STATUS.closed } });
  }

  /** Since when this stream told everything. 0: it does not run, something may have been missed. */
  since(key: string): number {
    return this.byKey.get(key)?.since ?? 0;
  }

  /** The line is gone. */
  lost(): void {
    this.on = false;
    for (const stream of this.byId.values()) stream.since = 0;
  }

  /** A new line is there: every stream is asked for on it. */
  again(): void {
    this.on = true;
    this.round++;
    for (const stream of this.byId.values()) {
      Object.assign(stream, { tries: 0, since: 0, refused: false });
      this.ask(stream);
    }
  }

  private ask(s: Stream): void {
    this.send({ type: FRAME.request, request: { streamId: s.id, requestType: 1, headers: s.headers, extraHeader: JSON.stringify(s.headers), payload: s.payload } });
  }

  /** What does not get out was on a line that broke: again() repeats it on the next one. */
  private send(frame: Record<string, unknown>): void {
    if (this.on) this.o.publish('/br_sr', JSON.stringify({ batchId: ++this.batch, frames: [frame] })).catch(() => undefined);
  }

  /** What came in on /sr_res. */
  handle(text: string): void {
    for (const frame of JSON.parse(text).frames ?? []) {
      if (frame.type === FRAME.data) this.data(frame.data);
      else if (frame.type === FRAME.status) this.status(frame.statusUpdate);
      else if (frame.type === FRAME.rewrite) this.rewrite(frame.rewriteRequest);
    }
  }

  private data({ streamId, dataId, data, shouldAck }: any): void {
    if (shouldAck) this.send({ type: FRAME.dataAck, dataAck: { streamId, dataId, success: true } });
    const stream = this.byId.get(streamId);
    if (!stream || !data) return;
    stream.tries = 0;
    this.o.onData(stream.key, JSON.parse(Buffer.from(data, 'base64').toString('utf8')));
  }

  private status({ streamId, status, shouldRetry, retryDelayMs }: any): void {
    const stream = this.byId.get(streamId);
    if (!stream) return;
    if (status === STATUS.started) stream.since ||= this.now();
    if (status === STATUS.stopped || status === STATUS.closed || status === STATUS.rejected) {
      if (stream.since && this.now() - stream.since > STEADY_MS) stream.tries = 0;
      stream.since = 0;
    }
    if (status !== STATUS.closed && status !== STATUS.rejected) return;
    if (!shouldRetry || stream.tries++ >= MAX_RETRIES) { stream.refused = true; return; }
    const later = this.o.later ?? ((run, ms) => { (setTimeout(run, ms) as any).unref?.(); });
    const round = this.round;
    later(() => { if (round === this.round && this.byId.has(stream.id)) this.ask(stream); }, retryDelayMs ?? 1000 * 2 ** stream.tries);
  }

  /** The server asks for other headers or another body next time. */
  private rewrite({ streamId, newBody, newExtraHeader, patchExtraHeader }: any): void {
    const stream = this.byId.get(streamId);
    if (!stream) return;
    if (newBody != null) stream.payload = newBody;
    if (newExtraHeader != null) stream.headers = JSON.parse(newExtraHeader);
    if (patchExtraHeader != null) stream.headers = { ...stream.headers, ...JSON.parse(patchExtraHeader) };
  }
}
