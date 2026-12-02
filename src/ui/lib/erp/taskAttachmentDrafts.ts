/**
 * Files picked as task attachments (the task drawer's <input type="file">) → attachment drafts that carry the file's
 * path on disk, which the ERP handler copies into the task (an employee's app uploads it to Boss first). Electron has
 * no File.path any more: the caller gets the path from the preload (`ipc.file.pathForFile`). A file without a path is
 * left out and named, instead of being saved as an attachment that only has a file name and opens nothing.
 */
import type { TaskAttachmentInput } from '../../../models/erp';

export interface TaskAttachmentDraft extends TaskAttachmentInput {
  id: string;
  previewUrl?: string;
}

/** What the drafts need from a picked File (kept this small so it is testable without a browser). */
export interface PickedFile {
  name: string;
  type: string;
  size: number;
}

export function draftsFromPickedFiles<F extends PickedFile>(
  files: readonly F[],
  deps: { pathOf: (file: F) => string; previewOf?: (file: F) => string | undefined; now?: number },
): { drafts: TaskAttachmentDraft[]; withoutPath: string[] } {
  const now = deps.now ?? Date.now();
  const drafts: TaskAttachmentDraft[] = [];
  const withoutPath: string[] = [];
  files.forEach((file, index) => {
    const filePath = deps.pathOf(file);
    if (!filePath) {
      withoutPath.push(file.name);
      return;
    }
    drafts.push({
      id: `new-${now}-${index}`,
      file_name: file.name,
      file_path: filePath,
      mime_type: file.type,
      size: file.size,
      previewUrl: file.type.startsWith('image/') && deps.previewOf ? deps.previewOf(file) : undefined,
    });
  });
  return { drafts, withoutPath };
}
