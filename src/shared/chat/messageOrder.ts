/**
 * Display order of messages, shared by the main process (unread window, read marks) and the renderer (chatStore).
 * By time; for the same timestamp (Telegram only has seconds), by the platform's numeric id: Telegram / Zalo ids increase in
 * send order within a conversation (compared as big integers: length first, then digits). Non-numeric ids (Facebook `mid.$…`,
 * temp messages `temp_…`) keep their order (stable sort).
 */
export interface OrderedMessage {
  timestamp?: number | null;
  msg_id?: string | number | null;
}

export function compareMessageOrder(a: OrderedMessage, b: OrderedMessage): number {
  const dt = (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0);
  if (dt !== 0) return dt;
  const ai = String(a.msg_id ?? '');
  const bi = String(b.msg_id ?? '');
  if (!/^\d+$/.test(ai) || !/^\d+$/.test(bi)) return 0;
  if (ai.length !== bi.length) return ai.length - bi.length;
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}
