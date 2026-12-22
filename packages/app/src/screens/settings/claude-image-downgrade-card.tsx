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
      void patchConfig({ claudeImageDowngrade: next ? "on" : "off" }).catch((error) => {
        console.error("[HostPage] Failed to update Claude image downgrade", error);
        Alert.alert(
          t("settings.host.orchestration.imageDowngrade.errorTitle"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected) return null;

  return (
    <SettingsCard testID="host-page-claude-image-downgrade-card">
      <SettingsRow
        label={t("settings.host.orchestration.imageDowngrade.title")}
        hint={t("settings.host.orchestration.imageDowngrade.hint")}
      >
        <Switch
          value={config?.claudeImageDowngrade === "on"}
          onValueChange={handleValueChange}
          accessibilityLabel={t("settings.host.orchestration.imageDowngrade.accessibilityLabel")}
          testID="host-page-claude-image-downgrade-switch"
        />
      </SettingsRow>
    </SettingsCard>
  );
}
