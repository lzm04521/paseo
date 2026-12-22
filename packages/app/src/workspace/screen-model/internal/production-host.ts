import {
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import {
  closeWorkspacePane,
  closeWorkspaceTab,
  closeWorkspaceTabs,
  protectLastAgentTab,
  reopenClosedWorkspaceTab,
} from "@/workspace-tabs/close";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import type { WorkspaceTabCloseHost, WorkspaceHostPort } from "./commands";

/**
 * Fork: a workspace keeps its last agent (chat) tab. Every guarded close command in the screen
 * model goes through this host, so the guard lives here instead of in the screen's former
 * `handleCloseTabById` / `handleBulkCloseTabs` / `handleClosePane` callbacks (removed upstream in
 * v0.22). Callers that bypass the host (the `workspace-layout` plugin commands) are not guarded —
 * the same trade-off as before, so the close module's own tests stay untouched.
 */
function createLastAgentTabGuardingCloseHost(
  onLastAgentTabProtected: () => void,
): WorkspaceTabCloseHost {
  const workspaceTabs = (workspaceKey: string): WorkspaceTab[] => {
    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
    return layout ? collectAllTabs(layout.root) : [];
  };
  return {
    async closeTab(workspaceKey, tabId) {
      const tabs = workspaceTabs(workspaceKey);
      const closingTab = tabs.find((tab) => tab.tabId === tabId);
      if (closingTab && protectLastAgentTab(tabs, [closingTab]).protectedAgentTabId) {
        onLastAgentTabProtected();
        return false;
      }
      return closeWorkspaceTab(workspaceKey, tabId);
    },
    async closeTabs(workspaceKey, tabIds, scope) {
      const tabs = workspaceTabs(workspaceKey);
      const closingTabs = tabs.filter((tab) => tabIds.includes(tab.tabId));
      const { protectedAgentTabId, remainingTabsToClose } = protectLastAgentTab(tabs, closingTabs);
      if (protectedAgentTabId === null) {
        return closeWorkspaceTabs(workspaceKey, tabIds, scope);
      }
      // Closing the rest would still leave nothing else to close: warn and abort, as the
      // single-tab path does. Otherwise close everything but the last agent.
      if (remainingTabsToClose.length === 0) {
        onLastAgentTabProtected();
        return false;
      }
      return closeWorkspaceTabs(
        workspaceKey,
        remainingTabsToClose.map((tab) => tab.tabId),
        scope,
      );
    },
    async closePane(workspaceKey, paneId) {
      const tabs = workspaceTabs(workspaceKey);
      const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
      const closingIds = layout ? (findPaneById(layout.root, paneId)?.tabIds ?? []) : [];
      const closingTabs = closingIds.flatMap((tabId) => {
        const tab = tabs.find((candidate) => candidate.tabId === tabId);
        return tab ? [tab] : [];
      });
      if (protectLastAgentTab(tabs, closingTabs).protectedAgentTabId) {
        onLastAgentTabProtected();
        return false;
      }
      return closeWorkspacePane(workspaceKey, paneId);
    },
    reopenClosedTab: reopenClosedWorkspaceTab,
  };
}

function scheduleAnimationFrame(callback: () => void): () => void {
  const handle = requestAnimationFrame(callback);
  return () => {
    cancelAnimationFrame(handle);
  };
}

export function createWorkspaceHostPort(input: {
  onUserAction: () => void;
  /**
   * Fork: called when a close command was refused because it would remove the last agent tab.
   * Optional so bare test hosts need not supply it.
   */
  onLastAgentTabProtected?: () => void;
}): WorkspaceHostPort {
  return {
    layout: useWorkspaceLayoutStore,
    revealTab: revealWorkspaceTab,
    tabs: createLastAgentTabGuardingCloseHost(input.onLastAgentTabProtected ?? (() => undefined)),
    onUserAction: input.onUserAction,
    scheduleNextFrame: scheduleAnimationFrame,
  };
}
