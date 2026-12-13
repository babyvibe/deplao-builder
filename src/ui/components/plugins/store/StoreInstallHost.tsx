/** The one install dialog for every way of installing an app: permission review, then the remote credentials step. */
import React from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { reloadAfterInstall, usePluginCatalogStore } from '@/store/plugins/pluginCatalogStore';
import { Button, Dialog, DialogBody, DialogFooter } from '@/components/ui';
import { OneTimeSecret } from '@/components/settings/api/apiUi';
import { InstallDialog } from '../hub/pluginUi';
import InstallFromGithubDialog from './InstallFromGithubDialog';
import { tr } from '../../../../shared/i18n';

export default function StoreInstallHost() {
  const modal = usePluginCatalogStore(s => s.modal);
  const setModal = usePluginCatalogStore(s => s.setModal);
  const githubOpen = usePluginCatalogStore(s => s.githubDialogOpen);
  const setGithubOpen = usePluginCatalogStore(s => s.setGithubDialogOpen);
  const showNotification = useAppStore(s => s.showNotification);
  const openPluginPage = useAppStore(s => s.openPluginPage);

  const finish = async (pluginId: string, name: string) => {
    reloadAfterInstall();
    await usePluginStore.getState().load();
    const page = usePluginStore.getState().contributions.pages.find(pg => pg.pluginId === pluginId);
    if (page) setModal({ kind: 'done', name, pluginId });
    else { setModal(null); showNotification(tr('Đã cài {{name}}', { name }), 'success'); }
  };

  return (
    <>
      {githubOpen && !modal && <InstallFromGithubDialog onClose={() => setGithubOpen(false)} />}
      {modal && (
        // These steps close only through their own buttons, so the backdrop and Escape are off.
        <Dialog open onOpenChange={() => undefined} size="lg" closeOnOverlay={false} closeOnEscape={false}>
          {modal.kind === 'done' ? (
            <>
              <DialogBody className="space-y-1 pt-7">
                <p className="text-base font-semibold text-foreground">{tr('Đã cài {{name}}', { name: modal.name })}</p>
                <p className="text-sm text-muted-foreground">{tr('Ứng dụng đã sẵn sàng dùng.')}</p>
              </DialogBody>
              <DialogFooter>
                <Button variant="secondary" onClick={() => setModal(null)}>{tr('Đóng')}</Button>
                <Button onClick={() => {
                  const page = usePluginStore.getState().contributions.pages.find(pg => pg.pluginId === modal.pluginId);
                  setModal(null);
                  if (page) openPluginPage(modal.pluginId, page.id);
                }}>{tr('Mở')}</Button>
              </DialogFooter>
            </>
          ) : (
            <div className="min-h-0 overflow-y-auto">
              {modal.kind === 'install' && (
                <div className="p-4">
                  <InstallDialog
                    preview={modal.preview}
                    onCancel={async () => { await ipc.plugins!.cancelInstall(modal.preview.token); setModal(null); }}
                    onDone={(name, creds) => {
                      if (creds) { reloadAfterInstall(); setModal({ kind: 'credentials', name, ...creds }); }
                      else void finish(modal.preview.manifest.id, name);
                    }}
                  />
                </div>
              )}
              {modal.kind === 'credentials' && (
                <div className="p-4 space-y-3">
                  <OneTimeSecret title={tr('API key cho "{{name}}" (server {{baseUrl}} dùng để gọi ngược Deplao)', { name: modal.name, baseUrl: modal.baseUrl })} value={modal.apiKey || tr('(ứng dụng không xin quyền API nào)')} onDone={() => undefined} />
                  <OneTimeSecret title={tr('Secret ký request (cấu hình ở server của ứng dụng để kiểm tra X-Deplao-Signature)')} value={modal.secret} onDone={() => setModal(null)} />
                </div>
              )}
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
