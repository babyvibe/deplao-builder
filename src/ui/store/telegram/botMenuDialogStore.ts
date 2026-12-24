/**
 * Which bot the "Menu của bot" dialog is open for. Asked for from anywhere: the + menu of the conversation list, a bot just
 * added, the command trigger of a workflow; BotMenuDialogHost (in App) shows it.
 * Kept apart from botMenuStore, which needs the workflow rules: the first screen of the app only loads this file.
 */
import { create } from 'zustand';
import type { BotWorkflow } from '@/lib/workflow/botMenuWorkflow';

/** The workflow open in the editor as it is on screen, saved or not. */
export type OpenBotWorkflow = Pick<BotWorkflow, 'id' | 'pageIds' | 'nodes' | 'edges'>;

export interface BotMenuDialogRequest {
  /** null = the first bot; the user can pick another one. */
  accountId: string | null;
  /** Opens the form of a new item for this command. */
  addCommand?: string;
  /** The dialog opens on top of the workflow editor. The next save there would undo what is written here, so this workflow is left alone. */
  openWorkflow?: OpenBotWorkflow;
}

export const useBotMenuDialogStore = create<{ request: BotMenuDialogRequest | null }>(() => ({ request: null }));

/** Opens "Menu của bot" on top of whatever is on screen. */
export const openBotMenuDialog = (request: BotMenuDialogRequest): void => useBotMenuDialogStore.setState({ request });

export const closeBotMenuDialog = (): void => useBotMenuDialogStore.setState({ request: null });
