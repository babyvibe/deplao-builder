import type { McpIpcFail, McpIpcResult } from '../../../shared/mcp/types';

/**
 * True when an ipc.mcp call answered { success: false, error, code? }.
 * The renderer is compiled without strictNullChecks, where `if (res.success) … else res.error` does not narrow the
 * else branch; a type predicate narrows both branches in every mode.
 */
export function isMcpFail<T>(res: McpIpcResult<T>): res is McpIpcFail {
  return res.success === false;
}

export function failureText(e: unknown, fallback: string): string {
  return (e as { message?: string } | null)?.message || fallback;
}
