/**
 * scopes.ts: from an MCP connection to an API principal (docs/mcp/design.md §5.1).
 *
 * The connection (toolsets, write switches, send mode) decides which API scopes its principal holds. The router still
 * checks scope + account on every operation, so a bug in a tool cannot go beyond what this file derives.
 * A final filter ALWAYS removes the scopes an AI agent must never hold (admin, account / employee / plugin /
 * webhook management, settings, integrations, AI assistants, campaigns, friend actions).
 */
import { API_SCOPES, isApiScope, type ApiScope, type Principal } from '../../api/types';
import { MCP_ERP_ROLES, type McpConnectionView, type McpErpRole, type McpWritePermissions } from '../../../shared/mcp/types';

/** Scope ids matched exactly. */
const FORBIDDEN_EXACT = [
    'admin', 'accounts:manage', 'contacts:write', 'campaigns:run',
    'employees:manage', 'plugins:manage', 'webhooks:manage',
] as const;

/** Scope families matched by prefix (every id of API_SCOPES that starts with one of them). */
const FORBIDDEN_PREFIXES = ['integrations:', 'settings:', 'ai:'] as const;

export function isForbiddenMcpScope(scope: string): boolean {
    return (FORBIDDEN_EXACT as readonly string[]).includes(scope)
        || FORBIDDEN_PREFIXES.some(prefix => scope.startsWith(prefix));
}

/** Every scope an MCP principal never holds: the forbidden list expanded against the scopes that really exist. */
export const MCP_FORBIDDEN_SCOPES: readonly ApiScope[] = API_SCOPES.map(s => s.id).filter(isForbiddenMcpScope);

type ScopeSource = Pick<McpConnectionView, 'toolsets' | 'write' | 'sendMode'>;

/**
 * Scopes of a connection:
 *  - always: accounts:read, chat:read, media:read
 *  - sendMode draft | ask | direct: chat:manage (draft_reply saves a draft; mark_as_read / labels stay behind write.chat_manage at tool level)
 *  - sendMode ask | direct: chat:send, media:write
 *  - write.chat_manage: chat:manage
 *  - contacts toolset: crm:read, contacts:read (+ crm:write with write.contacts or write.campaign_drafts)
 *  - erp toolset: erp:read (+ erp:write with write.erp)
 *  - workflow toolset: workflow:read (+ workflow:run with write.workflow, + workflow:write with write.workflow_drafts)
 *  - shop toolset: shop:read (prices, stock, orders, money received), shop:info (what the shop wrote for its AI assistant); the shop
 *    has no write scope
 *  - reports toolset: analytics:read
 * The drafts switches only reach create_workflow / create_campaign: no tool switches a workflow on or starts a campaign,
 * and campaigns:run stays forbidden below.
 */
export function deriveMcpScopes(conn: ScopeSource): Set<ApiScope> {
    const toolsets = new Set<string>(Array.isArray(conn.toolsets) ? conn.toolsets : []);
    const write = (conn.write && typeof conn.write === 'object' ? conn.write : {}) as Partial<McpWritePermissions>;
    const wanted = new Set<string>(['accounts:read', 'chat:read', 'media:read']);

    // draft_reply is listed in every mode except read-only, and saving a draft needs chat:manage.
    if (conn.sendMode === 'draft' || conn.sendMode === 'ask' || conn.sendMode === 'direct') wanted.add('chat:manage');
    if (conn.sendMode === 'ask' || conn.sendMode === 'direct') {
        wanted.add('chat:send');
        wanted.add('media:write');
    }
    if (write.chat_manage === true) wanted.add('chat:manage');

    if (toolsets.has('contacts')) {
        wanted.add('crm:read');
        wanted.add('contacts:read');
        if (write.contacts === true || write.campaign_drafts === true) wanted.add('crm:write');
    }
    if (toolsets.has('shop')) {
        wanted.add('shop:read');
        wanted.add('shop:info');
    }
    if (toolsets.has('erp')) {
        wanted.add('erp:read');
        if (write.erp === true) wanted.add('erp:write');
    }
    if (toolsets.has('workflow')) {
        wanted.add('workflow:read');
        if (write.workflow === true) wanted.add('workflow:run');
        if (write.workflow_drafts === true) wanted.add('workflow:write');
    }
    if (toolsets.has('reports')) wanted.add('analytics:read');

    // Final filter: only ids that really exist, never a forbidden one.
    const out = new Set<ApiScope>();
    for (const scope of wanted) {
        if (isApiScope(scope) && !isForbiddenMcpScope(scope)) out.add(scope);
    }
    return out;
}

/** ERP identity of a connection: like an API key (employeeId 'boss') but with the connection's own role, never owner / admin. */
function erpRoleOf(conn: Pick<McpConnectionView, 'erpRole'>): McpErpRole {
    return (MCP_ERP_ROLES as readonly string[]).includes(conn.erpRole) ? conn.erpRole : 'guest';
}

/** Principal of a verified connection (kind 'mcp', logged as `mcp:<id>`). */
export function buildMcpPrincipal(conn: McpConnectionView): Principal {
    return {
        kind: 'mcp',
        id: conn.id,
        name: conn.name,
        scopes: deriveMcpScopes(conn),
        // null = every account; anything that is not a list (malformed) denies every account.
        accountIds: conn.accountIds === null ? null : Array.isArray(conn.accountIds) ? conn.accountIds.map(id => String(id)) : [],
        rateLimitPerMin: Math.max(0, Math.floor(Number(conn.rateLimitPerMin) || 0)),
        erp: { employeeId: 'boss', role: erpRoleOf(conn) },
        allowedIps: null,
    };
}
