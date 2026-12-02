/**
 * Tab / Shift+Tab on the chat page opens the next / previous conversation, and opening reports it read on the platform.
 * So only a deliberate press counts: from the composer, or with nothing focused. Left alone: an auto-repeat (Tab still
 * held after Ctrl of the Ctrl+Tab account switcher is released opened and read one conversation per repeat), a Tab a
 * picker / dialog / menu already used, a Tab moving the focus between other fields or buttons.
 */
export interface ConversationTabEvent {
  key: string;
  repeat?: boolean;
  defaultPrevented?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  target: EventTarget | null;
}

export function isConversationTab(
  event: ConversationTabEvent,
  composer: { contains(node: Node | null): boolean } | null | undefined,
  doc: { body: unknown; documentElement: unknown } = document,
): boolean {
  if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return false;
  if (event.repeat || event.defaultPrevented) return false;
  const target = event.target;
  if (!target) return false;
  if (target === doc.body || target === doc.documentElement) return true;
  return !!composer && composer.contains(target as Node);
}
