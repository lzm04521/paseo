import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { useSettingsRowLayout } from "@/components/settings/row-density";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useDaemonStatusTimes } from "@/hooks/use-daemon-status-times";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { formatDuration, formatMessageTimestamp } from "@/utils/time";

const UPTIME_MIN = 1;
const UPTIME_MAX = 10080;
const IDLE_MIN = 1;
const IDLE_MAX = 1440;
const DEFAULT_UPTIME_MINUTES = 240;
const DEFAULT_IDLE_MINUTES = 10;

function validateMinutes(
  raw: string,
  min: number,
  max: number,
  t: (key: string, options?: Record<string, unknown>) => string,
): { value?: number; error: string | null } {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !/^\d+$/.test(trimmed)) {
    return { error: t("settings.host.daemon.idleAutoRestart.invalidInteger") };
  }
  const value = Number(trimmed);
  if (value < min || value > max) {
    return { error: t("settings.host.daemon.idleAutoRestart.invalidRange", { min, max }) };
  }
  return { value, error: null };
}

export function IdleAutoRestartCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);
  const idleAutoRestart = config?.idleAutoRestart;
  const persistedUptime = idleAutoRestart?.uptimeThresholdMinutes ?? DEFAULT_UPTIME_MINUTES;
  const persistedIdle = idleAutoRestart?.idleThresholdMinutes ?? DEFAULT_IDLE_MINUTES;
  const [uptimeDraft, setUptimeDraft] = useState(String(persistedUptime));
  const [idleDraft, setIdleDraft] = useState(String(persistedIdle));
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const { startedAt, idleSince } = useDaemonStatusTimes(
    serverId,
    idleAutoRestart?.enabled === true,
  );
  const rowLayout = useSettingsRowLayout();
  // 运行/空闲时长展示用本地时钟，30s 一跳与 watchdog tick 对齐。
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt && !idleSince) return;
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [startedAt, idleSince]);
  // AdaptiveTextInput 是非受控组件（value prop 会被丢弃），回显靠 initialValue + resetKey
  // 重挂载；sheetSession 在每次打开时递增（先例：project-edit-sheet 的 urlResetKey）。
  const [sheetSession, setSheetSession] = useState(0);
  const header = useMemo<SheetHeader>(
    () => ({ title: t("settings.host.daemon.idleAutoRestart.sheetTitle") }),
    [t],
  );

  const uptimeValidation = useMemo(
    () => validateMinutes(uptimeDraft, UPTIME_MIN, UPTIME_MAX, t),
    [uptimeDraft, t],
  );
  const idleValidation = useMemo(
    () => validateMinutes(idleDraft, IDLE_MIN, IDLE_MAX, t),
    [idleDraft, t],
  );
  const canSave =
    uptimeValidation.value !== undefined && idleValidation.value !== undefined && !isSaving;

  const handleEnabledChange = useCallback(
    (next: boolean) => {
      if (!isConnected) return;
      void patchConfig({ idleAutoRestart: { enabled: next } }).catch((error) => {
        console.error("[HostPage] Failed to update idle auto-restart", error);
        Alert.alert(
          t("settings.host.daemon.idleAutoRestart.errorTitle"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [isConnected, patchConfig, t],
  );

  const handleOpen = useCallback(() => {
    setUptimeDraft(String(persistedUptime));
    setIdleDraft(String(persistedIdle));
    setSheetSession((n) => n + 1);
    setIsEditing(true);
  }, [persistedUptime, persistedIdle]);

  const handleClose = useCallback(() => {
    if (isSaving) return;
    setIsEditing(false);
  }, [isSaving]);

  const handleSave = useCallback(() => {
    if (!canSave || !isConnected) return;
    const uptimeThresholdMinutes = uptimeValidation.value;
    const idleThresholdMinutes = idleValidation.value;
    if (uptimeThresholdMinutes === undefined || idleThresholdMinutes === undefined) return;
    setIsSaving(true);
    void patchConfig({
      idleAutoRestart: {
        enabled: idleAutoRestart?.enabled ?? false,
        uptimeThresholdMinutes,
        idleThresholdMinutes,
      },
    })
      .then(() => {
        setIsEditing(false);
        return;
      })
      .catch((error) => {
        console.error("[HostPage] Failed to save idle auto-restart thresholds", error);
        Alert.alert(
          t("settings.host.daemon.idleAutoRestart.errorTitle"),
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => setIsSaving(false));
  }, [canSave, isConnected, uptimeValidation, idleValidation, idleAutoRestart, patchConfig, t]);

  // 离线时保留卡片并禁用控件（上游 no-connection-gated-render 规则：断连不隐藏已缓存内容）。
  // 守护进程启动时间一行是动态文本，要有自己的 testID；行组件只给字符串 hint 加样式，
  // 所以有状态行时用行布局的 hint 样式自己画这两行（与 SettingsRow 内部的画法一致）。
  const hint = t("settings.host.daemon.idleAutoRestart.hint");
  const statusLine = startedAt ? (
    <Text style={rowLayout.hint} testID="host-page-idle-auto-restart-started-at">
      {t("settings.host.daemon.idleAutoRestart.startedAtLine", {
        time: formatMessageTimestamp(startedAt),
        uptime: formatDuration(Math.max(0, nowMs - startedAt.getTime())),
      })}
      {idleSince
        ? ` · ${t("settings.host.daemon.idleAutoRestart.idleFor", {
            duration: formatDuration(Math.max(0, nowMs - idleSince.getTime())),
          })}`
        : null}
    </Text>
  ) : null;

  return (
    <>
      <SettingsCard testID="host-page-idle-auto-restart-card">
        <SettingsRow
          label={t("settings.host.daemon.idleAutoRestart.title")}
          hint={
            statusLine ? (
              <>
                <Text style={rowLayout.hint}>{hint}</Text>
                {statusLine}
              </>
            ) : (
              hint
            )
          }
        >
          {/* 尾部控件组：gap 隔开 Switch 与按钮，避免按钮 focus outline 压到 Switch */}
          <View style={styles.rowControls}>
            <Switch
              value={idleAutoRestart?.enabled === true}
              onValueChange={handleEnabledChange}
              disabled={!isConnected}
              accessibilityLabel={t("settings.host.daemon.idleAutoRestart.title")}
              testID="host-page-idle-auto-restart-switch"
            />
            <Button
              variant="outline"
              onPress={handleOpen}
              disabled={!isConnected}
              testID="host-page-idle-auto-restart-edit"
            >
              {t("settings.host.daemon.idleAutoRestart.settings")}
            </Button>
          </View>
        </SettingsRow>
      </SettingsCard>

      {isEditing ? (
        <AdaptiveModalSheet
          header={header}
          visible
          onClose={handleClose}
          testID="host-page-idle-auto-restart-sheet"
          desktopMaxWidth={560}
        >
          <Field
            label={t("settings.host.daemon.idleAutoRestart.uptimeLabel")}
            hint={t("settings.host.daemon.idleAutoRestart.uptimeHint")}
            error={uptimeValidation.error}
            testID="host-page-idle-auto-restart-uptime-field"
          >
            <FormTextInput
              initialValue={String(persistedUptime)}
              resetKey={`uptime-${sheetSession}`}
              onChangeText={setUptimeDraft}
              inputMode="numeric"
              testID="host-page-idle-auto-restart-uptime-input"
            />
          </Field>
          <Field
            label={t("settings.host.daemon.idleAutoRestart.idleLabel")}
            hint={t("settings.host.daemon.idleAutoRestart.idleHint")}
            error={idleValidation.error}
            testID="host-page-idle-auto-restart-idle-field"
          >
            <FormTextInput
              initialValue={String(persistedIdle)}
              resetKey={`idle-${sheetSession}`}
              onChangeText={setIdleDraft}
              inputMode="numeric"
              testID="host-page-idle-auto-restart-idle-input"
            />
          </Field>
          <View style={styles.sheetActions}>
            <Button
              variant="ghost"
              size="sm"
              onPress={handleClose}
              disabled={isSaving}
              testID="host-page-idle-auto-restart-cancel"
            >
              {t("settings.host.daemon.idleAutoRestart.cancel")}
            </Button>
            <Button
              variant="default"
              size="sm"
              onPress={handleSave}
              disabled={!isConnected || !canSave}
              testID="host-page-idle-auto-restart-save"
            >
              {t("settings.host.daemon.idleAutoRestart.save")}
            </Button>
          </View>
        </AdaptiveModalSheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  rowControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  sheetActions: {
    flexDirection: "row",
    gap: theme.spacing[3],
    justifyContent: "flex-end",
  },
}));
