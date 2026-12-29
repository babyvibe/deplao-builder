/**
 * Channel action modules of the public API, one line per channel (see ./registry.ts).
 */
import type { ChannelActionModule } from './registry';
import { whatsappActions } from './whatsapp';
import { instagramActions } from './instagram';
import { facebookPageActions } from './facebookPage';

export const CHANNEL_ACTION_MODULES: ChannelActionModule[] = [
  whatsappActions,
  instagramActions,
  facebookPageActions,
];
