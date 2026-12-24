/**
 * Answers behind a Telegram bot's command menu. The menu itself lives on Telegram; what the bot says when a command is
 * tapped is an ordinary workflow, so it can be opened and extended (buttons, AI, order lookup).
 *
 * Replies typed in the menu editor are kept in one workflow per bot (`botMenu: true` in the config of its trigger):
 *   "Khi user gửi lệnh cho Bot" (every command of the menu) → switch on {{ $trigger.command }} → one message per command.
 * Only that shape is written here, one branch at a time: steps the user added in the workflow editor are never touched.
 *
 * Pure functions (tested in src/__tests__/workflow/botMenuWorkflow.test.ts); loading and saving is the caller's.
 */
import { DEFAULT_CONFIGS } from '@/components/workflow/nodes/workflowConfig';
import { computeAutoLayout } from '@/components/workflow/editor/autoLayout';
import { bareCommand, botTriggerCommands, matchesBotKeywords, messageTriggerTakesCommands } from '../../../shared/workflow/botCommands';
import { tr } from '../../../shared/i18n';

export interface BotWorkflowNode {
  id: string;
  type: string;
  label?: string;
  position: { x: number; y: number };
  config: Record<string, any>;
}

export interface BotWorkflowEdge {
  id: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  /** telegramInline: drawn only, followed when the customer taps an inline button. */
  data?: { telegramInline?: boolean; [key: string]: any };
}

/** The parts of a workflow (ipc.workflow.list / get) used here. */
export interface BotWorkflow {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  channel: string;
  /** Accounts it runs for; empty = every bot. */
  pageIds: string[];
  nodes: BotWorkflowNode[];
  edges: BotWorkflowEdge[];
  createdAt: number;
  updatedAt: number;
}

const COMMAND_TRIGGER = 'tgbot.trigger.command';
const MESSAGE_TRIGGER = 'tgbot.trigger.message';
const SEND_MESSAGE = 'tgbot.action.sendMessage';
const SWITCH = 'logic.switch';
const COMMAND_VALUE = '{{ $trigger.command }}';
const TRIGGER_CHAT = '{{ $trigger.chatId }}';

