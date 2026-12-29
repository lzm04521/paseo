import * as Clipboard from "expo-clipboard";
import { resolveTerminalProfileLaunch } from "@getpaseo/protocol/terminal-profiles";
import { getIsElectron } from "@/constants/platform";
import { createWorkspaceBrowser, getBrowserRecord } from "@/desktop/browser/store";
import { queryClient } from "@/data/query-client";
import { i18n } from "@/i18n/i18next";
import { selectHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  buildTerminalsQueryKey,
  upsertCreatedTerminalPayload,
  type ListTerminalsPayload,
} from "@/screens/workspace/terminals/state";
import { useSessionStore } from "@/stores/session-store";
import {
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { killTerminal } from "@/terminal/kill-terminal";
import { isDaemonConnectionLostError } from "@/utils/daemon-connection-error";
import { toErrorMessage } from "@/utils/error-messages";
import { getActiveTerminalDefaultColors } from "@/utils/terminal-default-colors";
import {
  closeWorkspacePane,
  closeWorkspaceTab,
  closeWorkspaceTabs,
  registerWorkspacePendingTerminals,
  protectLastAgentTab,
  reopenClosedWorkspaceTab,
} from "@/workspace-tabs/close";
import { openExplorerSidebarView, toggleExplorerSidebar } from "@/workspace-tabs/explorer-sidebar";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import {
  openPreferredWorkspacePreview,
  openPreferredWorkspaceTarget,
  openWorkspaceTargetBeside,
} from "@/workspace-tabs/open-beside";
import type { WorkspaceHostPort, WorkspaceTabCloseHost, WorkspaceTerminalListTarget } from "./host";
import type { WorkspaceTab } from "@/workspace-tabs/model";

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
    bindPendingTerminals: registerWorkspacePendingTerminals,
  };
}

function scheduleAnimationFrame(callback: () => void): () => void {
  const handle = requestAnimationFrame(callback);
  return () => {
    cancelAnimationFrame(handle);
  };
}

function createBrowser(input?: { url?: string; sourceBrowserId?: string }): string {
  const sourceRecord = input?.sourceBrowserId ? getBrowserRecord(input.sourceBrowserId) : null;
  const { browserId } = createWorkspaceBrowser({
    ...(input?.url !== undefined ? { initialUrl: input.url } : {}),
    ...(sourceRecord?.profileSlug ? { profileSlug: sourceRecord.profileSlug } : {}),
    ...(sourceRecord?.routingMode ? { routingMode: sourceRecord.routingMode } : {}),
  });
  return browserId;
}

function refreshTerminalList({
  serverId,
  workspaceId,
  directory,
}: WorkspaceTerminalListTarget): void {
  void queryClient.invalidateQueries({
    queryKey: buildTerminalsQueryKey(serverId, directory, workspaceId),
  });
}

/** The host's client. A caller names the copy its users see when the host has none. */
function requireClient(
  serverId: string,
  unavailable: "common.errors.daemonClientUnavailable" | "workspace.terminal.hostDisconnected",
) {
  const client = getHostRuntimeStore().getClient(serverId);
  if (!client) {
    throw new Error(i18n.t(unavailable));
  }
  return client;
}

const PRODUCTION_SCRIPTS: Omit<WorkspaceHostPort["scripts"], "notifyFailure"> = {
  async start({ serverId, workspaceId, scriptName }) {
    const result = await requireClient(
      serverId,
      "common.errors.daemonClientUnavailable",
    ).startWorkspaceScript(workspaceId, scriptName);
    if (result.error) {
      throw new Error(result.error);
    }
    return { terminalId: result.terminalId ?? null };
  },
  async stop({ serverId, scriptName, terminalId }) {
    const client = requireClient(serverId, "common.errors.daemonClientUnavailable");
    if (!terminalId || !(await client.killTerminal(terminalId)).success) {
      throw new Error(i18n.t("workspace.scripts.states.stopFailed", { scriptName }));
    }
  },
  async openTunnel({ serverId, workspaceId, scriptName, providerId }) {
    const result = await requireClient(
      serverId,
      "common.errors.daemonClientUnavailable",
    ).openWorkspaceScriptTunnel({
      workspaceId,
      scriptName,
      providerId,
    });
    if (result.error) {
      throw new Error(result.error);
    }
  },
  async closeTunnel({ serverId, workspaceId, scriptName }) {
    const result = await requireClient(
      serverId,
      "common.errors.daemonClientUnavailable",
    ).closeWorkspaceScriptTunnel({
      workspaceId,
      scriptName,
    });
    if (result.error) {
      throw new Error(result.error);
    }
  },
};

