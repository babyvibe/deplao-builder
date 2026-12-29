/**
 * Shared MCP types (main + renderer). Pure data, no Electron / Node imports.
 *
 * Contract between the MCP server (src/services/mcp), its IPC (electron/ipc/mcp) and the
 * Tools → AI agents (MCP) page (src/ui/components/mcp). Add fields; do not rename or remove them.
 * Design: docs/mcp/design.md, tool list: docs/mcp/tools.md.
 */

// ─── Toolsets and permissions ────────────────────────────────────────────────

/** Tool groups a connection can turn on. "general" (list_accounts) is always on and not stored. */
export const MCP_TOOLSETS = ['chat', 'contacts', 'shop', 'erp', 'workflow', 'reports'] as const;
export type McpToolsetId = typeof MCP_TOOLSETS[number];

/** Toolsets on for a new connection. */
export const MCP_DEFAULT_TOOLSETS: McpToolsetId[] = ['chat', 'contacts'];

/**
 * How a connection may send messages.
 * none   = read only (no chat write tools at all)
 * draft  = draft_reply only, the person presses Send (used when an input names no mode)
 * ask    = send_message / react_to_message, every message waits for approval in Deplao
 * direct = send without asking (red warning in the UI; preselected in the connect dialog, see formModel.ts)
 */
export const MCP_SEND_MODES = ['none', 'draft', 'ask', 'direct'] as const;
export type McpSendMode = typeof MCP_SEND_MODES[number];
export const MCP_DEFAULT_SEND_MODE: McpSendMode = 'draft';

/** Extra write switches (all off by default). */
export interface McpWritePermissions {
    /** mark_as_read, update_conversation_labels */
    chat_manage: boolean;
    /** add_contact_note */
    contacts: boolean;
    /** create_task, update_task, create_calendar_event */
    erp: boolean;
    /** run_workflow */
    workflow: boolean;
    /** create_workflow: a new workflow is always switched off, the person turns it on in Deplao */
    workflow_drafts: boolean;
    /** create_campaign: a new campaign is always a draft, the person starts it in Deplao */
    campaign_drafts: boolean;
}

export const MCP_DEFAULT_WRITE: McpWritePermissions = {
    chat_manage: false, contacts: false, erp: false, workflow: false, workflow_drafts: false, campaign_drafts: false,
};

/** Every write switch, in the order the permission form lists them. */
export const MCP_WRITE_KEYS = Object.keys(MCP_DEFAULT_WRITE) as (keyof McpWritePermissions)[];

/** ERP identity of a connection. Never owner / admin. */
export const MCP_ERP_ROLES = ['manager', 'member', 'guest'] as const;
export type McpErpRole = typeof MCP_ERP_ROLES[number];

export type McpConnectionSource = 'local' | 'oauth' | 'remote_header';

// ─── Connections ─────────────────────────────────────────────────────────────

/** Agent seen on the latest call (legacy clients send clientInfo, new ones only a User-Agent). */
export interface McpLastClient {
    name?: string;
    version?: string;
    userAgent?: string;
    protocolVersion?: string;
    /** epoch ms */
    at: number;
}

/** What the renderer sees. Never contains the token or its hash. */
export interface McpConnectionView {
    id: string;
    name: string;
    /** Catalog id of the agent picked when the connection was made ('claude-desktop', 'cursor', 'other'…). */
    clientId: string;
    /** First characters of the token, to tell tokens apart ("dpm_AbC1…"). */
    tokenPrefix: string;
    toolsets: McpToolsetId[];
    write: McpWritePermissions;
    sendMode: McpSendMode;
    /** null = every account; array = only these account ids. */
    accountIds: string[] | null;
    erpRole: McpErpRole;
    /** 0 = no limit (default). */
    rateLimitPerMin: number;
    source: McpConnectionSource;
    lastClient: McpLastClient | null;
    /** epoch ms */
    createdAt: number;
    lastUsedAt: number | null;
    lastUsedIp: string | null;
    expiresAt: number | null;
    revokedAt: number | null;
}

/** Create / edit form. Every field optional on update. */
export interface McpConnectionInput {
    name: string;
    clientId: string;
    toolsets: McpToolsetId[];
    write: McpWritePermissions;
    sendMode: McpSendMode;
    accountIds: string[] | null;
    erpRole: McpErpRole;
    rateLimitPerMin: number;
    /** epoch ms, null = never */
    expiresAt: number | null;
}

// ─── Server status and settings ──────────────────────────────────────────────

