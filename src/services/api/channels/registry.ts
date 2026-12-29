/**
 * Registry of per-channel chat actions for the public API.
 *
 * Zalo, Facebook and Telegram (user + bot) keep their flows in ChannelActions.ts (built-in). Every other channel
 * (WhatsApp, Instagram…) brings ONE module exporting a ChannelActionModule and adds ONE line to ./modules.ts.
 * An action the module does not implement answers with the API's usual 422 CHANNEL_UNSUPPORTED error.
 */
import type { AccountInfo, ApiContext } from '../types';
import type * as Builtin from './ChannelActions';

/** Actions a channel module may implement; same signatures as the built-in functions of ChannelActions.ts. */
export const CHANNEL_ACTION_NAMES = [
    'sendText', 'sendFile', 'sendImages', 'sendSticker', 'sendLink', 'recall', 'react', 'markRead', 'typing', 'forward',
    'editMessage',
] as const;

export type ChannelActionName = typeof CHANNEL_ACTION_NAMES[number];
export type ChannelActionFn<K extends ChannelActionName> = typeof Builtin[K];
export type ChannelActionSet = { [K in ChannelActionName]?: ChannelActionFn<K> };

export interface ChannelActionModule {
    /** Channel id as stored in accounts.channel ('whatsapp', 'instagram'…). */
    channel: string;
    actions: ChannelActionSet;
    /**
     * Brings file number `index` of a stored message to this machine and returns its path, '' when the message has no such file.
     * For a channel that fetches videos and documents only when somebody asks for them.
     */
    fetchMedia?: (ctx: ApiContext, acc: AccountInfo, row: any, index: number) => Promise<string>;
}

/** Channels whose flows live in ChannelActions.ts; they cannot be registered again. */
export const BUILT_IN_ACTION_CHANNELS: readonly string[] = ['zalo', 'facebook', 'telegram_user', 'telegram_bot'];

const modules = new Map<string, ChannelActionModule>();
let modulesLoaded = false;

/** Adds (or replaces) the action module of a channel. */
export function registerChannelActions(module: ChannelActionModule): void {
    if (!module?.channel) throw new Error('Channel action module without channel');
    if (BUILT_IN_ACTION_CHANNELS.includes(module.channel)) throw new Error(`Built-in API channel: ${module.channel}`);
    // Load the module list first, so it never replaces an explicit registration later (ensureModulesLoaded sets its flag
    // before requiring ./modules, so the calls it makes back into this function do not recurse).
    ensureModulesLoaded();
    modules.set(module.channel, module);
}

function ensureModulesLoaded(): void {
    if (modulesLoaded) return;
    modulesLoaded = true;
    // Loaded lazily: channel modules import helpers from ChannelActions.ts, which imports this registry.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { CHANNEL_ACTION_MODULES } = require('./modules') as typeof import('./modules');
    for (const module of CHANNEL_ACTION_MODULES) registerChannelActions(module);
}

export function isBuiltInActionChannel(channel: string): boolean {
    return BUILT_IN_ACTION_CHANNELS.includes(channel);
}

/** Module of a non built-in channel; undefined when none is registered. */
export function channelActionModule(channel: string): ChannelActionModule | undefined {
    ensureModulesLoaded();
    return modules.get(channel);
}

/** Implementation of one action for a non built-in channel; undefined = the channel lacks it. */
export function registeredChannelAction<K extends ChannelActionName>(channel: string, name: K): ChannelActionFn<K> | undefined {
    return channelActionModule(channel)?.actions[name] as ChannelActionFn<K> | undefined;
}

/** Channels with a registered module (built-in ones excluded). */
export function registeredActionChannels(): string[] {
    ensureModulesLoaded();
    return [...modules.keys()];
}

/** Test hook: forget runtime registrations (the module list is read again on the next lookup). */
export function resetChannelActionsForTest(): void {
    modules.clear();
    modulesLoaded = false;
}
