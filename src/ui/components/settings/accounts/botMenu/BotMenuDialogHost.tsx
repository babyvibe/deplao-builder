/** Mounted once in App: shows the bot menu dialog when openBotMenuDialog asks for it. Its code is loaded on the first use. */
import React, { Suspense } from 'react';
import { useBotMenuDialogStore } from '@/store/telegram/botMenuDialogStore';

const BotMenuDialog = React.lazy(() => import('./BotMenuDialog'));

export function BotMenuDialogHost() {
  const request = useBotMenuDialogStore((s) => s.request);
  return request ? <Suspense fallback={null}><BotMenuDialog request={request} /></Suspense> : null;
}
