import React from 'react';
import { AlertIcon, BookIcon, CheckIcon, CloseIcon, FileTextIcon, PaperclipIcon } from '@/components/common/icons';
import { Spinner } from '@/components/common/PageLoading';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  isKnowledgeTextCut,
  KNOWLEDGE_FILE_MAX_CHARS,
  knowledgeTextCharCount,
  type UploadNote,
} from '../../../../shared/ai/knowledgeFile';

export interface KnowledgeFileItem {
  id: number;
  fileName: string;
  fileSize: number;
  contentText?: string;
}

export interface KnowledgeFilesCardProps {
  files: KnowledgeFileItem[];
  uploading: boolean;
  canUpload: boolean;
  notes?: UploadNote[];
  onClearNotes?: () => void;
  onUpload: () => void;
  onRemove: (fileId: number) => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function KnowledgeFilesCard({
  files,
  uploading,
  canUpload,
  notes,
  onClearNotes,
  onUpload,
  onRemove,
}: KnowledgeFilesCardProps) {
  const maxLabel = KNOWLEDGE_FILE_MAX_CHARS.toLocaleString(appLocale());

  return (
    <div>
      <h2 className="text-sm font-semibold text-foreground/80 mb-2 flex items-center gap-1.5">
        <BookIcon className="size-4 flex-shrink-0" />
        {tr('File kiến thức')}
      </h2>
      <div className="bg-card rounded-xl p-4 space-y-3">
        <p className="text-13 text-muted-foreground leading-relaxed">
          {tr('Deplao đọc chữ trong file và gửi kèm cho trợ lý mỗi lần trả lời, không gửi file gốc. Hỗ trợ PDF, Word, Excel, TXT, CSV... (tối đa {{max}} ký tự mỗi file). File scan hoặc ảnh chụp không có chữ để đọc.', { max: maxLabel })}
        </p>

        {files.length > 0 && (
          <div className="space-y-1.5">
            {files.map((f) => {
              const chars = knowledgeTextCharCount(f.contentText);
              const isCut = isKnowledgeTextCut(f.contentText);
              return (
                <div key={f.id} className="flex items-center gap-2 bg-muted/50 rounded-lg px-3 py-2 min-w-0">
                  <FileTextIcon className="size-4 text-muted-foreground flex-shrink-0" />
                  <span className="text-13 text-foreground flex-1 min-w-0 truncate" title={f.fileName}>
                    {f.fileName}
                  </span>
                  <span className="text-13 text-muted-foreground flex-shrink-0 tabular-nums">
                    {formatFileSize(f.fileSize)}
                  </span>
                  {chars > 0 ? (
                    isCut ? (
                      <span
                        className="inline-flex items-center gap-1 text-13 text-warning flex-shrink-0 whitespace-nowrap"
                        title={tr('{{count}} ký tự', { count: chars.toLocaleString(appLocale()) })}
                      >
                        <AlertIcon className="size-4 flex-shrink-0" />
                        <span>{tr('Chỉ dùng phần đầu file')}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-13 text-success flex-shrink-0 whitespace-nowrap">
                        <CheckIcon className="size-4 flex-shrink-0" />
                        <span>{tr('{{count}} ký tự', { count: chars.toLocaleString(appLocale()) })}</span>
                      </span>
                    )
                  ) : (
                    <span className="inline-flex items-center gap-1 text-13 text-warning flex-shrink-0 whitespace-nowrap">
                      <AlertIcon className="size-4 flex-shrink-0" />
                      <span>{tr('Trợ lý không đọc được file này')}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemove(f.id)}
                    aria-label={tr('Xoá file {{name}}', { name: f.fileName })}
                    title={tr('Xoá file')}
                    className="size-7 flex items-center justify-center rounded-md text-muted-foreground hover:text-red-400 hover:bg-muted transition-colors flex-shrink-0"
                  >
                    <CloseIcon className="size-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {notes && notes.length > 0 && (
          <div role="status" className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2">
            <div className="flex-1 min-w-0 space-y-1">
              {notes.map((note, idx) => (
                <div
                  key={idx}
                  className={`flex items-start gap-1.5 text-13 leading-relaxed ${
                    note.kind === 'error' ? 'text-destructive' : 'text-warning'
                  }`}
                >
                  <AlertIcon className="size-4 flex-shrink-0 mt-0.5" />
                  <span className="min-w-0 break-words">{note.text}</span>
                </div>
              ))}
            </div>
            {onClearNotes && (
              <button
                type="button"
                onClick={onClearNotes}
                aria-label={tr('Ẩn')}
                title={tr('Ẩn')}
                className="size-7 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0"
              >
                <CloseIcon className="size-4" />
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onUpload}
          disabled={uploading || !canUpload}
          className="w-full py-2.5 border-2 border-dashed border-input hover:border-blue-500 rounded-lg text-13 text-muted-foreground hover:text-blue-400 transition-colors disabled:opacity-50 press flex items-center justify-center gap-1.5"
        >
          {uploading ? (
            <>{trx('<0/> Đang tải...', { 0: <Spinner size={3} /> })}</>
          ) : canUpload ? (
            <>{trx('<0/> Chọn file để tải lên', { 0: <PaperclipIcon className="size-4 inline" /> })}</>
          ) : (
            tr('Lưu trợ lý trước')
          )}
        </button>
      </div>
    </div>
  );
}

export default KnowledgeFilesCard;
