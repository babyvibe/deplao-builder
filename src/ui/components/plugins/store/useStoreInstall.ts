/** Install actions of the app store with their progress; every install ends in the same InstallDialog (StoreInstallHost). */
import { usePluginCatalogStore } from '@/store/plugins/pluginCatalogStore';

export function useStoreInstall() {
  const install = usePluginCatalogStore(s => s.install);
  const installRepo = usePluginCatalogStore(s => s.installRepo);
  const pick = usePluginCatalogStore(s => s.pick);
  const busyId = usePluginCatalogStore(s => s.busyId);
  const progress = usePluginCatalogStore(s => s.progress);
  return { install, installRepo, pick, busyId, progress };
}
