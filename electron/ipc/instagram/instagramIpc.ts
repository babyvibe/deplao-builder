/**
 * instagramIpc.ts: every IPC handler of the Instagram channel ('ig:*'), registered once from CHANNEL_IPC_REGISTRARS
 * (electron/app/channelRuntimes.ts). Login / session handlers live in instagramLoginIpc.ts, chat handlers in instagramChatIpc.ts.
 */
import { registerInstagramLoginIpc } from './instagramLoginIpc';
import { registerInstagramChatIpc } from './instagramChatIpc';

export function registerInstagramIpc(): void {
  registerInstagramLoginIpc();
  registerInstagramChatIpc();
}