const spaceless = (value: unknown): string => String(value ?? '').replace(/\s+/g, '');
const isFilled = (value: unknown): boolean => String(value ?? '').trim() !== '';
/** Contact pickers store an empty list as "[]". */
const isFilledList = (value: unknown): boolean => String(value ?? '').replace(/[[\]"',\s]/g, '') !== '';

/** Stands for the customer's name in the menu editor (as in campaigns); the step has the workflow variable. */
export const NAME_TOKEN = '{name}';
const toTemplate = (text: string): string => text.replace(/(^|[^{])\{name\}(?!\})/g, '$1{{ $trigger.fromName }}');
const fromTemplate = (text: string): string => text.replace(/\{\{\s*\$trigger\.fromName\s*\}\}/g, NAME_TOKEN);

// ─── Reading ──────────────────────────────────────────────────────────────

function appliesTo(wf: BotWorkflow, accountId: string): boolean {
  return wf.channel === 'telegram_bot' && (!wf.pageIds?.length || wf.pageIds.includes(accountId));
}

/** The engine only looks at the first trigger of a type. */
function triggerOf(wf: BotWorkflow, type: string, accountId = ''): BotWorkflowNode | null {
  const node = wf.nodes.find((item) => item.type === type);
  if (!node) return null;
  const only = String(node.config?.accountId ?? '');
  return !accountId || !only || only === accountId ? node : null;
}

/** Edges the engine follows by itself. */
function edgesFrom(wf: BotWorkflow, nodeId: string): BotWorkflowEdge[] {
  return wf.edges.filter((edge) => edge.source === nodeId && !edge.data?.telegramInline
    && wf.nodes.some((node) => node.id === edge.target));
}

type SwitchCase = { match: string; label: string };

const casesOf = (node: BotWorkflowNode): SwitchCase[] => (Array.isArray(node.config?.cases) ? node.config.cases : []);
const defaultHandle = (node: BotWorkflowNode): string => String(node.config?.defaultLabel || 'default');

/** The switch on the command name that every run of the trigger reaches (single steps in between are fine). */
function commandSwitch(wf: BotWorkflow, trigger: BotWorkflowNode): BotWorkflowNode | null {
  let node = trigger;
  for (let steps = 0; steps < wf.nodes.length; steps += 1) {
    const next = edgesFrom(wf, node.id);
    if (next.length !== 1) return null;
    node = wf.nodes.find((item) => item.id === next[0].target)!;
    if (node.type === SWITCH) return spaceless(node.config?.value) === spaceless(COMMAND_VALUE) ? node : null;
    if (node.type.startsWith('logic.')) return null;
  }
  return null;
}

/** Plain text answer of one command. */
export interface CommandReply {
  /** "{name}" stands for the customer's name. */
  text: string;
  /** Has buttons or steps after it: the text can be edited here, the rest only in the workflow. */
  extended: boolean;
}

type Branch = { edges: BotWorkflowEdge[]; sender: BotWorkflowNode | null; reply: CommandReply | null };

/** What a case leads to; `sender` + `reply` when it is one message to the customer who tapped the command. */
function branchOf(wf: BotWorkflow, switchNode: BotWorkflowNode, label: string): Branch {
  const edges = edgesFrom(wf, switchNode.id).filter((edge) => edge.sourceHandle === label);
  const target = edges.length === 1 ? wf.nodes.find((node) => node.id === edges[0].target) ?? null : null;
  if (!target || target.type !== SEND_MESSAGE || spaceless(target.config?.chatId || TRIGGER_CHAT) !== spaceless(TRIGGER_CHAT)) {
    return { edges, sender: null, reply: null };
  }
  const extended = !!target.config?.keyboard?.enabled || wf.edges.some((edge) => edge.source === target.id)
    || wf.edges.some((edge) => edge.target === target.id && edge.id !== edges[0].id);
  return { edges, sender: target, reply: { text: fromTemplate(String(target.config?.message ?? '')), extended } };
}

const caseFor = (switchNode: BotWorkflowNode, command: string): SwitchCase | undefined =>
  casesOf(switchNode).find((item) => bareCommand(item?.match) === command);

/** A workflow that does something when a customer sends the command to the bot. */
export interface CommandHandler {
  workflowId: string;
  name: string;
  enabled: boolean;
  /** Takes every command, not this one by name. */
  any: boolean;
  /** Answers some people, some chats or groups only. */
  limited: boolean;
  /** The workflow the menu editor writes into. */
  menu: boolean;
  /** Set when the answer is one text message of the menu workflow: editable in place. */
  reply?: CommandReply;
}

const LIMITS = ['chatId', 'includeThreadIds', 'argumentContains', 'authorizedUsers', 'fromId'] as const;

/** Leaves out private chats of some customers (the menu button is in every private chat). */
function isLimited(config: Record<string, any>): boolean {
  return config.chatScope === 'group' || config.chatScope === 'channel' || LIMITS.some((key) => isFilledList(config[key]));
}

function commandHandler(wf: BotWorkflow, accountId: string, command: string, menuId: string | null): CommandHandler | null {
  const base = { workflowId: wf.id, name: wf.name, enabled: !!wf.enabled, menu: wf.id === menuId };
  const trigger = triggerOf(wf, COMMAND_TRIGGER, accountId);
  const names = trigger ? botTriggerCommands(trigger.config) : [];
  if (trigger && (!names.length || names.includes(command)) && edgesFrom(wf, trigger.id).length) {
    const switchNode = commandSwitch(wf, trigger);
    const found = switchNode && caseFor(switchNode, command);
    const branch = switchNode ? branchOf(wf, switchNode, found ? found.label : defaultHandle(switchNode)) : null;
    const reply = found && branch?.reply;
    // A case that leads nowhere, or to a message nobody wrote yet, is not an answer
    if (!branch || (branch.edges.length && !(reply && !isFilled(reply.text)))) {
      return {
        ...base, any: !names.length && !found, limited: isLimited(trigger.config ?? {}),
        ...(base.menu && reply ? { reply } : {}),
      };
    }
  }
  const listener = triggerOf(wf, MESSAGE_TRIGGER, accountId);
  const config = listener?.config ?? {};
  if (listener && messageTriggerTakesCommands(config) && matchesBotKeywords(config, `/${command}`)
    && (!config.messageTypes || config.messageTypes === 'all' || config.messageTypes === 'text') && edgesFrom(wf, listener.id).length) {
    return { ...base, any: !isFilled(config.keyword), limited: isLimited(config) };
  }
  return null;
}

/** Workflows answering the command on this bot: the running ones first, then those that take it by name. */
export function findCommandHandlers(workflows: readonly BotWorkflow[], accountId: string, command: string): CommandHandler[] {
  const menuId = menuWorkflow(workflows, accountId)?.id ?? null;
  return workflows
    .filter((wf) => appliesTo(wf, accountId))
    .flatMap((wf) => commandHandler(wf, accountId, command, menuId) ?? [])
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(a.limited) - Number(b.limited) || Number(a.any) - Number(b.any));
}

/** Handlers that every customer gets an answer from. */
export const fullHandlers = (handlers: readonly CommandHandler[]): CommandHandler[] =>
  handlers.filter((handler) => handler.enabled && !handler.limited);

/** The workflow holding the replies typed in the menu editor; null = none yet (or reshaped beyond use). */
export function menuWorkflow(workflows: readonly BotWorkflow[], accountId: string): BotWorkflow | null {
  const found = workflows.filter((wf) => {
    if (!appliesTo(wf, accountId)) return false;
    const trigger = triggerOf(wf, COMMAND_TRIGGER, accountId);
    return !!trigger?.config?.botMenu && !!commandSwitch(wf, trigger);
  });
  return found.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0] ?? null;
}

