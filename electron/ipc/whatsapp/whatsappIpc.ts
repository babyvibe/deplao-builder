/**
 * whatsappIpc.ts: every IPC handler of the WhatsApp channel ('wa:*'), registered once from CHANNEL_IPC_REGISTRARS
 * (electron/app/channelRuntimes.ts). Login / session handlers live in whatsappLoginIpc.ts, chat handlers in whatsappChatIpc.ts.
 */
import { registerWhatsAppLoginIpc } from './whatsappLoginIpc';
import { registerWhatsAppChatIpc } from './whatsappChatIpc';

export function registerWhatsAppIpc(): void {
  registerWhatsAppLoginIpc();
  registerWhatsAppChatIpc();
}
