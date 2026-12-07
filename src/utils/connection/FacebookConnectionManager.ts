/**
 * FacebookConnectionManager.ts
 * Similar to ConnectionManager.ts for Zalo
 * Single Source of Truth for all Facebook connections
 */

import { FacebookService } from '../../services/facebook/FacebookService';
import Logger from '../Logger';

class FacebookConnectionManager {
  private static connections = new Map<string, FacebookService>();

  /**
   * Get or create a FacebookService instance
   * If an instance with this accountId already exists → return the existing instance
   */
  public static async getOrCreate(accountId: string, cookie: string, proxyId?: number | null): Promise<FacebookService> {
    if (this.connections.has(accountId)) {
      const existing = this.connections.get(accountId)!;
      if (proxyId !== undefined) existing.setProxy(proxyId);
      // The status flag can remain `connected` after MQTT has gone away. Always
      // drive a reused instance through its real transport check; callers must
      // never receive a stale service that only becomes usable after a manual
      // dashboard reconnect.
      try {
        const ready = await existing.ensureConnected();
        if (!ready) {
          Logger.warn(`[FacebookConnectionManager] transport not ready for ${accountId}`);
        }
      } catch (err: any) {
        Logger.warn(`[FacebookConnectionManager] ensureConnected failed for ${accountId}: ${err?.message || err}`);
      }
      return existing;
    }
    const service = await FacebookService.getInstance(accountId, cookie, proxyId);
    this.connections.set(accountId, service);
    return service;
  }

  /**
   * Get the existing instance (does not create a new one)
   */
  public static get(accountId: string): FacebookService | null {
    return this.connections.get(accountId) || null;
  }

  /** Every running account, connected or not (the reconnect after the computer wakes up looks at all of them). */
  public static entries(): Array<[string, FacebookService]> {
    return Array.from(this.connections.entries());
  }

  /**
   * Disconnect 1 account
   */
  public static async disconnect(accountId: string): Promise<void> {
    const service = this.connections.get(accountId);
    if (service) {
      await service.disconnect();
      await FacebookService.removeInstance(accountId);
      this.connections.delete(accountId);
      Logger.log(`[FacebookConnectionManager] Disconnected: ${accountId}`);
    }
  }

  /**
   * Disconnect all connections
   */
  public static async disconnectAll(): Promise<void> {
    const ids = Array.from(this.connections.keys());
    await Promise.allSettled(ids.map(id => this.disconnect(id)));
    Logger.log(`[FacebookConnectionManager] All disconnected`);
  }

  /**
   * Get all connected account IDs
   */
  public static getConnectedIds(): string[] {
    return Array.from(this.connections.entries())
      .filter(([, svc]) => svc.isConnected())
      .map(([id]) => id);
  }

  /**
   * Health check all connections
   */
  public static async healthCheckAll(): Promise<Array<{
    accountId: string;
    alive: boolean;
    listenerConnected: boolean;
    reason?: string;
  }>> {
    const results = await Promise.allSettled(
      Array.from(this.connections.entries()).map(async ([id, svc]) => {
        const health = await svc.checkHealth();
        return { accountId: id, ...health };
      })
    );

    return results.map((r, i) => {
      const id = Array.from(this.connections.keys())[i];
      if (r.status === 'fulfilled') return r.value;
      return { accountId: id, alive: false, listenerConnected: false, reason: 'check_failed' };
    });
  }
}

export default FacebookConnectionManager;

