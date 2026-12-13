/**
 * Address of a note image ("media/<account>/notes/…", relative to the data folder) for <img>: local-media on this machine (each
 * path segment encoded, so an uploaded file named "Báo giá #3.png" still loads), the Boss /api/media link on an employee machine.
 */
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { encodedLocalMediaUrl } from '../../../../shared/media/localMediaUrl';

export function noteImageUrl(storedPath: string, zaloId?: string): string {
  if (!storedPath) return '';
  if (useEmployeeStore.getState().mode === 'employee') return toLocalMediaUrl(storedPath, zaloId);
  return encodedLocalMediaUrl(storedPath);
}
