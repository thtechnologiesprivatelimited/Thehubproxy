import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2 } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { Button, Field, inputClass, Modal, toast } from "../../components/ui";

const EXPIRY_OPTIONS = [
  { label: "Never", days: 0 },
  { label: "1 day", days: 1 },
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
];

/**
 * Creates a share link. Every option here is one the API already enforces:
 * permission, an optional password, an expiry and a download cap. Nothing is
 * decorative.
 */
export function ShareDialog({
  fileId,
  folderId,
  name,
  onClose,
}: {
  fileId?: string;
  folderId?: string;
  name: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [permission, setPermission] = useState<"view" | "download">("download");
  const [password, setPassword] = useState("");
  const [expiresDays, setExpiresDays] = useState(0);
  const [maxDownloads, setMaxDownloads] = useState("");
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createShare({
        file_id: fileId,
        folder_id: folderId,
        permission,
        password: password || undefined,
        expires_days: expiresDays || undefined,
        max_downloads: maxDownloads ? Number(maxDownloads) : null,
      });
      setUrl(res.url);
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the link");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the link and copy it manually.");
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={url ? "Link ready" : "Share link"}
      footer={
        url ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={create} loading={busy}>
              <Link2 size={15} />
              Create link
            </Button>
          </>
        )
      }
    >
      {url ? (
        <div>
          <p className="mb-3 text-sm text-text-muted">
            Anyone with this link can open <span className="font-medium text-text">{name}</span>.
          </p>
          <div className="flex gap-2">
            <input readOnly value={url} className={`${inputClass} font-mono text-[12px]`} onFocus={(e) => e.target.select()} />
            <Button variant="secondary" onClick={copy}>
              {copied ? <Check size={15} className="text-success" /> : <Copy size={15} />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-text-muted">
            Sharing <span className="font-medium text-text">{name}</span>
          </p>

          <Field label="People with the link can">
            <div className="flex gap-2">
              {(["view", "download"] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setPermission(p)}
                  className={`flex-1 rounded-[10px] border px-3 py-2 text-sm capitalize transition-colors ${
                    permission === p
                      ? "border-accent bg-accent-soft font-medium text-accent"
                      : "border-border text-text-muted hover:bg-surface-2"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Link expires">
            <div className="flex gap-2">
              {EXPIRY_OPTIONS.map((o) => (
                <button
                  key={o.days}
                  onClick={() => setExpiresDays(o.days)}
                  className={`flex-1 rounded-[10px] border px-2 py-2 text-[13px] transition-colors ${
                    expiresDays === o.days
                      ? "border-accent bg-accent-soft font-medium text-accent"
                      : "border-border text-text-muted hover:bg-surface-2"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Password" hint="Optional. Required to save the file.">
            <input
              className={inputClass}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="No password"
              autoComplete="new-password"
            />
          </Field>

          <Field label="Save limit" hint="Optional. The link stops working after this many saves.">
            <input
              className={inputClass}
              value={maxDownloads}
              onChange={(e) => setMaxDownloads(e.target.value.replace(/\D/g, ""))}
              placeholder="Unlimited"
              inputMode="numeric"
            />
          </Field>

          {error && <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}
        </div>
      )}
    </Modal>
  );
}