export const MCP_SETTING_DEFAULTS = {
    mcp_enabled: '0',
    mcp_port: '9920',
    mcp_allow_lan: '0',
    mcp_remote_enabled: '0',
    mcp_approval_wait_s: '45',
    mcp_approval_expire_min: '15',
    mcp_log_retention_days: '30',
} as const;
export type McpSettingKey = keyof typeof MCP_SETTING_DEFAULTS;
export const MCP_SETTING_KEYS = Object.keys(MCP_SETTING_DEFAULTS) as McpSettingKey[];

export const MCP_DEFAULT_PORT = 9920;
/** Path of the MCP endpoint on the local listener. */
export const MCP_PATH = '/mcp';

export type McpServerErrorCode = 'PORT_IN_USE' | 'LISTEN_FAILED' | 'EMPLOYEE_MACHINE' | 'REMOTE_WORKSPACE';

export interface McpStatus {
    /** mcp_enabled setting */
    enabled: boolean;
    /** listener is open */
    running: boolean;
    port: number;
    /** http://127.0.0.1:<port>/mcp */
    url: string;
    allowLan: boolean;
    error: { code: McpServerErrorCode; message: string } | null;
    /** connections not revoked and not expired */
    connections: number;
    /** connections used in the last 5 minutes */
    activeConnections: number;
    /** approvals waiting (phase B) */
    pendingApprovals: number;
    settings: Record<McpSettingKey, string>;
    /**
     * How a stdio-only agent (Claude Desktop config, old clients) starts the bridge on this machine
     * (resources/mcp/deplao-mcp.cjs). Never contains a token: the UI adds DEPLAO_MCP_TOKEN.
     * null when the bridge file is not packaged with this build.
     */
    stdioBridge: { command: string; args: string[]; env: Record<string, string> } | null;
}

// ─── Tool call log (no message content, no token) ────────────────────────────

export type McpCallOutcome = 'ok' | 'error' | 'pending' | 'approved' | 'declined' | 'expired';

export interface McpToolCallLog {
    id: number;
    /** epoch ms */
    at: number;
    connectionId: string;
    connectionName: string;
    /** Name the calling agent gave itself for this call; null when unknown (the UI then shows the connection name). */
    clientName: string | null;
    tool: string;
    accountId: string | null;
    threadId: string | null;
    outcome: McpCallOutcome;
    errorCode: string | null;
    tookMs: number;
    /** The message that went out (send_message). */
    messageId: string | null;
    /** Read from the chat when the log is listed (services/mcp/audit/logChats); absent when the conversation is not in Deplao. */
    chat?: McpLogChat;
}

/** The conversation of a log row as it is now. Nothing of a conversation hidden with a PIN: no name, no message. */
export interface McpLogChat {
    name: string | null;
    isGroup: boolean;
    hidden: boolean;
    /** What the agent said, as the chat keeps it (the fields messageRowPreview reads). */
    message: { msg_type: string; content: string; attachments: string; channel: string; is_recalled: number } | null;
}

// ─── Approvals: messages (send_message) and workflow runs (run_workflow) ─────

/** 'sent' = carried out: the message went out, or the workflow ran. */
export type McpApprovalStatus = 'pending' | 'sent' | 'declined' | 'expired' | 'failed';

export interface McpApprovalAttachmentView {
    name: string;
    mime: string;
    size: number;
    /** small data: URL preview for images only */
    previewDataUrl?: string;
}

/** One step of a workflow on its approval card. */
export interface McpApprovalWorkflowStep {
    /** Node type ('zalo.sendMessage', 'logic.condition'…), drawn with the workflow editor's icon. */
    type: string;
    label: string;
}

/** What the card of a workflow run shows. */
export interface McpApprovalWorkflowView {
    workflowId: string;
    name: string;
    description: string;
    /** What the run starts from. */
    trigger: 'manual' | 'api';
    /** Channel the workflow is built for ('zalo' | 'facebook' | 'telegram' …). */
    channel: string;
    /** Accounts the workflow works on; empty = every account. */
    accountIds: string[];
    /** The first steps in run order, triggers left out. */
    steps: McpApprovalWorkflowStep[];
    /** Every step, triggers left out. */
    stepCount: number;
    /** What the agent hands to the trigger, as short previews. */
    input: Array<{ key: string; value: string }>;
    /** Input fields not shown. */
    inputMore: number;
}

/** How an approved workflow run ended, for its card. */
export interface McpWorkflowRunSummary {
    status: 'success' | 'partial' | 'error' | 'unknown';
    /** Steps that failed. */
    failedSteps: number;
    /** Label of the first failed step. */
    failedStep?: string;
    /** Why the run stopped, or why the first step failed (one line, may be empty). */
    error?: string;
}

