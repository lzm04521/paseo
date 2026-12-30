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

// 上游 v0.23.0 起 agent 活动状态依赖链读到 AppState / NativeModules 等，保留原模块其余导出。
vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.default },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => {} }),
  },
  View: ({ children, testID, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement(
      "div",
      testID === undefined ? props : { ...props, "data-testid": testID },
      children,
    ),
  Text: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("span", props, children),
}));

/**
 * 上游共享组件（form-field / tooltip / menu 等）经 import 链读任意深度的 `theme.a.b[...]`，手写
 * stub 漏一个键就在模块加载时抛错：这里任意键都返回同类节点，转成原始值时为空串（样式值被忽略）。
 */
function permissiveTheme(): Record<string, unknown> {
  return new Proxy<Record<string, unknown>>(
    {},
    {
      get: (_target, key) => {
        if (key === Symbol.toPrimitive || key === "toString") return () => "";
        return permissiveTheme();
      },
      has: () => true,
    },
  );
}

vi.mock("react-native-unistyles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-unistyles")>()),
  StyleSheet: {
    // 上游组件两种写法都有：带 theme 的工厂，或普通对象字面量。
    create: (factory: unknown) =>
      typeof factory === "function" ? factory(permissiveTheme()) : factory,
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
  // 上游 v0.23.0：插件 pill 的有无由 AgentTracks 自己判定
  useHasPluginComposerPillItems: () => false,
  useHasPluginComposerPills: () => false,
}));
vi.mock("@/background-work", () => ({
  BackgroundWorkTrack: marker("BackgroundWorkTrack"),
  createHostBackgroundWorkModel: () => ({}),
}));
vi.mock("@/subagents/track", () => ({ SubagentsTrack: marker("SubagentsTrack") }));
vi.mock("@/subagents/parent", () => ({ ParentAgentPill: marker("ParentAgentPill") }));

vi.mock("@/composer/workspace-diff-stat", () => ({ useWorkspaceHasDiffStat: () => false }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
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
  useHasSubagentsForParent: () => false,
  // 上游 v0.23.0：provider 子代理发现由 AgentTracks 自己触发
  useRefreshProviderSubagents: () => undefined,
  useSubagentSheetTab: () => vi.fn(),
  useSubagentsForParent: () => [],
}));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("@/workspace-tabs/model", () => ({
  buildWorkspaceTabPersistenceKey: () => "workspace-key",
}));
vi.mock("@/workspace-tabs/open-beside", () => ({ openPreferredWorkspaceTarget: vi.fn() }));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openComposerChanges: vi.fn() }));
// 上游 v0.23.0 起 draft-store 在模块加载时排队跑附件 GC，会读 useSessionStore.getState()。
vi.mock("@/stores/session-store", () => {
  const useSessionStore = Object.assign(
    (selector: (state: typeof mockState) => unknown) => selector(mockState),
    { getState: () => mockState },
  );
  return {
    useSessionStore,
    selectAgentTurnPresentation: () => ({ isActive: false }),
  };
});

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
