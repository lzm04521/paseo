import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { i18n } from "@/i18n/i18next";

export interface BulkClosableTabGroups {
  archiveAgentTabs: Array<{ tabId: string; agentId: string }>;
  layoutOnlyAgentTabs: Array<{ tabId: string; agentId: string }>;
  terminalTabs: Array<{ tabId: string; terminalId: string }>;
  pendingTerminalTabs: Array<{ tabId: string; terminalId: string }>;
  otherTabs: Array<{ tabId: string; target: WorkspaceTabDescriptor["target"] }>;
}

interface CloseBulkWorkspaceTabsInput {
  client: Pick<DaemonClient, "closeItems"> | null;
  groups: BulkClosableTabGroups;
  closeLayoutTabs: (
    targets: ReadonlyArray<{ tabId: string; target: WorkspaceTabDescriptor["target"] }>,
  ) => void;
  archiveAgentBatch: (agentIds: readonly string[]) => void;
  cancelPendingTerminals?: (terminalIds: readonly string[]) => void;
  logLabel: string;
  warn?: (message: string, payload: object) => void;
}

export function classifyBulkClosableTabs(
  tabs: WorkspaceTabDescriptor[],
  resolveAgentCloseKind: (agentId: string) => "archive" | "layout-only" = () => "archive",
  isPendingTerminal: (terminalId: string) => boolean = () => false,
): BulkClosableTabGroups {
  const groups: BulkClosableTabGroups = {
    archiveAgentTabs: [],
    layoutOnlyAgentTabs: [],
    terminalTabs: [],
    pendingTerminalTabs: [],
    otherTabs: [],
  };

  for (const tab of tabs) {
    if (tab.target.kind === "agent") {
      const agentTab = { tabId: tab.tabId, agentId: tab.target.agentId };
      if (resolveAgentCloseKind(tab.target.agentId) === "layout-only") {
        groups.layoutOnlyAgentTabs.push(agentTab);
      } else {
        groups.archiveAgentTabs.push(agentTab);
      }
      continue;
    }
    if (tab.target.kind === "terminal") {
      const entry = { tabId: tab.tabId, terminalId: tab.target.terminalId };
      if (isPendingTerminal(tab.target.terminalId)) {
        groups.pendingTerminalTabs.push(entry);
      } else {
        groups.terminalTabs.push(entry);
      }
      continue;
    }
    groups.otherTabs.push({ tabId: tab.tabId, target: tab.target });
  }

  return groups;
}

export function buildBulkCloseConfirmationMessage(input: BulkClosableTabGroups): string {
  const { archiveAgentTabs, layoutOnlyAgentTabs, terminalTabs, pendingTerminalTabs, otherTabs } =
    input;
  const agentCount = archiveAgentTabs.length;
  const terminalCount = terminalTabs.length;
  const tabCount = layoutOnlyAgentTabs.length + pendingTerminalTabs.length + otherTabs.length;

  const clauses: string[] = [];
  if (agentCount > 0) {
    clauses.push(i18n.t("workspace.tabs.confirmations.bulk.archiveAgents", { count: agentCount }));
  }
  if (terminalCount > 0) {
    clauses.push(
      i18n.t("workspace.tabs.confirmations.bulk.closeTerminals", { count: terminalCount }),
    );
  }
  if (tabCount > 0) {
    clauses.push(i18n.t("workspace.tabs.confirmations.bulk.closeTabs", { count: tabCount }));
  }
  if (clauses.length === 0) {
    clauses.push(i18n.t("workspace.tabs.confirmations.bulk.archiveAgents", { count: 0 }));
  }

  let summary: string;
  if (clauses.length === 1) {
    summary = i18n.t("workspace.tabs.confirmations.bulk.oneItem", { first: clauses[0] });
  } else if (clauses.length === 2) {
    summary = i18n.t("workspace.tabs.confirmations.bulk.twoItems", {
      first: clauses[0],
      second: clauses[1],
    });
  } else {
    summary = i18n.t("workspace.tabs.confirmations.bulk.threeItems", {
      first: clauses[0],
      second: clauses[1],
      third: clauses[2],
    });
  }

  return terminalCount > 0
    ? `${summary} ${i18n.t("workspace.tabs.confirmations.bulk.terminalWarning")}`
    : summary;
}

