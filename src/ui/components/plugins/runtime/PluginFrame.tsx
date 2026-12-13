/**
 * PluginFrame - the plugin UI iframe + postMessage bridge (JSON-RPC 2.0).
 *
 * Security:
 *  - the sandbox has no allow-popups / allow-top-navigation / allow-modals; the iframe origin is
 *    deplao-plugin://<id> (different from the app), so it cannot touch the DOM, store or electronAPI;
 *  - only accepts messages whose event.source is this exact iframe AND whose origin is the right plugin;
 *  - pluginId comes from the prop (whichever iframe sent it), the value inside the message is not trusted.
 */
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type { PluginUiContribution } from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { rootFontPx, useUiScale } from '@/lib/app/uiScale';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { pluginTheme } from './pluginTheme';
import { removeFrame, setFrameEventTypes } from './pluginEvents';
import { appActions, handleUiRequest, mainInvoker, UiBridgeEnv } from './pluginBridgeCore';

interface Props {
  contribution: PluginUiContribution;
  kind: 'page' | 'panel';
  /** Context of the open conversation (chat panel). */
  context?: any;
  className?: string;
}

export default function PluginFrame({ contribution, kind, context, className }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const keyRef = useRef(Symbol(contribution.pluginId));
  const theme = useAppStore(s => s.theme);
  const pages = usePluginStore(s => s.contributions.pages);
  const contextRef = useRef(context);
  contextRef.current = context;
  useUiScale(); // re-render when the app font size changes
  const rootPx = rootFontPx();
  const themeRef = useRef(pluginTheme(theme, rootPx));
  themeRef.current = pluginTheme(theme, rootPx);
  const pageIds = useMemo(() => pages.filter(p => p.pluginId === contribution.pluginId).map(p => p.id), [pages, contribution.pluginId]);
  const pageIdsRef = useRef(pageIds);
  pageIdsRef.current = pageIds;

  const { pluginId, origin } = contribution;
  const permsRef = useRef(contribution.permissions);
  permsRef.current = contribution.permissions;
  const kindRef = useRef(kind);
  kindRef.current = kind;

  const post = useCallback((msg: any) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    // Custom scheme: the origin cannot be used as a stable targetOrigin → '*' (main blocks the iframe from navigating to another origin).
    win.postMessage(msg, /^https?:/i.test(origin) ? origin : '*');
  }, [origin]);

  useEffect(() => {
    const key = keyRef.current;
    const env: UiBridgeEnv = {
      pluginId,
      permissions: [],
      pageIds: [],
      kind: kindRef.current,
      getContext: () => contextRef.current,
      getTheme: () => themeRef.current,
      invokeMain: mainInvoker(pluginId),
      setEventTypes: types => setFrameEventTypes(pluginId, key, types, ev => post({ jsonrpc: '2.0', method: 'event', params: ev })),
      actions: appActions(pluginId),
    };
    const onMessage = async (ev: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || ev.source !== win) return;
      if (String(ev.origin).toLowerCase() !== origin.toLowerCase()) return;
      const m = ev.data;
      if (!m || m.jsonrpc !== '2.0' || m.id === undefined || typeof m.method !== 'string') return;
      env.pageIds = pageIdsRef.current;
      env.permissions = permsRef.current;
      env.kind = kindRef.current;
      try {
        const result = await handleUiRequest(env, m.method, m.params);
        post({ jsonrpc: '2.0', id: m.id, result: result === undefined ? null : result });
      } catch (err: any) {
        post({ jsonrpc: '2.0', id: m.id, error: { code: err?.code || 'ERROR', message: err?.message || String(err), data: { status: err?.status, details: err?.details } } });
      }
    };
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.pluginId === pluginId) post({ jsonrpc: '2.0', method: 'settings.changed', params: detail.values });
    };
    const onCommand = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.pluginId === pluginId) post({ jsonrpc: '2.0', method: 'command', params: detail.command });
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('plugins:settingsChanged', onSettings);
    window.addEventListener('plugins:command', onCommand);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('plugins:settingsChanged', onSettings);
      window.removeEventListener('plugins:command', onCommand);
    };
  }, [pluginId, origin, post]);

  // Unsubscribe from events only when the frame is removed (not every time the plugin list reloads).
  useEffect(() => {
    const key = keyRef.current;
    return () => removeFrame(pluginId, key);
  }, [pluginId]);

  useEffect(() => {
    post({ jsonrpc: '2.0', method: 'theme.changed', params: pluginTheme(theme, rootPx) });
  }, [theme, rootPx, post]);

  const contextKey = kind === 'panel' ? JSON.stringify(context ?? null) : '';
  useEffect(() => {
    if (kind === 'panel') post({ jsonrpc: '2.0', method: 'context.changed', params: contextRef.current ?? null });
  }, [kind, contextKey, post]);

  // Microphone only for apps granted the ui:microphone permission (a cross-origin frame is blocked if the allow attribute is missing).
  const allow = contribution.permissions?.includes('ui:microphone') ? 'microphone' : undefined;

  return (
    <iframe
      ref={iframeRef}
      src={contribution.url}
      title={`${contribution.pluginName} — ${contribution.title}`}
      sandbox="allow-scripts allow-forms allow-same-origin"
      allow={allow}
      className={className || 'w-full h-full border-0 bg-transparent'}
    />
  );
}
