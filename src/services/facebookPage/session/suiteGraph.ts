/**
 * Questions to Facebook over plain HTTP, asked the way the Business Suite page asks them: one address, the question by
 * its number (comments/commentDocs), the answer as lines of JSON, the main part first.
 *
 *  - `__a=1` has to be there. Without it Facebook answers too, but not as the Page: its own likes are missing and a
 *    reaction fails (measured on 2026-12-26, docs/facebook-page/05-binh-luan-giao-thuc.md, section 3).
 *  - Nothing is asked twice here. After 'sign_in' the caller loads the inbox page again and asks once more; after
 *    'timeout' a piece of writing may have been done all the same.
 */
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { computeJazoest } from '../../facebook/FacebookSession';
import type { GraphQuestion } from '../comments/commentDocs';
import type { HostSession } from './hostSession';
import { mimeOf, uploadForm } from './suiteFiles';
import type { SuiteSession } from './suiteSession';

/**
 * sign_in: the form token or the session is not taken (any more). blocked: Facebook wants a pause. outdated: it does not
 * know this question any more. network: nothing got out. timeout: it got out, no answer came, or none that can be read.
 * refused: everything else.
 */
export type GraphProblem = 'sign_in' | 'blocked' | 'outdated' | 'too_long' | 'network' | 'timeout' | 'refused';

export interface GraphRefusal { problem: GraphProblem; code: number; message: string }
export type GraphAnswer = { lines: any[] } | GraphRefusal;

const ADDRESS = 'https://business.facebook.com';

const PROBLEMS: Record<number, GraphProblem> = {
  1357001: 'sign_in', 1357004: 'sign_in', 1357032: 'sign_in', 190: 'sign_in', 368: 'blocked', 1446011: 'too_long', 1675012: 'outdated',
};

function problemOf(code: number, message: string): GraphProblem {
  if (PROBLEMS[code]) return PROBLEMS[code];
  if (/temporarily (blocked|restricted)|rate limit|tạm thời bị (chặn|hạn chế)/i.test(message)) return 'blocked';
  return /document.{0,60}not found/i.test(message) ? 'outdated' : 'refused';
}

const refusal = (code: number, message: string): GraphRefusal => ({ problem: problemOf(code, message), code, message: message.slice(0, 200) });
/** It may have done what it was asked: whoever wrote something has to look. */
const unclear = (message: string): GraphRefusal => ({ problem: 'timeout', code: 0, message });

/** The lines of an answer, or why there is none. An error beside usable data is not one. */
export function readGraph(body: string): GraphAnswer {
  const lines: any[] = [];
  for (const line of String(body ?? '').replace(/^\s*for\s*\(;;\);/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      delete value.extensions; // styles and scripts for the page, larger than the data
      lines.push(value);
    } catch { return unclear('unreadable answer'); }
  }
  const main = lines[0];
  if (!main) return unclear('empty answer');
  if (main.error) return refusal(Number(main.error) || 0, String(main.errorSummary || main.errorDescription || main.error));
  const error = Array.isArray(main.errors) ? main.errors[0] : null;
  const empty = !main.data || Object.values(main.data).every((value) => value == null);
  if (!error || !empty) return main.data ? { lines } : unclear('no data');
  return refusal(Number(error.code ?? error.api_error_code) || 0, String(error.description || error.summary || error.message || ''));
}

/** Failures before anything left this computer; after any other one Facebook may have done what it was asked. */
const NOTHING_SENT = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN)$/;

async function post(host: HostSession, address: string, body: string | Buffer, headers: Record<string, string>, timeout: number): Promise<{ text: string } | GraphRefusal> {
  try {
    const { status, data } = await axios.post(address, body, {
      headers: { Accept: '*/*', Origin: ADDRESS, 'User-Agent': host.userAgent, Cookie: host.cookie, 'Sec-Fetch-Site': 'same-origin', ...headers },
      responseType: 'text', transformResponse: (raw) => raw, timeout, maxRedirects: 0, maxBodyLength: Infinity, validateStatus: () => true,
      ...(host.agent ? { httpsAgent: host.agent } : {}),
    });
    // Sent elsewhere: Facebook wants a sign-in first.
    if (status >= 300 && status < 400) return { problem: 'sign_in', code: 0, message: `HTTP ${status}` };
    if (status === 429) return { problem: 'blocked', code: 0, message: 'HTTP 429' };
    if (status >= 500) return { problem: 'timeout', code: 0, message: `HTTP ${status}` };
    return { text: String(data ?? '') };
  } catch (err: any) {
    const code = String(err?.code || '');
    return { problem: NOTHING_SENT.test(code) ? 'network' : 'timeout', code: 0, message: code || String(err?.message || err).slice(0, 200) };
  }
}

/** What every request of the page carries: who asks, and that it comes from the page. */
const signature = (suite: SuiteSession): Record<string, string> => ({
  __user: suite.config.accountId, __a: '1', fb_dtsg: suite.dtsg, jazoest: computeJazoest(suite.dtsg), ...(suite.lsd ? { lsd: suite.lsd } : {}),
});

/** Asks as the Page. Creating a comment took Facebook up to eleven seconds: the time limit is generous. */
export async function askGraph(host: HostSession, suite: SuiteSession, pageId: string, question: GraphQuestion, timeoutMs = 60_000): Promise<GraphAnswer> {
  const form = new URLSearchParams({
    av: pageId, ...signature(suite), fb_api_caller_class: 'RelayModern', fb_api_req_friendly_name: question.name, server_timestamps: 'true',
    variables: JSON.stringify(question.variables), doc_id: question.docId,
  });
  const answer = await post(host, `${ADDRESS}/api/graphql/`, form.toString(), {
    'Content-Type': 'application/x-www-form-urlencoded', Referer: `${ADDRESS}/latest/inbox/facebook?asset_id=${pageId}`, 'X-FB-Friendly-Name': question.name,
    ...(suite.lsd ? { 'X-FB-LSD': suite.lsd } : {}),
  }, timeoutMs);
  return 'text' in answer ? readGraph(answer.text) : answer;
}

export type PhotoAnswer = { id: string } | GraphRefusal;

export function readPhotoUpload(body: string): PhotoAnswer {
  let data: any = null;
  try { data = JSON.parse(String(body ?? '').replace(/^\s*for\s*\(;;\);/, '')); } catch { return unclear('unreadable answer'); }
  const id = data?.payload?.fbid;
  if (id) return { id: String(id) };
  return data?.error ? refusal(Number(data.error) || 0, String(data.errorSummary || data.error)) : unclear('no photo id');
}

/** Sends a photo up that a comment then carries. `placeId`: where the comment goes, `profileId`: the Page's own profile. */
export async function uploadCommentPhoto(host: HostSession, suite: SuiteSession, profileId: string, placeId: string, file: string): Promise<PhotoAnswer> {
  const query = new URLSearchParams({
    av: profileId, feedback_id: placeId, profile_id: profileId, source: '19', target_id: profileId, ...signature(suite), __comet_req: '11',
  });
  const form = uploadForm({}, { name: path.basename(file), type: mimeOf(file, false), data: await fs.promises.readFile(file) }, 'file');
  const answer = await post(host, `${ADDRESS}/ajax/ufi/upload/?${query}`, form.body, {
    'Content-Type': form.type, 'Content-Length': String(form.body.length), Referer: `${ADDRESS}/latest/inbox/facebook`, ...(suite.lsd ? { 'X-FB-LSD': suite.lsd } : {}),
  }, 180_000);
  return 'text' in answer ? readPhotoUpload(answer.text) : answer;
}
