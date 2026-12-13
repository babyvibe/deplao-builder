/**
 * Ship Nhanh scope of an employee command.
 * The shop server attaches `_scope` to an employee's integration command; this machine (the shop server)
 * enforces it: only pages of assigned accounts, and a few actions are boss-only.
 * `withNhanhShipScope` overwrites any `_scope` the employee sends itself.
 */
import { NHANH_SHIP_TYPE } from '../../../shared/integrations/nhanhship/constants';
import type { NhanhShipPage } from '../../../shared/integrations/nhanhship/types';

export interface ShipScopePayload {
  employeeId?: string;
  employeeName?: string;
  accountIds?: string[];
}

export interface ResolvedShipScope {
  isEmployee: boolean;
  employeeId: string;
  employeeName: string;
  accountIds: string[];
  /** null = this is the shop machine, every page is allowed. */
  allowedAccountIds(): string[] | null;
  allowedPageIds(pages: readonly NhanhShipPage[]): string[];
}

function normalizeIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => String(id ?? '').trim()).filter(Boolean))];
}

export function resolveShipScope(params: Record<string, any> | null | undefined): ResolvedShipScope {
  const raw = params?._scope;
  const isEmployee = !!raw && typeof raw === 'object';
  const payload: ShipScopePayload = isEmployee ? raw : {};
  const accountIds = normalizeIds(payload.accountIds);
  return {
    isEmployee,
    employeeId: String(payload.employeeId || ''),
    employeeName: String(payload.employeeName || ''),
    accountIds,
    allowedAccountIds: () => (isEmployee ? accountIds : null),
    allowedPageIds: (pages) => {
      if (!isEmployee) return pages.map((page) => page.pageId);
      const allowed = new Set(accountIds);
      return pages.filter((page) => allowed.has(String(page.accountId))).map((page) => page.pageId);
    },
  };
}

export function filterPages(scope: ResolvedShipScope, pages: readonly NhanhShipPage[] | null | undefined): NhanhShipPage[] {
  const list = [...(pages || [])];
  if (!scope.isEmployee) return list;
  const allowed = new Set(scope.accountIds);
  return list.filter((page) => allowed.has(String(page.accountId)));
}

export function accountAllowed(scope: ResolvedShipScope, accountId: unknown): boolean {
  if (!scope.isEmployee) return true;
  return scope.accountIds.includes(String(accountId ?? '').trim());
}

export function assertPageAllowed(scope: ResolvedShipScope, pages: readonly NhanhShipPage[] | null | undefined, pageId: unknown): boolean {
  if (!scope.isEmployee) return true;
  const id = String(pageId ?? '').trim();
  return !!id && scope.allowedPageIds(pages || []).includes(id);
}

/** Actions only the shop machine may run (see the adapter table). */
export const BOSS_ONLY_SHIP_ACTIONS: ReadonlySet<string> = new Set([
  'attachPage',
  'updatePage',
  'detachPage',
  'addSenderAddress',
  'replaceSenderAddress',
  'saveLocationSettings',
]);

export interface RelayEmployeeLike {
  employee_id: string;
  display_name?: string;
  assigned_accounts?: string[];
}

/**
 * HttpRelayService.executeProxyAction: before forwarding `integration:execute(ByType)` for a Ship Nhanh connection,
 * overwrite `params.params._scope` with the authenticated employee's own scope (never merge what the employee sent).
 * Pure; returns the same object for non-Ship channels.
 */
export function withNhanhShipScope(
  channel: string,
  params: any,
  employee: RelayEmployeeLike | null | undefined,
  typeOfIntegrationId?: (id: string) => string | null | undefined,
): any {
  if (!params || typeof params !== 'object') return params;
  let isShip = false;
  if (channel === 'integration:executeByType') {
    isShip = params.type === NHANH_SHIP_TYPE;
  } else if (channel === 'integration:execute') {
    try {
      isShip = typeOfIntegrationId?.(String(params.id ?? '')) === NHANH_SHIP_TYPE;
    } catch {
      isShip = false;
    }
  }
  if (!isShip) return params;

  const actionParams = params.params && typeof params.params === 'object' ? params.params : {};
  const scope: ShipScopePayload = {
    employeeId: String(employee?.employee_id ?? ''),
    employeeName: String(employee?.display_name ?? ''),
    accountIds: normalizeIds(employee?.assigned_accounts),
  };
  return { ...params, params: { ...actionParams, _scope: scope } };
}