const PRODUCTION_TERMINALS: Omit<WorkspaceHostPort["terminals"], "notify"> = {
  // COMPAT(terminalCreateWithId): added in v0.23.0, remove after 2027-06-26 once all hosts support it.
  supportsClientId(serverId) {
    return selectHostFeature(useSessionStore.getState(), serverId, "terminalCreateWithId");
  },
  async create({ serverId, workspaceId, directory, terminalId, profile }) {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) {
      return { kind: "connectionLost" };
    }
    const launch = profile ? resolveTerminalProfileLaunch(profile, "") : undefined;
    const defaultColors = getActiveTerminalDefaultColors();
    try {
      const payload = launch
        ? await client.createTerminal(directory, launch.name, undefined, {
            ...(terminalId ? { terminalId } : {}),
            command: launch.command,
            args: launch.args,
            workspaceId,
            defaultColors,
          })
        : await client.createTerminal(directory, undefined, undefined, {
            ...(terminalId ? { terminalId } : {}),
            workspaceId,
            defaultColors,
          });
      if (payload.terminal) {
        return { kind: "created", terminal: payload.terminal };
      }
      if (payload.error === "terminal_id_in_use") {
        return { kind: "inUse" };
      }
      if (payload.error) {
        return { kind: "failed", reason: payload.error };
      }
      return { kind: "empty" };
    } catch (error) {
      if (isDaemonConnectionLostError(error)) {
        return { kind: "connectionLost" };
      }
      return { kind: "failed", reason: toErrorMessage(error) };
    }
  },
  cacheCreated({ serverId, workspaceId, directory, terminal }) {
    const queryKey = buildTerminalsQueryKey(serverId, directory, workspaceId);
    queryClient.setQueryData<ListTerminalsPayload>(queryKey, (current) =>
      upsertCreatedTerminalPayload({ current, terminal, workspaceDirectory: directory }),
    );
    void queryClient.invalidateQueries({ queryKey });
  },
  refreshTerminals: refreshTerminalList,
  async kill({ serverId, terminalId }) {
    const client = requireClient(serverId, "workspace.terminal.hostDisconnected");
    await killTerminal(client, terminalId);
  },
};

const PRODUCTION_RENAMES: WorkspaceHostPort["renames"] = {
  currentTitle({ serverId, workspaceId, directory, subject }) {
    if (subject.kind === "terminal") {
      const payload = queryClient.getQueryData<ListTerminalsPayload>(
        buildTerminalsQueryKey(serverId, directory, workspaceId),
      );
      const terminal = payload?.terminals.find((entry) => entry.id === subject.terminalId);
      return terminal?.title ?? terminal?.name ?? "";
    }
    const agent = useSessionStore.getState().sessions[serverId]?.agents?.get(subject.agentId);
    return agent?.title ?? "";
  },
  async rename({ serverId, workspaceId, directory, subject, title }) {
    const client = requireClient(serverId, "workspace.terminal.hostDisconnected");
    if (subject.kind === "terminal") {
      const result = await client.renameTerminal({ terminalId: subject.terminalId, title });
      if (!result.success) {
        throw new Error(result.error ?? "Failed to rename terminal");
      }
      refreshTerminalList({ serverId, workspaceId, directory });
      return;
    }
    await client.updateAgent(subject.agentId, { name: title });
    void queryClient.invalidateQueries({ queryKey: ["sidebarAgentsList", serverId] });
    void queryClient.invalidateQueries({ queryKey: ["allAgents", serverId] });
  },
};

export function createWorkspaceHostPort(input: {
  onUserAction: () => void;
  reportCopy: WorkspaceHostPort["reportCopy"];
  reportTerminal: WorkspaceHostPort["terminals"]["notify"];
  reportScriptFailure: WorkspaceHostPort["scripts"]["notifyFailure"];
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
    reportCopy: input.reportCopy,
    clipboard: { copy: (text) => Clipboard.setStringAsync(text).then(() => undefined) },
    agents: {
      resumeSource(serverId, agentId) {
        const agent = useSessionStore.getState().sessions[serverId]?.agents?.get(agentId) ?? null;
        const sessionId = agent?.runtimeInfo?.sessionId ?? agent?.persistence?.sessionId ?? null;
        return agent && sessionId ? { provider: agent.provider, sessionId } : null;
      },
    },
    terminals: { ...PRODUCTION_TERMINALS, notify: input.reportTerminal },
    scripts: { ...PRODUCTION_SCRIPTS, notifyFailure: input.reportScriptFailure },
    renames: PRODUCTION_RENAMES,
    browsers: { isSupported: getIsElectron, create: createBrowser },
    explorer: { toggle: toggleExplorerSidebar, openView: openExplorerSidebarView },
    openTarget: {
      preferred: openPreferredWorkspaceTarget,
      beside: openWorkspaceTargetBeside,
      preview: openPreferredWorkspacePreview,
    },
  };
}
