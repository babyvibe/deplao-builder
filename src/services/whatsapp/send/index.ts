/**
 * WhatsApp send services (one payload object in, one plain object out): messages, chat actions, groups.
 * electron/ipc/whatsapp/whatsappChatIpc.ts exposes each of them as 'wa:<name>'.
 */
export * from './waSendMessages';
export * from './waSendChats';
export * from './waSendGroups';
export { chatJid, messageRef, resolveReply, whatsappText } from './waSendCore';
