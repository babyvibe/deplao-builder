/**
 * index.ts of the MCP tools: the tool list and the provider McpPlatform serves.
 *
 * A tool lives in its own file under tools/ (defineTool) and is added to MCP_TOOLS; nothing else needs to change.
 * Read tools: accounts.ts, chat.ts, attachment.ts (opens a file), contacts.ts. Write tools: chatWrite.ts (draft, send with approval, react, read marks, labels)
 * and add_contact_note in contacts.ts. erp.ts (tasks, calendar), workflow.ts (list, run with approval) and reports.ts (get_report) belong to the
 * toolsets of the same names, shop.ts (prices, stock, orders, money received) to "shop": the registry lists them only for a
 * connection that switched that toolset on.
 * Create tools make something new that stays switched off until the person turns it on: workflowCreate.ts (a workflow, OFF) and
 * campaigns.ts (a draft campaign). Each needs its own write switch (access 'create').
 */
import type { McpToolProvider } from '../contracts';
import { listAccountsTool } from './accounts';
import { campaignTools } from './campaigns';
import { chatTools } from './chat';
import { chatWriteTools } from './chatWrite';
import { contactTools } from './contacts';
import type { McpTool } from './defineTool';
import { erpTools } from './erp';
import { McpToolRegistry, type McpToolRegistryOptions } from './registry';
import { reportTools } from './reports';
import { shopTools } from './shop';
import { workflowTools } from './workflow';
import { workflowCreateTools } from './workflowCreate';

export const MCP_TOOLS: McpTool[] = [
    listAccountsTool, ...chatTools, ...chatWriteTools, ...contactTools, ...campaignTools, ...shopTools, ...erpTools, ...workflowTools,
    ...workflowCreateTools, ...reportTools,
];

export interface CreateToolProviderOptions extends McpToolRegistryOptions {
    /** Replaces MCP_TOOLS (tests). */
    tools?: readonly McpTool[];
}

export function createToolProvider(options: CreateToolProviderOptions = {}): McpToolProvider {
    return new McpToolRegistry(options.tools ?? MCP_TOOLS, options);
}

export { defineTool } from './defineTool';
export type { McpTool, McpToolContext, McpToolReturn, McpToolSpec } from './defineTool';
export { McpToolRegistry, isToolVisible, MCP_TOOL_NAME_RE } from './registry';
export type { McpToolRegistryOptions } from './registry';
export { InProcessApiCaller, unwrapApi, unwrapApiPaged, mapLimit } from './apiCaller';
export type { ApiInvoker, ApiPage, UploadSink, UploadedFile } from './apiCaller';
export { makeChatWriteTools, chatWriteTools } from './chatWrite';
export type { ChatWriteOptions } from './chatWrite';
export { makeWorkflowTools, workflowTools } from './workflow';
export type { WorkflowToolOptions } from './workflow';
export { workflowCreateTools } from './workflowCreate';
export { campaignTools } from './campaigns';
export { APPROVAL_WAIT_CAP_MS } from './support';
export { McpToolError, McpApiError, explainError, textResult, errorResult } from './errors';
