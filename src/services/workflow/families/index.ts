/**
 * Per-channel workflow node families that are not built into WorkflowEngineService (WhatsApp, Instagram, Facebook Page).
 * registerChannelWorkflowFamilies() runs once at startup from registerChannelIpcs() (electron/app/channelRuntimes.ts).
 */
import type { WorkflowNodeFamily } from '../WorkflowEngineService';
import { whatsappWorkflowFamily } from './whatsapp';
import { instagramWorkflowFamily } from './instagram';
import { facebookPageWorkflowFamily } from './facebookPage';

export const CHANNEL_WORKFLOW_FAMILIES: readonly WorkflowNodeFamily[] = [whatsappWorkflowFamily, instagramWorkflowFamily, facebookPageWorkflowFamily];

/** Idempotent: registering the same prefix again replaces the entry. */
export function registerChannelWorkflowFamilies(): void {
  // Loaded lazily: this file stays a plain data module for the tests and the UI-free checks
  const { registerWorkflowNodeFamily } = require('../WorkflowEngineService') as typeof import('../WorkflowEngineService');
  for (const family of CHANNEL_WORKFLOW_FAMILIES) registerWorkflowNodeFamily(family);
}
