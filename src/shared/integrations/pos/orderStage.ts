/**
 * Where an order stands, in one small vocabulary for every sales platform. Each platform has its own codes and wording
 * (shown as they are); the stage is what code and AI agents compare.
 */
export const ORDER_STAGES = [
  /** Placed, not confirmed yet. */
  'new',
  /** Confirmed, being packed or waiting for the carrier. */
  'processing',
  /** With the carrier. */
  'shipping',
  /** Delivered / finished. */
  'completed',
  'returning',
  'returned',
  'canceled',
  /** Could not be delivered or fulfilled. */
  'failed',
] as const;

export type OrderStage = typeof ORDER_STAGES[number];
