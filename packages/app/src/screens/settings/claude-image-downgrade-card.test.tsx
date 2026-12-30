/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";

const { theme, configState, patchConfigMock, connectionState } = vi.hoisted(() => ({
  theme: {
    spacing: { 1: 4, 3: 12, 4: 16, 6: 24 },
    fontSize: { xs: 11, base: 15 },
    fontWeight: { normal: "400" },
    borderRadius: { lg: 8 },
    colors: {
      surface1: "#111",
      border: "#555",
      foreground: "#fff",
      foregroundMuted: "#aaa",
    },
  },
  configState: {
    config: null as MutableDaemonConfig | null,
  },
  patchConfigMock: vi.fn(async () => undefined),
  connectionState: {
    isConnected: true,
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.default },
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  Text: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("span", null, children),
  Alert: { alert: vi.fn() },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function" ? (factory as (t: typeof theme) => unknown)(theme) : factory,
  },
  useUnistyles: () => ({ theme, rt: { breakpoint: "md" } }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "settings.host.orchestration.imageDowngrade.title": "Claude image downgrade",
        "settings.host.orchestration.imageDowngrade.hint":
          "Send prompt images as file paths instead of base64 for text-only Claude models",
        "settings.host.orchestration.imageDowngrade.accessibilityLabel": "Claude image downgrade",
        "settings.host.orchestration.imageDowngrade.errorTitle":
          "Unable to update Claude image downgrade",
      })[key] ?? key,
  }),
}));

// 行布局组件依赖下拉菜单等原生控件链，测试只关心开关与保存逻辑，这里替换为纯 DOM stub。
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  SettingsRow: ({
    children,
    label,
    hint,
  }: {
    children?: React.ReactNode;
    label?: string;
    hint?: React.ReactNode;
  }) =>
    React.createElement(
      "div",
      null,
      React.createElement("span", null, label),
      hint ?? null,
      children,
    ),
}));

vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange?: (next: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) =>
    React.createElement("div", {
      role: "switch",
      "aria-checked": value ? "true" : "false",
      "aria-disabled": disabled ? "true" : "false",
      "aria-label": accessibilityLabel,
      "data-testid": testID ?? "host-page-claude-image-downgrade-switch",
      // 真实 Switch 禁用时不派发；stub 仍派发以验证处理器自身的离线保护。
      onClick: () => onValueChange?.(!value),
    }),
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: configState.config,
    isLoading: false,
    patchConfig: patchConfigMock,
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => connectionState.isConnected,
}));

import { ClaudeImageDowngradeCard } from "./claude-image-downgrade-card";

function makeConfig(downgrade: "off" | "on"): MutableDaemonConfig {
  return {
    relay: { enabled: false },
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    claudeImageDowngrade: downgrade,
  };
}

describe("ClaudeImageDowngradeCard", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    configState.config = null;
    connectionState.isConnected = true;
    patchConfigMock.mockReset();
    patchConfigMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    vi.unstubAllGlobals();
  });

  function render(): void {
    act(() => {
      root?.render(<ClaudeImageDowngradeCard serverId="server-1" />);
    });
  }

  function findSwitch(): HTMLElement {
    const el = container?.querySelector<HTMLElement>(
      '[data-testid="host-page-claude-image-downgrade-switch"]',
    );
    if (!el) throw new Error("Expected claude image downgrade switch");
    return el;
  }

  it("binds the switch to the daemon config value", () => {
    configState.config = makeConfig("on");
    render();
    expect(findSwitch().getAttribute("aria-checked")).toBe("true");

    configState.config = makeConfig("off");
    render();
    expect(findSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it("keeps the card and disables the switch when the host disconnects", async () => {
    // 上游 no-connection-gated-render：断连不隐藏已缓存内容，改为禁用开关。
    connectionState.isConnected = false;
    configState.config = makeConfig("on");
    render();

    expect(findSwitch().getAttribute("aria-checked")).toBe("true");
    expect(findSwitch().getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      findSwitch().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    expect(patchConfigMock).not.toHaveBeenCalled();
  });

  it("patches claudeImageDowngrade off when toggled from on", async () => {
    configState.config = makeConfig("on");
    render();

    await act(async () => {
      findSwitch().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(patchConfigMock).toHaveBeenCalledTimes(1);
    expect(patchConfigMock).toHaveBeenCalledWith({ claudeImageDowngrade: "off" });
  });

  it("patches claudeImageDowngrade on when toggled from off", async () => {
    configState.config = makeConfig("off");
    render();

    await act(async () => {
      findSwitch().dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });

    expect(patchConfigMock).toHaveBeenCalledTimes(1);
    expect(patchConfigMock).toHaveBeenCalledWith({ claudeImageDowngrade: "on" });
  });
});
