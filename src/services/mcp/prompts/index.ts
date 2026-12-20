/**
 * prompts/index.ts: the prompt provider McpPlatform serves (docs/mcp/tools.md §4).
 *
 * A prompt names tools the agent has to call, so it is listed only when this connection can see every tool it needs
 * (same visibility rule as tools/list: toolset, send mode, write switches, scopes). A prompt that is hidden answers like
 * one that does not exist.
 */
import type {
    McpCallContext, McpPromptDescriptor, McpPromptProvider, McpPromptResult, McpRequestAuth,
} from '../contracts';
import { MCP_TOOLS } from '../tools';
import type { McpTool } from '../tools/defineTool';
import { isToolVisible } from '../tools/registry';
import { PROMPT_DEFINITIONS, type PromptDefinition } from './definitions';

export { PROMPT_DEFINITIONS, parseLimit, cleanPromptArg, DEFAULT_REPLY_LIMIT, DEFAULT_UNREAD_SINCE, MAX_REPLY_LIMIT } from './definitions';
export type { PromptDefinition, PromptEnv } from './definitions';

export interface CreatePromptProviderOptions {
    /** The tools the visibility check looks at. Default MCP_TOOLS (tests pass their own list). */
    tools?: readonly McpTool[];
    /** Replaces the three built-in prompts (tests). */
    definitions?: readonly PromptDefinition[];
    now?: () => number;
}

export function createPromptProvider(options: CreatePromptProviderOptions = {}): McpPromptProvider {
    const tools = options.tools ?? MCP_TOOLS;
    const definitions = options.definitions ?? PROMPT_DEFINITIONS;
    const now = options.now ?? (() => Date.now());

    const visibleTools = (auth: McpRequestAuth): Set<string> => {
        const names = new Set<string>();
        for (const tool of tools) {
            if (isToolVisible(tool, auth)) names.add(tool.name);
        }
        return names;
    };
    const listed = (definition: PromptDefinition, visible: ReadonlySet<string>): boolean =>
        definition.needs.every(name => visible.has(name));

    return {
        list(auth: McpRequestAuth): McpPromptDescriptor[] {
            const visible = visibleTools(auth);
            return definitions.filter(definition => listed(definition, visible)).map(definition => {
                let title = definition.name;
                try { title = definition.title() || definition.name; } catch { /* a failing tr() must not hide the prompt */ }
                return {
                    name: definition.name,
                    title,
                    description: definition.description,
                    arguments: definition.arguments.map(argument => ({ ...argument })),
                };
            });
        },

        async get(name: string, args: Record<string, string>, ctx: McpCallContext): Promise<McpPromptResult | null> {
            const definition = definitions.find(item => item.name === name);
            if (!definition) return null;
            const visible = visibleTools(ctx.auth);
            if (!listed(definition, visible)) return null;
            const text = definition.build(args && typeof args === 'object' ? args : {}, { now: now(), has: tool => visible.has(tool) });
            return {
                description: definition.description,
                messages: [{ role: 'user', content: { type: 'text', text } }],
            };
        },
    };
}