// ─── Writing ──────────────────────────────────────────────────────────────

export interface ReplyChanges {
  /** Text of a command, under its new name when it is renamed too. '' takes the answer away. */
  set: Array<{ command: string; text: string }>;
  rename: Array<{ from: string; to: string }>;
  /** Commands taken off the menu: their plain replies go with them. */
  remove: string[];
}

export type MenuWorkflowEdit =
  | { action: 'none' }
  | { action: 'save'; workflow: BotWorkflow }
  | { action: 'delete'; id: string };

const REPLY_GAP_X = 280;
const REPLY_GAP_Y = 200;

const caseLabel = (command: string): string => `/${command}`;
const replyLabel = (command: string): string => tr('Trả lời {{command}}', { command: caseLabel(command) });

function newMenuWorkflow(accountId: string, name: string, newId: () => string): BotWorkflow {
  const trigger: BotWorkflowNode = {
    id: newId(), type: COMMAND_TRIGGER, label: tr('Khách bấm một mục trong menu'), position: { x: 300, y: 60 },
    config: { ...DEFAULT_CONFIGS[COMMAND_TRIGGER], botMenu: true },
  };
  const switchNode: BotWorkflowNode = {
    id: newId(), type: SWITCH, label: tr('Theo lệnh khách chọn'), position: { x: 300, y: 220 },
    config: { ...DEFAULT_CONFIGS[SWITCH], value: COMMAND_VALUE, cases: [] },
  };
  return {
    id: newId(), name, enabled: true, channel: 'telegram_bot', pageIds: [accountId],
    description: tr('Câu trả lời cho menu của bot. Sửa ở Cài đặt → Tài khoản, hoặc thêm bước ngay trong workflow này.'),
    nodes: [trigger, switchNode],
    edges: [{ id: newId(), source: trigger.id, sourceHandle: 'default', target: switchNode.id }],
    createdAt: 0, updatedAt: 0,
  };
}

function removeBranch(wf: BotWorkflow, switchNode: BotWorkflowNode, item: SwitchCase): void {
  const { edges, sender } = branchOf(wf, switchNode, item.label);
  switchNode.config.cases = casesOf(switchNode).filter((other) => other !== item);
  if (!sender) return;
  wf.nodes = wf.nodes.filter((node) => node !== sender);
  wf.edges = wf.edges.filter((edge) => !edges.includes(edge));
}

/** A branch the menu editor made and nobody extended: safe to delete. */
function isPlain(wf: BotWorkflow, switchNode: BotWorkflowNode, item: SwitchCase): boolean {
  const { edges, reply } = branchOf(wf, switchNode, item.label);
  return !edges.length || !!(reply && !reply.extended);
}

function renameCases(wf: BotWorkflow, switchNode: BotWorkflowNode, rename: ReplyChanges['rename']): void {
  const target = new Map(rename.map(({ from, to }) => [from, to]));
  const staying = new Set(casesOf(switchNode).map((item) => bareCommand(item.match)).filter((name) => !target.has(name)));
  for (const item of [...casesOf(switchNode)]) {
    const to = target.get(bareCommand(item.match));
    // Another branch already answers the new name: that one stays, this one goes unless the user built on it
    if (to && staying.has(to) && isPlain(wf, switchNode, item)) removeBranch(wf, switchNode, item);
  }
  // All names move at once, so two commands can swap theirs
  const handles = new Map<string, string>();
  const nodes = new Map<BotWorkflowNode, [string, string]>();
  switchNode.config.cases = casesOf(switchNode).map((item) => {
    const from = bareCommand(item.match);
    const to = target.get(from);
    if (!to || staying.has(to)) return item;
    const { sender } = branchOf(wf, switchNode, item.label);
    if (sender) nodes.set(sender, [from, to]);
    if (item.label !== caseLabel(from)) return { ...item, match: to };
    handles.set(item.label, caseLabel(to));
    return { ...item, match: to, label: caseLabel(to) };
  });
  wf.edges = wf.edges.map((edge) => {
    const handle = edge.source === switchNode.id && edge.sourceHandle ? handles.get(edge.sourceHandle) : undefined;
    return handle ? { ...edge, sourceHandle: handle } : edge;
  });
  for (const [node, [from, to]] of nodes) if (node.label === replyLabel(from)) node.label = replyLabel(to);
}

