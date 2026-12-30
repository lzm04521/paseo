import { useCallback } from "react";
import { Alert } from "react-native";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function ClaudeImageDowngradeCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);

  const handleValueChange = useCallback(
    (next: boolean) => {
      if (!isConnected) return;
      void patchConfig({ claudeImageDowngrade: next ? "on" : "off" }).catch((error) => {
        console.error("[HostPage] Failed to update Claude image downgrade", error);
        Alert.alert(
          t("settings.host.orchestration.imageDowngrade.errorTitle"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [isConnected, patchConfig, t],
  );

  // 离线时保留卡片并禁用开关（上游 no-connection-gated-render 规则：断连不隐藏已缓存内容）。
  return (
    <SettingsCard testID="host-page-claude-image-downgrade-card">
      <SettingsRow
        label={t("settings.host.orchestration.imageDowngrade.title")}
        hint={t("settings.host.orchestration.imageDowngrade.hint")}
      >
        <Switch
          value={config?.claudeImageDowngrade === "on"}
          onValueChange={handleValueChange}
          disabled={!isConnected}
          accessibilityLabel={t("settings.host.orchestration.imageDowngrade.accessibilityLabel")}
          testID="host-page-claude-image-downgrade-switch"
        />
      </SettingsRow>
    </SettingsCard>
  );
}