/**
 * A request waiting for the person. kind 'message' (default): account, thread, text and attachments describe the message.
 * kind 'workflow': `workflow` describes the run; the message fields are empty and `channel` is the workflow's channel.
 */
export interface McpApprovalView {
    id: string;
    /** Absent on messages. */
    kind?: 'message' | 'workflow';
    workflow?: McpApprovalWorkflowView;
    connectionId: string;
    connectionName: string;
    clientId: string;
    accountId: string;
    accountName: string;
    /** 'zalo' | 'facebook' | 'telegram_user' | 'telegram_bot' | 'whatsapp' | 'instagram' | 'facebook_page' */
    channel: string;
    threadId: string;
    threadName: string;
    threadAvatar: string | null;
    isGroup: boolean;
    /** Only when true: a public reply under a post (comments of a Facebook Page). */
    isPublic?: boolean;
    text: string;
    attachments: McpApprovalAttachmentView[];
    replyToMessageId: string | null;
    /** epoch ms */
    createdAt: number;
    expiresAt: number;
}

export type McpApprovalDecision =
    | { id: string; approve: true; /** edited text, if the person changed it */ text?: string }
    | { id: string; approve: false; /** optional reason returned to the agent */ note?: string };

// ─── IPC ─────────────────────────────────────────────────────────────────────

/** invoke channels (renderer → main). Every handler returns { success: true, … } or { success: false, error, code? }. */
export const MCP_IPC = {
    status: 'mcp:status',
    setEnabled: 'mcp:setEnabled',
    setSetting: 'mcp:settings:set',
    connectionsList: 'mcp:connections:list',
    connectionsCreate: 'mcp:connections:create',
    connectionsUpdate: 'mcp:connections:update',
    connectionsRevoke: 'mcp:connections:revoke',
    connectionsRotate: 'mcp:connections:rotate',
    connectionsRevokeAll: 'mcp:connections:revokeAll',
    logsList: 'mcp:logs:list',
    clientsList: 'mcp:clients:list',
    clientsSaveMcpb: 'mcp:clients:saveMcpb',
    clientsOpenLink: 'mcp:clients:openLink',
    clientsConfigure: 'mcp:clients:configure',
    clientsUnconfigure: 'mcp:clients:unconfigure',
    approvalsList: 'mcp:approvals:list',
    approvalsDecide: 'mcp:approvals:decide',
} as const;

/** push events (main → renderer). BOSS_ONLY in relayChannels.ts. */
export const MCP_EVENTS = {
    /** payload: McpStatus */
    statusChanged: 'mcp:statusChanged',
    /** payload: { connectionId: string; lastClient: McpLastClient } (first call, or new agent name/version) */
    connectionSeen: 'mcp:connectionSeen',
    /** payload: McpApprovalView */
    approvalRequested: 'mcp:approvalRequested',
    /** payload: { id: string; status: McpApprovalStatus } */
    approvalResolved: 'mcp:approvalResolved',
} as const;

/**
 * Why Deplao will not touch the config file of an agent: it cannot be read (as JSON, or as TOML for ChatGPT), is a link, is huge,
 * is not an object (JSON), or keeps its servers in a form Deplao does not edit ('layout', TOML: `mcp_servers = { ... }`, dotted
 * keys, [[mcp_servers]]).
 */
export type McpConfigError = 'parse' | 'symlink' | 'too_large' | 'not_object' | 'layout';

/**
 * What mcp:clients:list says about one agent on this machine. Only the agents Deplao can write the config of are listed
 * (src/services/mcp/clients/autoConfigure.ts); "installed" means the agent's own folder exists, no program is ever started.
 */
export interface McpClientDetect {
    id: string;
    installed: boolean;
    /** The config file has a "deplao" entry. */
    configured?: boolean;
    /** The file Deplao reads and writes for this agent, the home folder shown as "~". Only for an installed agent. */
    configFile?: string;
    /** Deplao can write the config of this agent (mcp:clients:configure), whether it is installed or not. */
    autoConfig?: boolean;
    /** Set when the config file is there but Deplao will not touch it; `configured` is then false (unknown). */
    configError?: McpConfigError;
}

type McpIpcOk<T> = { success: true } & T;
export type McpIpcFail = { success: false; error: string; code?: string };
export type McpIpcResult<T> = McpIpcOk<T> | McpIpcFail;

/**
 * Request / response of every MCP_IPC channel.
 * setEnabled / settings:set answer with the new status even when the listener failed (status.error tells why).
 */
