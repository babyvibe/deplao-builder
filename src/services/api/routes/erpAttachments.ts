/**
 * Attachments of an ERP task created or edited through API v1 or by a plugin. The caller never names a file of the
 * machine at will:
 *  - `upload_id`: a file this caller uploaded (POST /media/uploads, or deplao.upload in a plugin);
 *  - `file_path`: an attachment already on this task (an edit keeps it), or, for a plugin, a file in its own data folder.
 * Anything else is refused with 403 PATH_FORBIDDEN. The ERP handler copies what it is given into the task's folder, where
 * everyone who opens the task can get it: before this check any path was accepted, so a key or a plugin could have any
 * file of the Boss machine copied there. A plugin's file is read right after its check and kept as that plugin's upload,
 * and everything accepted here is copied into the task (`copy`), so an upload that expires or a plugin's temporary file
 * never leaves a broken attachment. Employees go through their own check (HttpRelayService).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ApiContext, ApiError, Principal } from '../types';
import type { UploadStore } from '../UploadStore';
import type { TaskAttachmentInput } from '../../../models/erp/Task';
import { isPathInside } from '../../http/bossFileAccess';
import { getApiSettingNumber } from '../settings';
import { tr } from '../../../shared/i18n';

export interface ErpRouteDeps {
    uploads: UploadStore;
    /** Folders whose files this caller may attach by path (a plugin: its own data folder). */
    ownFolders?: (principal: Principal) => string[];
}

export const MAX_TASK_ATTACHMENTS = 20;

const REALPATH_FNS: Array<(p: string) => string> = [p => fs.realpathSync.native(p), p => fs.realpathSync(p)];

/**
 * Where `rawPath` is, against the caller's own folders: the real path of a regular file inside one of them, 'missing'
 * when it would be inside but does not exist, 'outside' otherwise (also when a link inside leads out). Containment is
 * checked on the written path first, so a path outside every folder never tells whether that file exists.
 */
export function ownFile(rawPath: string, roots: readonly string[]): { file: string } | 'missing' | 'outside' {
    if (!rawPath || rawPath.length > 1024 || rawPath.includes('\0') || /^[\\/]{2}/.test(rawPath) || !path.isAbsolute(rawPath)) return 'outside';
    const file = path.resolve(rawPath);
    const root = roots.find(r => r && isPathInside(path.resolve(r), file));
    if (!root) return 'outside';
    if (!fs.existsSync(file)) return 'missing';
    for (const real of REALPATH_FNS) {
        let pair: { root: string; file: string };
        try {
            pair = { root: real(path.resolve(root)), file: real(file) };
        } catch {
            continue;
        }
        if (!isPathInside(pair.root, pair.file)) return 'outside';
        try {
            return fs.statSync(pair.file).isFile() ? { file: pair.file } : 'outside';
        } catch {
            return 'missing';
        }
    }
    return 'outside';
}

/** Attachments the task has now, by stored path (what GET /erp/tasks/:id shows in `attachments[].file_path`). */
async function currentAttachments(ctx: ApiContext, taskId: string): Promise<Map<string, any>> {
    const res = await ctx.call('erp:task:get', { id: taskId });
    const rows: any[] = Array.isArray(res?.task?.attachments) ? res.task.attachments : [];
    return new Map(rows.filter(a => a && typeof a.file_path === 'string' && a.file_path).map(a => [a.file_path, a]));
}

/**
 * The attachment list to hand to the ERP handler, built only from what passed the checks above. `undefined` = the body
 * has no `attachments` (the task keeps its own). `taskId` = an edit of that task.
 */
export async function resolveTaskAttachments(ctx: ApiContext, deps: ErpRouteDeps, list: unknown, taskId?: string): Promise<TaskAttachmentInput[] | undefined> {
    if (list === undefined) return undefined;
    if (!Array.isArray(list)) throw new ApiError(400, 'VALIDATION_ERROR', tr('attachments phải là một danh sách'));
    if (list.length > MAX_TASK_ATTACHMENTS) throw new ApiError(400, 'VALIDATION_ERROR', tr('Tối đa {{n}} tệp đính kèm', { n: MAX_TASK_ATTACHMENTS }));
    const principal = ctx.principal;
    let current: Map<string, any> | null = null;
    const out: TaskAttachmentInput[] = [];
    for (const raw of list) {
        const item: Record<string, any> | null = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
        const name = typeof item?.file_name === 'string' ? item.file_name.trim().slice(0, 255) : '';
        if (typeof item?.upload_id === 'string' && item.upload_id) {
            // Same owner rule as sending a file: another key's upload is refused there.
            const rec = deps.uploads.get(item.upload_id, `${principal.kind}:${principal.id}`);
            out.push({ file_name: name || rec.name, file_path: rec.path, mime_type: rec.mime || '', size: rec.size, copy: true });
            continue;
        }
        if (typeof item?.file_path === 'string' && item.file_path) {
            if (taskId) {
                current = current || await currentAttachments(ctx, taskId);
                const kept = current.get(item.file_path);
                if (kept) {
                    out.push({ file_name: String(kept.file_name || name || path.basename(kept.file_path)), file_path: kept.file_path, mime_type: kept.mime_type || '', size: Number(kept.size) || 0 });
                    continue;
                }
            }
            const found = ownFile(item.file_path, deps.ownFolders ? deps.ownFolders(principal) : []);
            if (found === 'missing') throw new ApiError(404, 'NOT_FOUND', tr('Không thấy file đính kèm {{name}}', { name: path.basename(item.file_path) }));
            if (found === 'outside') {
                throw new ApiError(403, 'PATH_FORBIDDEN', tr('Tệp đính kèm cần upload_id. Đường dẫn file chỉ dùng được cho tệp đã có trong task, hoặc file trong thư mục dữ liệu của chính ứng dụng.'));
            }
            // The plugin keeps control of its folder: what was checked is read now and kept as its own upload, so a file
            // swapped for a link after this check never reaches the task.
            const max = Math.max(1, getApiSettingNumber('api_upload_max_mb')) * 1024 * 1024;
            if (fs.statSync(found.file).size > max) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('File tối đa {{v1}} MB', { v1: Math.round(max / 1024 / 1024) }));
            const mime = typeof item.mime_type === 'string' ? item.mime_type.slice(0, 100) : '';
            const rec = await deps.uploads.saveBuffer(fs.readFileSync(found.file), name || path.basename(found.file), mime, `${principal.kind}:${principal.id}`);
            out.push({ file_name: name || rec.name, file_path: rec.path, mime_type: mime || rec.mime, size: rec.size, copy: true });
            continue;
        }
        throw new ApiError(400, 'VALIDATION_ERROR', tr('Mỗi tệp đính kèm cần upload_id hoặc file_path'));
    }
    return out;
}
