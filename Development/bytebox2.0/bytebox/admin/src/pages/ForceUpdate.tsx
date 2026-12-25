import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { AppConfig } from "../lib/types";
import { Button, Card, Field, inputClass, Toggle } from "../lib/ui";

export default function ForceUpdate() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["app-config"],
    queryFn: api.getAppConfig,
  });

  const [form, setForm] = useState<AppConfig | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data) setForm(data);
  }, [data]);

  const save = useMutation({
    mutationFn: (cfg: AppConfig) => api.updateAppConfig(cfg),
    onSuccess: (cfg) => {
      qc.setQueryData(["app-config"], cfg);
      setForm(cfg);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  if (isLoading) return <p className="text-sm text-[var(--color-text-muted)]">Loading…</p>;
  if (error) return <p className="text-sm text-[var(--color-danger)]">{(error as ApiError).message}</p>;
  if (!form) return null;

  const set = <K extends keyof AppConfig>(k: K, v: AppConfig[K]) =>
    setForm((f) => (f ? { ...f, [k]: v } : f));

  const lockoutRisk = form.force_enabled && form.min_build > form.latest_build;

  return (
    <div>
      <header className="mb-6">
        <h1 className="text-xl font-semibold">Force Update</h1>
        <p className="mt-1 text-sm text-[var(--color-text-muted)]">
          Controls the version gate served at <code>/v1/version</code>. Changes take effect on the
          next app launch — no redeploy.
        </p>
      </header>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (form) save.mutate(form);
        }}
        className="space-y-6"
      >
        <Card className="space-y-5 p-6">
          <Toggle
            checked={form.force_enabled}
            onChange={(v) => set("force_enabled", v)}
            label="Force update enabled"
          />
          <Toggle
            checked={form.skippable}
            onChange={(v) => set("skippable", v)}
            label="Allow users to skip (show a “Later” option on the block screen)"
          />
        </Card>

        <Card className="grid grid-cols-2 gap-5 p-6">
          <Field label="Minimum build" hint="Builds below this are force-gated.">
            <input
              type="number"
              min={0}
              value={form.min_build}
              onChange={(e) => set("min_build", Number(e.target.value))}
              className={inputClass}
            />
          </Field>
          <Field label="Latest build" hint="Builds below this get the soft nudge.">
            <input
              type="number"
              min={0}
              value={form.latest_build}
              onChange={(e) => set("latest_build", Number(e.target.value))}
              className={inputClass}
            />
          </Field>
          <Field label="Latest version name">
            <input
              value={form.latest_name}
              onChange={(e) => set("latest_name", e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label="Store URL (Android)">
            <input
              value={form.store_url}
              onChange={(e) => set("store_url", e.target.value)}
              className={inputClass}
            />
          </Field>
        </Card>

        <Card className="space-y-5 p-6">
          <Field label="Force message" hint="Shown on the hard block screen.">
            <textarea
              rows={2}
              value={form.force_message}
              onChange={(e) => set("force_message", e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label="Soft message" hint="Shown on the dismissible home banner.">
            <textarea
              rows={2}
              value={form.soft_message}
              onChange={(e) => set("soft_message", e.target.value)}
              className={inputClass}
            />
          </Field>
        </Card>

        {lockoutRisk && (
          <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-soft)] p-3 text-sm text-[var(--color-warning)]">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
            <span>
              Minimum build ({form.min_build}) is higher than the latest build ({form.latest_build}).
              This will force-gate <strong>every</strong> install. Make sure that is intended.
            </span>
          </div>
        )}

        {save.error && (
          <p className="text-sm text-[var(--color-danger)]">{(save.error as ApiError).message}</p>
        )}

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save changes"}
          </Button>
          {saved && (
            <span className="flex items-center gap-1 text-sm text-[var(--color-success)]">
              <Check size={16} /> Saved
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
