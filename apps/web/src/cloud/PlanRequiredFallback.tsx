/**
 * Minimal open-core fallback for 402 `payment_required` events (e.g. a Desktop
 * or open-core web client connected to https://thrivima.com whose free documents are used up).
 * Cloud builds replace this via `@cloud.PlanRequiredModal`.
 */
import { cloud } from "./registry";
import { useEffect, useState } from "react";
import { PLAN_REQUIRED_EVENT } from "../api/http";
import { phrase } from "../i18n";
import { Button, Dialog } from "../ui";

interface Refusal {
  message?: string;
  details?: { paid_workspace_elsewhere?: boolean; trial_days?: number };
}

export function PlanRequiredFallback({ go }: { go: (path: string) => void }) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const body = (e as CustomEvent<{ error?: Refusal } | undefined>).detail;
      setRefusal(body?.error ?? {});
    };
    window.addEventListener(PLAN_REQUIRED_EVENT, on);
    return () => window.removeEventListener(PLAN_REQUIRED_EVENT, on);
  }, []);
  const close = () => setRefusal(null);
  const elsewhere = refusal?.details?.paid_workspace_elsewhere;
  return (
    <Dialog
      open={refusal != null}
      onOpenChange={(o) => !o && close()}
      title={elsewhere ? "This workspace has no plan" : refusal?.details?.trial_days ? "Your free trial has ended" : "You have no room for another document"}
      description={refusal?.message ?? "Choose a plan to create more documents. Your existing documents stay open."}
      size={400}
      footer={
        <>
          <Button onClick={close}>{phrase("Not now")}</Button>
          <Button
            variant="primary"
            onClick={() => {
              close();
              cloud.openBilling?.(go);
            }}
          >
            {phrase("See plans")}
          </Button>
        </>
      }
    />
  );
}