export interface McpIpcContract {
    'mcp:status': { req: void; res: McpIpcResult<{ status: McpStatus }> };
    'mcp:setEnabled': { req: { enabled: boolean }; res: McpIpcResult<{ status: McpStatus }> };
    'mcp:settings:set': { req: { key: McpSettingKey; value: string }; res: McpIpcResult<{ status: McpStatus }> };
    'mcp:connections:list': { req: { includeRevoked?: boolean }; res: McpIpcResult<{ connections: McpConnectionView[] }> };
    'mcp:connections:create': { req: McpConnectionInput; res: McpIpcResult<{ connection: McpConnectionView; token: string }> };
    'mcp:connections:update': { req: { id: string; patch: Partial<McpConnectionInput> }; res: McpIpcResult<{ connection: McpConnectionView }> };
    'mcp:connections:revoke': { req: { id: string }; res: McpIpcResult<{}> };
    'mcp:connections:rotate': { req: { id: string }; res: McpIpcResult<{ connection: McpConnectionView; token: string }> };
    'mcp:connections:revokeAll': { req: void; res: McpIpcResult<{ count: number }> };
    /** `sent: true` = only the messages that went out. */
    'mcp:logs:list': {
        req: { connectionId?: string; limit?: number; sinceMs?: number; sent?: boolean };
        res: McpIpcResult<{ logs: McpToolCallLog[] }>;
    };
    'mcp:clients:list': { req: void; res: McpIpcResult<{ clients: McpClientDetect[] }> };
    /**
     * Builds the Claude Desktop package (.mcpb, never holds a token), saves it in the Downloads folder as "Deplao.mcpb"
     * ("Deplao (2).mcpb"... when taken) and opens it. `opened: false` = no program took the file: it is shown in its folder.
     * Failures: BRIDGE_MISSING (no stdio bridge in this build), SAVE_FAILED.
     */
    'mcp:clients:saveMcpb': { req: void; res: McpIpcResult<{ fileName: string; opened: boolean }> };
    /**
     * Opens an install link (Cursor, VS Code, LM Studio) in the operating system. Only the links of the agent's own scheme and
     * path are opened (src/services/mcp/clients/deeplinks.ts). The link carries the token: it is never logged or echoed.
     * Failures: LINK_NOT_ALLOWED, OPEN_FAILED (no program for the scheme).
     */
    'mcp:clients:openLink': { req: { agentId: string; link: string }; res: McpIpcResult<{}> };
    /**
     * Adds (or replaces) the "deplao" entry in the config file of an agent found on this machine (Claude Desktop, Claude Code,
     * Cursor, VS Code Copilot, Gemini CLI, Antigravity, ChatGPT, Windsurf, Cline, Zed, LM Studio). The main process builds the entry from its own status and picks the file
     * itself: the request carries the agent id and the connection's token, never a path or an entry. The token must belong to an
     * active connection. The old file is copied to "<name>.deplao-backup" first; the answer is the agent's new state.
     * Failures: NOT_SUPPORTED, NOT_INSTALLED, INVALID_TOKEN, BRIDGE_MISSING (Claude Desktop, no stdio bridge in this build),
     * CONFIG_INVALID (does not parse, or not an object), CONFIG_SYMLINK, CONFIG_TOO_LARGE, WRITE_FAILED. No text holds a path or the token.
     */
    'mcp:clients:configure': { req: { agentId: string; token: string }; res: McpIpcResult<{ client: McpClientDetect }> };
    /** Removes only the "deplao" entry (backup first). No entry is a success that changes nothing. Same failures as configure, minus the token ones. */
    'mcp:clients:unconfigure': { req: { agentId: string }; res: McpIpcResult<{ client: McpClientDetect }> };
    'mcp:approvals:list': { req: void; res: McpIpcResult<{ approvals: McpApprovalView[] }> };
    /**
     * status 'failed' = approved, but the send or the run itself failed; `error` says why (returned to the agent). `run` = how
     * an approved workflow run ended.
     */
    'mcp:approvals:decide': {
        req: McpApprovalDecision;
        res: McpIpcResult<{ status: McpApprovalStatus; error?: string; code?: string; run?: McpWorkflowRunSummary }>;
    };
}

// ─── Token format ────────────────────────────────────────────────────────────

/** MCP tokens: "dpm_" + 43 base62 chars (API keys use "dpk_"). */
export const MCP_TOKEN_PREFIX = 'dpm_';
export const MCP_TOKEN_RE = /^dpm_[A-Za-z0-9]{43}$/;
