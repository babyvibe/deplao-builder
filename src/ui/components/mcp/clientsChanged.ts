/**
 * "The config file of an AI agent changed" (Deplao wrote or removed its entry): every list of the agents found on this computer
 * loads again. A tiny subscription list, not a store: only useMcpClients listens, only agentConfigActions announces.
 */
const listeners = new Set<() => void>();

/** Calls `listener` after every announcement. Returns the function that stops it. */
export function onClientsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyClientsChanged(): void {
  for (const listener of [...listeners]) listener();
}