function setReply(wf: BotWorkflow, switchNode: BotWorkflowNode, command: string, text: string, newId: () => string): void {
  let item = caseFor(switchNode, command);
  const branch = item ? branchOf(wf, switchNode, item.label) : null;
  if (!isFilled(text)) {
    if (item && isPlain(wf, switchNode, item)) removeBranch(wf, switchNode, item);
    return;
  }
  if (branch?.sender) {
    branch.sender.config = { ...branch.sender.config, message: toTemplate(text) };
    return;
  }
  // Steps of the user's own answer this command
  if (branch?.edges.length) return;
  if (!item) {
    const used = new Set([...casesOf(switchNode).map((other) => other.label), defaultHandle(switchNode)]);
    let label = caseLabel(command);
    for (let n = 2; used.has(label); n += 1) label = `${caseLabel(command)} ${n}`;
    item = { match: command, label };
    switchNode.config.cases = [...casesOf(switchNode), item];
  }
  const row = edgesFrom(wf, switchNode.id).map((edge) => wf.nodes.find((node) => node.id === edge.target)!.position);
  const base = DEFAULT_CONFIGS[SEND_MESSAGE];
  const node: BotWorkflowNode = {
    id: newId(), type: SEND_MESSAGE, label: replyLabel(command),
    position: row.length
      ? { x: Math.max(...row.map((at) => at.x)) + REPLY_GAP_X, y: Math.min(...row.map((at) => at.y)) }
      : { x: switchNode.position.x, y: switchNode.position.y + REPLY_GAP_Y },
    config: { ...base, keyboard: { ...base.keyboard }, message: toTemplate(text) },
  };
  wf.nodes.push(node);
  wf.edges.push({ id: newId(), source: switchNode.id, sourceHandle: item.label, target: node.id });
}

/**
 * Applies the edits of the menu editor to the menu workflow (`current` = read just before saving; null = not made yet).
 * The trigger never ends up without a command name, which would mean "every command".
 */
export function applyMenuReplies(
  current: BotWorkflow | null,
  bot: { accountId: string; workflowName: string },
  changes: ReplyChanges,
  newId: () => string,
): MenuWorkflowEdit {
  if (!current && !changes.set.some((item) => isFilled(item.text))) return { action: 'none' };
  const wf: BotWorkflow = current ? structuredClone(current) : newMenuWorkflow(bot.accountId, bot.workflowName, newId);
  const trigger = triggerOf(wf, COMMAND_TRIGGER)!;
  const switchNode = commandSwitch(wf, trigger)!;
  const listened = botTriggerCommands(trigger.config);
  const answered = () => casesOf(switchNode)
    .filter((item) => branchOf(wf, switchNode, item.label).edges.length).map((item) => bareCommand(item.match));
  const caseNames = casesOf(switchNode).map((item) => bareCommand(item.match));
  /** Names the user added to the trigger by hand (answered by the default branch, or not at all). */
  const extra = listened.filter((name) => !caseNames.includes(name));

  for (const command of changes.remove) {
    const item = caseFor(switchNode, command);
    if (item && isPlain(wf, switchNode, item)) removeBranch(wf, switchNode, item);
  }
  if (changes.rename.length) renameCases(wf, switchNode, changes.rename);
  for (const { command, text } of changes.set) setReply(wf, switchNode, command, text, newId);

  if (listened.length || !current) {
    const names = [...new Set([...answered(), ...extra])];
    if (!names.length) {
      if (wf.nodes.length <= 2) return current ? { action: 'delete', id: wf.id } : { action: 'none' };
      names.push(...listened);
    }
    trigger.config = { ...trigger.config, command: names[0], aliases: names.slice(1).join(', ') };
  }
  if (!current) {
    const at = computeAutoLayout(wf.nodes.map((node) => ({ id: node.id, position: node.position, data: node })), wf.edges);
    for (const node of wf.nodes) node.position = at[node.id] ?? node.position;
  } else if (JSON.stringify(wf) === JSON.stringify(current)) {
    return { action: 'none' };
  }
  return { action: 'save', workflow: wf };
}
