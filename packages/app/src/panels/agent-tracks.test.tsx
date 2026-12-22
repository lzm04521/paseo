/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockState } = vi.hoisted(() => ({
  mockState: { sessions: {} as Record<string, unknown> },
}));

/** Every child of the track bar is a marker, so the only thing this file can assert is their order. */
function marker(name: string) {
  const Marker = ({ children }: React.PropsWithChildren) =>
    React.createElement("div", { "data-marker": name }, children);
  Marker.displayName = name;
  return Marker;
}

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.default },
  View: ({ children, testID, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement(
      "div",
      testID === undefined ? props : { ...props, "data-testid": testID },
      children,
    ),
  Text: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("span", props, children),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (value: unknown) => unknown) =>
      factory({
        colors: {},
        spacing: {},
        fontSize: {},
        fontWeight: {},
        borderRadius: { sm: 4, md: 8, lg: 12, full: 999 },
        borderWidth: { 1: 1 },
        opacity: { 50: 0.5 },
      }),
    withUnistyles: () => marker("icon"),
  },
}));

vi.mock("@/composer/tracks", () => ({ ComposerTrackBar: marker("ComposerTrackBar") }));
vi.mock("@/composer/diff-stat-pill", () => ({
  WorkspaceDiffStatPill: marker("WorkspaceDiffStatPill"),
}));
vi.mock("@/composer/task-list", () => ({ AgentTaskList: marker("AgentTaskList") }));
vi.mock("@/schedules/agent-heartbeats-track", () => ({
  AgentHeartbeatsTrack: marker("AgentHeartbeatsTrack"),
}));
vi.mock("@/composer/stats-pill", () => ({
  AgentStatsPill: marker("AgentStatsPill"),
  useAgentStatsPillVisible: () => true,
}));
vi.mock("@/plugins", () => ({
  PluginComposerPillItems: marker("PluginComposerPillItems"),
  PluginComposerPills: marker("PluginComposerPills"),
}));
vi.mock("@/background-work", () => ({
  BackgroundWorkTrack: marker("BackgroundWorkTrack"),
  createHostBackgroundWorkModel: () => ({}),
}));
vi.mock("@/subagents/track", () => ({ SubagentsTrack: marker("SubagentsTrack") }));
vi.mock("@/subagents/parent", () => ({ ParentAgentPill: marker("ParentAgentPill") }));

vi.mock("@/composer/workspace-diff-stat", () => ({ useWorkspaceHasDiffStat: () => false }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
  supportsDesktopPaneSplits: () => false,
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({
    tabId: null,
    openTab: vi.fn(),
    workspace: { serverId: "server-tracks", workspaceId: "workspace" },
  }),
}));
vi.mock("@/hooks/use-settings", () => ({ useSettings: () => false }));
vi.mock("@/subagents", () => ({
  useArchiveFinishedSubagents: () => ({
    archiveFinished: vi.fn(),
    status: { kind: "idle" },
  }),
  useArchiveProviderSubagent: () => vi.fn(),
  useArchiveSubagent: () => vi.fn(),
  useDetachSubagent: () => vi.fn(),
  useSubagentSheetTab: () => vi.fn(),
  useSubagentsForParent: () => [],
}));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("@/workspace-tabs/model", () => ({
  buildWorkspaceTabPersistenceKey: () => "workspace-key",
}));
vi.mock("@/workspace-tabs/open-beside", () => ({ openPreferredWorkspaceTarget: vi.fn() }));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openComposerChanges: vi.fn() }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: typeof mockState) => unknown) => selector(mockState),
  selectAgentTurnPresentation: () => ({ isActive: false }),
}));

vi.stubGlobal("React", React);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

import { AgentTracks } from "./agent-tracks";

describe("AgentTracks", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    mockState.sessions = {};
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("mounts the stats pill last on the row", () => {
    mockState.sessions = {
      "server-tracks": {
        serverInfo: { features: { agentSessionStats: true } },
        agentTasks: new Map(),
        agents: new Map([["agent-tracks", { id: "agent-tracks", stats: { requestCount: 1 } }]]),
      },
    };

    act(() => root.render(<AgentTracks agentId="agent-tracks" parentAgentId={null} />));

    const order = [...container.querySelectorAll("[data-marker]")].map((element) =>
      element.getAttribute("data-marker"),
    );
    expect(order).toEqual([
      "ComposerTrackBar",
      "BackgroundWorkTrack",
      "AgentHeartbeatsTrack",
      "AgentTaskList",
      "SubagentsTrack",
      "PluginComposerPillItems",
      "PluginComposerPills",
      "WorkspaceDiffStatPill",
      "AgentStatsPill",
    ]);
  });
});
