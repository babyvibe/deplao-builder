/**
 * Per-channel workflow node families that are not built into WorkflowEngineService (WhatsApp, Instagram).
 * registerChannelWorkflowFamilies() runs once at startup from registerChannelIpcs() (electron/app/channelRuntimes.ts).
 */
import type { WorkflowNodeFamily } from '../WorkflowEngineService';
import { whatsappWorkflowFamily } from './whatsapp';
import { instagramWorkflowFamily } from './instagram';

export const CHANNEL_WORKFLOW_FAMILIES: readonly WorkflowNodeFamily[] = [whatsappWorkflowFamily, instagramWorkflowFamily];

/** Idempotent: registering the same prefix again replaces the entry. */
export function registerChannelWorkflowFamilies(): void {
  // Loaded lazily: this file stays a plain data module for the tests and the UI-free checks
  const { registerWorkflowNodeFamily } = require('../WorkflowEngineService') as typeof import('../WorkflowEngineService');
  for (const family of CHANNEL_WORKFLOW_FAMILIES) registerWorkflowNodeFamily(family);
}
