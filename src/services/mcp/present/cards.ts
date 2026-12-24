/**
 * cards.ts: a message nobody typed (call, contact card, location, poll, news...) in a few words for the agent. The facts come
 * from shared/chat/messageCard; an agent reads these words as the `text` of the message, and `kind` says what it is.
 *
 * Names, titles and links inside are written by other people: the caller keeps them in an untrusted_content block.
 */
import type { CardItem, MessageCard } from '../../../shared/chat/messageCard';
import { formatLocalTime, type TimeFormat } from './time';
import { collapse, preview, shortName } from './truncate';

const DESCRIPTION_CHARS = 300;
const TITLE_CHARS = 200;

/** 74 -> "1 min 14 s", 3725 -> "1 h 2 min", 5 -> "5 s" */
export function formatDuration(totalSeconds: number): string {
    const total = Math.max(0, Math.round(Number(totalSeconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;
    if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
    if (minutes > 0) return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
    return `${rest} s`;
}

function callText(card: MessageCard): string {
    const call = card.video ? 'video call' : 'voice call';
    switch (card.call_status) {
        case 'answered': return card.duration_seconds ? `${call}, ${formatDuration(card.duration_seconds)}` : `${call}, answered`;
        case 'missed': return `missed ${call}`;
        case 'cancelled': return `${call}, cancelled before it was answered`;
        case 'declined': return `${call}, declined`;
        default: return `${call}, not answered`;
    }
}

function contactText(card: MessageCard): string {
    const people = (card.contacts || []).map(contact => [
        shortName(contact.name),
        contact.phones.length > 0 ? `phone ${contact.phones.map(collapse).join(' / ')}` : '',
        contact.user_id ? `user_id ${contact.user_id}` : '',
    ].filter(Boolean).join(', ')).filter(Boolean);
    return people.length > 0 ? `contact card: ${people.join('; ')}` : 'contact card';
}

function bankText(card: MessageCard): string {
    if (!card.account_number) return 'bank account card (the message does not hold the number: it shows in the chat in Deplao)';
    return `bank account card: ${[
        `account ${collapse(card.account_number)}`,
        card.account_name ? `name ${shortName(card.account_name)}` : '',
        card.bank_bin ? `bank code ${card.bank_bin}` : '',
    ].filter(Boolean).join(', ')}`;
}

function locationText(card: MessageCard): string {
    const what = card.live ? 'live location' : 'location';
    const where = [preview(card.title, TITLE_CHARS), card.url || ''].filter(Boolean).join(', ');
    return where ? `${what}: ${where}` : what;
}

function pollText(card: MessageCard): string {
    if (card.description) return `poll: ${preview(card.description, DESCRIPTION_CHARS)}`;
    const options = (card.options || []).map(option => `${preview(option.text, 80)} (${option.votes})`).join(', ');
    return [
        'poll', card.title ? `: "${preview(card.title, TITLE_CHARS)}"` : '',
        options ? `, votes: ${options}` : '',
        card.closed ? ', closed' : '',
    ].join('');
}

function itemText(item: CardItem): string {
    const words = [preview(item.title, TITLE_CHARS), preview(item.description, DESCRIPTION_CHARS)].filter(Boolean).join('. ');
    return [words, item.url].filter(Boolean).join(' ');
}

function newsText(card: MessageCard): string {
    const items = (card.items || []).map(itemText).filter(Boolean);
    if (items.length === 0) return 'news of an official account';
    return `news of an official account: ${items.length === 1 ? items[0] : items.map((item, i) => `${i + 1}) ${item}`).join(' ')}`;
}

function datedText(what: string, card: MessageCard, tz?: TimeFormat): string {
    const when = card.starts_at ? `at ${formatLocalTime(card.starts_at, tz)}` : preview(card.description, DESCRIPTION_CHARS);
    const parts = [preview(card.title, TITLE_CHARS), when, card.repeat || ''].filter(Boolean);
    return parts.length > 0 ? `${what}: ${parts.join(', ')}` : what;
}

/** The link without its scheme and last slash, to see whether a text already holds it. */
const bareUrl = (url: string): string => url.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();

/** What was typed with a link, the address when the text does not hold it, and the title of the page. */
function linkText(card: MessageCard, typed: string): string {
    const parts = typed ? [typed] : [];
    const lower = typed.toLowerCase();
    if (card.url && !lower.includes(bareUrl(card.url))) parts.push(card.url);
    const page = preview(card.title, TITLE_CHARS);
    if (page && !collapse(typed).includes(page) && bareUrl(page) !== bareUrl(card.url || '')) parts.push(parts.length > 0 ? `(page: "${page}")` : page);
    return parts.join(' ');
}

function templateText(card: MessageCard, typed: string): string {
    const parts = [typed || [card.title, card.description].map(collapse).filter(Boolean).join('. ')];
    if (card.url && !typed.toLowerCase().includes(bareUrl(card.url))) parts.push(card.url);
    const cards = (card.items || []).map(itemText).filter(Boolean);
    if (cards.length > 0) parts.push(`(cards: ${cards.join('; ')})`);
    const buttons = (card.buttons || []).map(button => [preview(button.title, 80), button.url || button.phone].filter(Boolean).join(' '));
    if (buttons.length > 0) parts.push(`(buttons: ${buttons.join('; ')})`);
    return parts.filter(Boolean).join(' ');
}

/** `typed` = the words that came with a link or a template (the API's `text`). */
export function cardText(card: MessageCard, typed = '', tz?: TimeFormat): string {
    switch (card.kind) {
        case 'call': return callText(card);
        case 'call_recording':
            return `recording of a ${card.video ? 'video' : 'voice'} call${card.duration_seconds ? `, ${formatDuration(card.duration_seconds)}` : ''}`;
        case 'contact': return contactText(card);
        case 'bank_account': return bankText(card);
        case 'location': return locationText(card);
        case 'poll': return pollText(card);
        case 'news': return newsText(card);
        case 'notice': return `notice: ${[card.title, card.description].map(part => preview(part, DESCRIPTION_CHARS)).filter(Boolean).join('. ')}`;
        case 'reminder': return datedText('reminder', card, tz);
        case 'event': return datedText('event', card, tz);
        case 'link': return linkText(card, typed.trim());
        default: return templateText(card, typed.trim());
    }
}
