/**
 * Phone, gender and birthday of a customer as the chat shows them (no React). Each is saved on its own: shared/crm/personDetails says why.
 */
import { parseDateText, todayIso } from '@/components/ui/date-input-utils';
import DataAccessor from '@/lib/data/DataAccessor';
import { threadsOfPerson } from '@/lib/facebookPage/fbpComments';
import { useChatStore, type ContactItem } from '@/store/chat/chatStore';
import { PERSON_FIELDS, type PersonField } from '../../../../shared/crm/personDetails';
import { appLocale, tr } from '../../../../shared/i18n';

export type PersonDetails = Partial<Pick<ContactItem, PersonField>>;

/** Shows them in every conversation with this person: on a Facebook Page the comments under each post are a conversation of their own. */
export function showPersonDetails(accountId: string, threadId: string, details: PersonDetails): void {
  const { contacts, updateContact } = useChatStore.getState();
  for (const contact_id of threadsOfPerson(contacts[accountId] || [], threadId)) updateContact(accountId, { contact_id, ...details });
}

/**
 * Writes one of them down, or that there is none. Shown at once (the database may tidy a phone number up: db:contactProfileUpdated brings
 * it as it was saved). Returns why it could not be saved, with the old value shown again; '' = saved.
 */
export async function savePersonField(accountId: string, threadId: string, field: PersonField, value: string | number | null): Promise<string> {
  const row = (useChatStore.getState().contacts[accountId] || []).find((one) => one.contact_id === threadId);
  showPersonDetails(accountId, threadId, { [field]: value });
  const res = await DataAccessor.updateContactProfile({
    zaloId: accountId, contactId: threadId, displayName: row?.display_name || '', avatarUrl: row?.avatar_url || '',
    // The other two only count for a Boss of an older version, which writes all three
    phone: row?.phone || '', gender: row?.gender ?? null, birthday: row?.birthday || null, [field]: value,
    manualDetails: [field],
  }).catch((err: any) => ({ success: false, error: err?.message }));
  if (res?.success !== false) return '';
  showPersonDetails(accountId, threadId, { [field]: row?.[field] ?? null });
  return res.error || tr('Không thể lưu thông tin liên hệ');
}

/** The date field works with YYYY-MM-DD. Many birthdays from Zalo have no year ('12/04'): they do not fit it, the field is then empty. */
export function birthdayToField(birthday?: string | null): string {
  const [, day, month, year] = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(birthday || '').trim()) || [];
  return year ? `${year}-${month}-${day}` : '';
}

/** The text in the date field as the database keeps a birthday (DD/MM/YYYY); null = emptied, undefined = not a day that has been. */
export function birthdayFromField(text: string): string | null | undefined {
  if (!text.trim()) return null;
  const iso = parseDateText(text, appLocale());
  if (!iso || iso > todayIso()) return undefined;
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

/** What a profile event knows and the row does not show yet, also that something was taken back. Events about names and pictures have none of it. */
export function newPersonDetails(row: PersonDetails, event: PersonDetails): PersonDetails {
  const fresh = PERSON_FIELDS.filter((field) => event[field] !== undefined && (event[field] ?? '') !== (row[field] ?? ''));
  return Object.fromEntries(fresh.map((field) => [field, event[field]]));
}
