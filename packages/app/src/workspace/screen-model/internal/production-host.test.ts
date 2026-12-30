import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

// fork: the production host guards the module-level close functions; keep them as recorders so
// the guard's decisions are observable without a daemon.
const moduleCloseMocks = vi.hoisted(() => ({
  closeTab: vi.fn(async () => true),
  closeTabs: vi.fn(async () => true),
  closePane: vi.fn(async () => true),
}));

vi.mock("@/workspace-tabs/close", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workspace-tabs/close")>()),
  closeWorkspaceTab: moduleCloseMocks.closeTab,
  closeWorkspaceTabs: moduleCloseMocks.closeTabs,
  closeWorkspacePane: moduleCloseMocks.closePane,
}));

import {
  DEFAULT_PANE_ID,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { workspaceRef } from "@/workspace/ref";
import { createWorkspaceScreenModel } from "@/workspace/screen-model";
import { createWorkspaceHostPort } from "./production-host";

const WORKSPACE = workspaceRef("server-guard", "workspace-guard");
const WORKSPACE_KEY = WORKSPACE.key;
const EMPTY_LAYOUT_STATE = {
  layoutMode: "split-panes" as const,
  sheetsByWorkspace: {},
  layoutByWorkspace: {},
  explorerSidebarPaneIdByWorkspace: {},
  sidePaneIdByWorkspace: {},
};

function openTab(target: WorkspaceTabTarget): string {
  return useWorkspaceLayoutStore.getState().openTab({
    workspaceKey: WORKSPACE_KEY,
    target,
    intent: "reveal",
  })!;
}

/** Tabs of the main pane. The layout also seeds the Explorer sidebar pane with its own
 *  files/changes tabs, which are not part of any bulk-close scope used here. */
function mainPaneTabIds(): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
  return findPaneById(layout.root, DEFAULT_PANE_ID)?.tabIds ?? [];
}

describe("production close host keeps the last agent tab (fork)", () => {
  let onLastAgentTabProtected: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    useWorkspaceLayoutStore.setState(EMPTY_LAYOUT_STATE);
    for (const mock of Object.values(moduleCloseMocks)) mock.mockClear();
    onLastAgentTabProtected = vi.fn<() => void>();
  });

  afterEach(() => {
    useWorkspaceLayoutStore.setState(EMPTY_LAYOUT_STATE);
  });

  function createModel() {
    return createWorkspaceScreenModel(
      WORKSPACE,
      createWorkspaceHostPort({
        onUserAction: () => undefined,
        reportCopy: () => undefined,
        reportTerminal: () => undefined,
        reportScriptFailure: () => undefined,
        onLastAgentTabProtected,
      }),
    );
  }

  it("refuses to close the workspace's only agent tab and says why", async () => {
    const agentTabId = openTab({ kind: "agent", agentId: "agent-1" });
    const model = createModel();

    await model.commands.tabs.close(agentTabId);

    expect(moduleCloseMocks.closeTab).not.toHaveBeenCalled();
    expect(onLastAgentTabProtected).toHaveBeenCalledTimes(1);
    expect(mainPaneTabIds()).toEqual([agentTabId]);
    model.dispose();
  });

  it("closes an agent tab while another agent remains, and never blocks other tab kinds", async () => {
    const first = openTab({ kind: "agent", agentId: "agent-1" });
    openTab({ kind: "agent", agentId: "agent-2" });
    const fileTabId = openTab({ kind: "file", path: "src/open.ts" });
    const model = createModel();

    await model.commands.tabs.close(first);
    await model.commands.tabs.close(fileTabId);

    expect(moduleCloseMocks.closeTab).toHaveBeenNthCalledWith(1, WORKSPACE_KEY, first);
    expect(moduleCloseMocks.closeTab).toHaveBeenNthCalledWith(2, WORKSPACE_KEY, fileTabId);
    expect(onLastAgentTabProtected).not.toHaveBeenCalled();
    model.dispose();
  });

  it("bulk close keeps the last agent in closing order and closes everything before it", async () => {
    const agentA = openTab({ kind: "agent", agentId: "agent-1" });
    const agentB = openTab({ kind: "agent", agentId: "agent-2" });
    const fileTabId = openTab({ kind: "file", path: "src/open.ts" });
    const model = createModel();

    await model.commands.tabs.closeOthers(fileTabId);

    // Pane order is [agentA, agentB, file]; the "others" of the file tab are [agentA, agentB],
    // and the last agent of that batch is the one that survives.
    expect(moduleCloseMocks.closeTabs).toHaveBeenCalledTimes(1);
    expect(moduleCloseMocks.closeTabs).toHaveBeenCalledWith(WORKSPACE_KEY, [agentA], "others");
    expect(onLastAgentTabProtected).not.toHaveBeenCalled();
    expect(mainPaneTabIds()).toEqual([agentA, agentB, fileTabId]);
    model.dispose();
  });

  it("refuses a bulk close whose whole close list is the last agent", async () => {
    // Pane order is [agentA, file]; closing everything left of the file tab would archive the
    // only agent, and there is nothing else in that batch left to close.
    const agentA = openTab({ kind: "agent", agentId: "agent-1" });
    const fileTabId = openTab({ kind: "file", path: "src/open.ts" });
    const model = createModel();

    await model.commands.tabs.closeToLeft(fileTabId);

    expect(moduleCloseMocks.closeTabs).not.toHaveBeenCalled();
    expect(onLastAgentTabProtected).toHaveBeenCalledTimes(1);
    expect(mainPaneTabIds()).toEqual([agentA, fileTabId]);
    model.dispose();
  });

  it("refuses to close a pane that holds the workspace's only agent tab", async () => {
    openTab({ kind: "agent", agentId: "agent-1" });
    const model = createModel();

    await model.commands.panes.close(DEFAULT_PANE_ID);

    expect(moduleCloseMocks.closePane).not.toHaveBeenCalled();
    expect(onLastAgentTabProtected).toHaveBeenCalledTimes(1);
    model.dispose();
  });

  it("closes a pane once another pane still has an agent tab", async () => {
    openTab({ kind: "agent", agentId: "agent-1" });
    const agentB = openTab({ kind: "agent", agentId: "agent-2" });
    const model = createModel();
    const rightPaneId = model.commands.panes.split({
      tabId: agentB,
      targetPaneId: DEFAULT_PANE_ID,
      position: "right",
    })!;
    const root = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root;
    expect(findPaneById(root, rightPaneId)?.tabIds).toEqual([agentB]);

    await model.commands.panes.close(rightPaneId);

    expect(moduleCloseMocks.closePane).toHaveBeenCalledWith(WORKSPACE_KEY, rightPaneId);
    expect(onLastAgentTabProtected).not.toHaveBeenCalled();
    model.dispose();
  });
});
