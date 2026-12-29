// fork: the Explorer sidebar can open itself when a workspace opens (Settings → Layout).
// The screen model has no React scope of its own, so the mounted screen runs this for it.
import { useEffect } from "react";
import { useSettings } from "@/hooks/use-settings";
import { useWorkspaceLayoutStoreHydrated } from "@/stores/workspace-layout-store";
import {
  openExplorerSidebarView,
  shouldAutoRevealExplorerSidebar,
} from "@/workspace-tabs/explorer-sidebar";

export function useAutoOpenExplorerSidebar(input: {
  workspaceKey: string;
  isCompact: boolean;
}): void {
  const { workspaceKey, isCompact } = input;
  const enabled = useSettings((settings) => settings.autoOpenExplorerSidebar);
  const view = useSettings((settings) => settings.autoOpenExplorerSidebarView);
  const hydrated = useWorkspaceLayoutStoreHydrated();
  useEffect(() => {
    // The preference re-arms on every workspace open (mount or key switch) and
    // after the persisted layouts hydrate; it never closes an open sidebar.
    // Revealing through the configured view lands the Explorer on that tab.
    if (!shouldAutoRevealExplorerSidebar({ enabled, hydrated, isCompact, workspaceKey })) {
      return;
    }
    openExplorerSidebarView({ isCompact, workspaceKey, view });
  }, [enabled, view, hydrated, isCompact, workspaceKey]);
}
