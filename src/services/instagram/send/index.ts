/** Instagram send services (messages, chat actions, groups, media): one payload object in, a plain object out, BridgeError on failure. */
export * from './igSendMessages';
export * from './igSendChats';
export { IG_MAX_TEXT, IG_EDIT_MAX_COUNT, IG_EDIT_WINDOW_MS, checkText, setIgSendPacingForTests } from './igSendCore';
