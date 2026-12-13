/**
 * Integrations Deplao no longer ships: the direct GHN / GHTK connections (shipping now goes through Ship Nhanh, which
 * carries GHN among other carriers). Connections and workflow steps saved by older versions stay in the user's data:
 * main hides the connections and never loads them, a saved step fails with retiredStepMessage() instead of being
 * skipped as an unknown node, and the workflow editor shows the same text. Pure: used by main and the renderer.
 */
import { tr } from '../i18n';

/** Integration type → name shown in messages. */
export const RETIRED_INTEGRATIONS: Readonly<Record<string, string>> = { ghn: 'GHN', ghtk: 'GHTK' };

export function isRetiredIntegrationType(type: unknown): boolean {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_INTEGRATIONS, type);
}

/** Name of the removed integration a workflow node type belongs to ('ghn.getTracking' → 'GHN'), else null. */
export function retiredIntegrationOfNode(nodeType: unknown): string | null {
  if (typeof nodeType !== 'string') return null;
  const prefix = nodeType.split('.')[0];
  return isRetiredIntegrationType(prefix) ? RETIRED_INTEGRATIONS[prefix] : null;
}

/** Run error of such a step, also shown in its config panel. */
export function retiredStepMessage(name: string): string {
  return tr('Đã bỏ kết nối {{name}} trực tiếp, bước này không chạy nữa. Giao hàng qua Ship Nhanh ở Công cụ → Tích hợp → Vận chuyển.', { name });
}
