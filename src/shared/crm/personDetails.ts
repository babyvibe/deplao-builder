/**
 * What is noted about a customer: phone number, gender, birthday. A sync only adds what it knows. A person can also take something back, so
 * a save by hand names the fields it is about: those are written as given, also when empty, and the others are left alone (what this
 * machine shows of them may be older than what a colleague has just written down).
 * Pure: no DB, no React. Test: src/__tests__/crm/personDetails.test.ts.
 */

export const PERSON_FIELDS = ['phone', 'gender', 'birthday'] as const;
export type PersonField = (typeof PERSON_FIELDS)[number];

/** `manualDetails` of a profile write: the fields edited by hand. `true` = all three, for a form that shows them together. */
export type ManualDetails = boolean | readonly PersonField[];

/** The fields a write is about; none for a sync. The names go into SQL, so only known ones come through. */
export function manualFields(manual: unknown): PersonField[] {
  if (Array.isArray(manual)) return PERSON_FIELDS.filter((field) => manual.includes(field));
  return manual ? [...PERSON_FIELDS] : [];
}