export function closeBulkWorkspaceTabs(input: CloseBulkWorkspaceTabsInput): void {
  const {
    client,
    groups,
    closeLayoutTabs,
    archiveAgentBatch,
    cancelPendingTerminals,
    logLabel,
    warn,
  } = input;
  const agentIds = groups.archiveAgentTabs.map((tab) => tab.agentId);
  const terminalIds = groups.terminalTabs.map((tab) => tab.terminalId);
  const pendingTerminalIds = groups.pendingTerminalTabs.map((tab) => tab.terminalId);

  const targetsToClose: Array<{ tabId: string; target: WorkspaceTabDescriptor["target"] }> = [
    ...groups.layoutOnlyAgentTabs.map(({ tabId, agentId }) => ({
      tabId,
      target: { kind: "agent", agentId } as const,
    })),
    ...groups.archiveAgentTabs.map(({ tabId, agentId }) => ({
      tabId,
      target: { kind: "agent", agentId } as const,
    })),
    ...groups.terminalTabs.map(({ tabId, terminalId }) => ({
      tabId,
      target: { kind: "terminal", terminalId } as const,
    })),
    ...groups.pendingTerminalTabs.map(({ tabId, terminalId }) => ({
      tabId,
      target: { kind: "terminal", terminalId } as const,
    })),
    ...groups.otherTabs,
  ];

  // Remove all tabs in one atomic layout commit before dispatching background lifecycle RPCs.
  closeLayoutTabs(targetsToClose);

  if (pendingTerminalIds.length > 0) {
    cancelPendingTerminals?.(pendingTerminalIds);
  }

  if (agentIds.length > 0) {
    archiveAgentBatch(agentIds);
  }

  if (terminalIds.length > 0 && client) {
    void client.closeItems({ agentIds: [], terminalIds }).catch((error) => {
      warn?.(`[workspaceTabClose] Failed to bulk close tabs ${logLabel}`, { error });
    });
  } else if (terminalIds.length > 0) {
    warn?.(`[workspaceTabClose] Failed to bulk close tabs ${logLabel}`, {
      error: new Error(i18n.t("common.errors.daemonClientUnavailable")),
    });
  }
}

export interface ProtectedLastAgentResult<Tab> {
  /** Tab id of the agent kept open, or null when no protection was applied. */
  protectedAgentTabId: string | null;
  /** Close list with the protected agent removed. */
  remainingTabsToClose: Tab[];
}

/**
 * Keeps at least one agent tab open across the workspace. When a close operation
 * would archive every agent, the last agent in the close list (by close order) is
 * held back so a workspace never loses its final conversation.
 */
export function protectLastAgentTab<Tab extends { tabId: string; target: { kind: string } }>(
  allTabs: ReadonlyArray<{ target: { kind: string } }>,
  tabsToClose: ReadonlyArray<Tab>,
): ProtectedLastAgentResult<Tab> {
  const allAgentCount = allTabs.filter((tab) => tab.target.kind === "agent").length;
  if (allAgentCount === 0) {
    return { protectedAgentTabId: null, remainingTabsToClose: [...tabsToClose] };
  }
  const closingAgentCount = tabsToClose.filter((tab) => tab.target.kind === "agent").length;
  if (closingAgentCount < allAgentCount) {
    return { protectedAgentTabId: null, remainingTabsToClose: [...tabsToClose] };
  }

  let protectedAgentTabId: string | null = null;
  const remainingTabsToClose: Tab[] = [];
  for (let i = tabsToClose.length - 1; i >= 0; i--) {
    const tab = tabsToClose[i];
    if (protectedAgentTabId === null && tab.target.kind === "agent") {
      protectedAgentTabId = tab.tabId;
      continue;
    }
    remainingTabsToClose.unshift(tab);
  }
  return { protectedAgentTabId, remainingTabsToClose };
}
