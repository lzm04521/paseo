import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOptionalToast } from "@/contexts/toast-context";
import { useRelinquishWorkspaceSwitch } from "@/mobile-panels/switch-cover";
import type { WorkspaceRef } from "@/workspace/ref";
import { createWorkspaceScreenModels, type WorkspaceScreenModels } from "./models";
import { createWorkspaceHostPort } from "./production-host";

/**
 * Owns the deck's per-workspace screen models, wiring each model's `onUserAction` to relinquish
 * an opening workspace switch cover only while that workspace is the active selection.
 */
export function useWorkspaceScreenModels(
  activeSelection: WorkspaceRef | null,
): WorkspaceScreenModels {
  const relinquishWorkspaceSwitch = useRelinquishWorkspaceSwitch();
  const toast = useOptionalToast();
  const { t } = useTranslation();
  const activeSelectionRef = useRef(activeSelection);
  activeSelectionRef.current = activeSelection;
  // Fork: the host port outlives renders (models are created once), so the refusal notice is
  // read through a ref to pick up the latest toast API and translation.
  const notifyLastAgentTabProtectedRef = useRef<() => void>(() => undefined);
  notifyLastAgentTabProtectedRef.current = useCallback(() => {
    toast?.show(t("workspace.tabs.toasts.cannotCloseLastAgent"), { variant: "warning" });
  }, [t, toast]);
  const notifyLastAgentTabProtected = useCallback(() => {
    notifyLastAgentTabProtectedRef.current();
  }, []);
  const [models] = useState(() =>
    createWorkspaceScreenModels((workspace) =>
      createWorkspaceHostPort({
        onUserAction: () => {
          if (activeSelectionRef.current === workspace) {
            relinquishWorkspaceSwitch(workspace);
          }
        },
        onLastAgentTabProtected: notifyLastAgentTabProtected,
      }),
    ),
  );
  useEffect(() => () => models.disposeAll(), [models]);
  return models;
}
