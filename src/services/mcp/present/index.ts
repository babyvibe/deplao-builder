/**
 * present/: how tool results look to an agent (docs/mcp/plan.md A6).
 *
 * Every read tool builds its text and its structured data with these helpers and returns them through `finish`, which is
 * the last pass: no machine path leaves Deplao, whatever a route or a new field puts in.
 */
import type { McpToolReturn } from '../tools/defineTool';
import { stripMachinePaths } from './paths';

export * from './time';
export * from './range';
export * from './html';
export * from './cursor';
export * from './truncate';
export * from './untrusted';
export * from './paths';
export * from './cards';
export * from './messages';
export * from './conversations';
export * from './contacts';
export * from './snippet';
export * from './passages';
export * from './longText';

/** The result of a tool, cleaned of machine paths in its text and its data. Extra blocks (images) pass through. */
export function finish<R extends McpToolReturn<any>>(result: R): R {
    const out: R = { ...result, text: stripMachinePaths(String(result.text ?? '')) };
    if (result.data !== undefined) out.data = stripMachinePaths(result.data);
    return out;
}
