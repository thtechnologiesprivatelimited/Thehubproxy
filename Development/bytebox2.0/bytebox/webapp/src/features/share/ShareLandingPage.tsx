import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Check,
  Download,
  FolderOpen,
  Link2Off,
  Lock,
  Smartphone,
} from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { Button, ErrorState, Field, inputClass, Skeleton } from "../../components/ui";
import { FileBadge, FolderGlyph } from "../../components/FileIcon";
import { formatBytes, kindLabel } from "../../lib/format";
import { useSession } from "../../lib/session";
import type { SharedFile } from "../../lib/types";

/**
 * The public share landing, and the one screen on this app that a signed-out
 * stranger is expected to see.
 *
 * Saving is a refcount bump server-side, so a save costs no bytes and is instant
 * even for a 4 GB video. That is the whole growth loop: someone opens a link on
 * a desktop, saves it, and now has an account.
 */
export function ShareLandingPage() {
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const { status } = useSession();
  const [password, setPassword] = useState("");
  const [saved, setSaved] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const share = useQuery({
    queryKey: ["share", token],
    queryFn: () => api.getShare(token),
    retry: false,
    // Viewing bumps the owner's view_count, so do not re-fire on remount.
    staleTime: Infinity,
  });

  const save = useMutation({
    mutationFn: () => api.saveShare(token, password || undefined),
    onSuccess: (res) => {
      setError(null);
      setSaved({ id: res.file.id, name: res.file.name });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "password_required") {
        setError("That password is not right.");
        return;
      }
      setError(err instanceof ApiError ? err.message : "Could not save this file.");
    },
  });

  const signedIn = status === "signed-in";
  const goSignIn = () => navigate(`/login?next=${encodeURIComponent(`/s/${token}`)}`);

  return (
    <div className="min-h-full bg-bg">
      <header className="flex items-center justify-between px-4 py-3.5 sm:px-6">
        <Link to="/" className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-accent text-[15px] font-bold text-white">
            B
          </span>
          <span className="text-[15px] font-semibold tracking-tight">ByteBox</span>
        </Link>
        {!signedIn && (
          <Button variant="secondary" onClick={goSignIn}>
            Sign in
          </Button>
        )}
      </header>

      <main className="mx-auto max-w-lg px-4 pb-16 sm:px-6">
        {share.isPending ? (
          <div className="rounded-[16px] border border-border bg-surface p-5">
            <Skeleton className="aspect-video w-full rounded-[12px]" />
            <Skeleton className="mt-4 h-4 w-2/3" />
            <Skeleton className="mt-2 h-3 w-1/3" />
            <Skeleton className="mt-5 h-10 w-full rounded-[10px]" />
          </div>
        ) : share.error ? (
          <UnavailableCard error={share.error} />
        ) : share.data?.folder ? (
          <FolderCard folder={share.data.folder} ownerName={share.data.owner_name} />
        ) : !share.data?.file ? (
          <UnavailableCard error={new ApiError(404, "not_found", "This link has no content.")} />
        ) : (
          <div className="rounded-[16px] border border-border bg-surface p-5 shadow-sm">
            <Hero
              posterUrl={share.data.poster_url}
              streamUrl={share.data.stream_url}
              previewUrl={share.data.preview_url}
              file={share.data.file}
            />

            <div className="mt-4">
              <h1 className="break-words text-[17px] font-semibold">{share.data.file.name}</h1>
              <p className="tnum mt-0.5 text-[13px] text-text-muted">
                {kindLabel[share.data.file.kind]} · {formatBytes(share.data.file.size_bytes)} · shared by{" "}
                {share.data.owner_name}
              </p>
            </div>

            {saved ? (
              <div className="mt-5">
                <div className="flex items-center gap-2.5 rounded-[12px] bg-success-soft px-4 py-3">
                  <Check size={18} className="shrink-0 text-success" />
                  <p className="text-[13px] font-medium text-success">Saved to your ByteBox</p>
                </div>
                <Button variant="primary" className="mt-3 w-full" onClick={() => navigate("/files")}>
                  Open in my files
                  <ArrowRight size={16} />
                </Button>
              </div>
            ) : (
              <div className="mt-5 space-y-3">
                {share.data.has_password && signedIn && (
                  <Field label="Password" error={error ?? undefined}>
                    <input
                      className={inputClass}
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="This link is protected"
                      autoComplete="off"
                    />
                  </Field>
                )}

                {error && !share.data.has_password && (
                  <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>
                )}

                {signedIn ? (
                  <Button
                    variant="primary"
                    className="w-full"
                    loading={save.isPending}
                    onClick={() => save.mutate()}
                    disabled={share.data.has_password && !password}
                  >
                    <Download size={16} />
                    Save to my ByteBox
                  </Button>
                ) : (
                  <>
                    <Button variant="primary" className="w-full" onClick={goSignIn}>
                      Sign in to save this file
                    </Button>
                    <p className="text-center text-[12px] text-text-faint">
                      Saving costs you nothing to store twice: ByteBox keeps one copy of identical content.
                    </p>
                  </>
                )}

                {share.data.has_password && !signedIn && (
                  <p className="flex items-center justify-center gap-1.5 text-center text-[12px] text-text-faint">
                    <Lock size={12} />
                    This link is password protected
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        <a
          href="https://play.google.com/store/apps/details?id=com.byteboxapp.com"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 flex items-center gap-3 rounded-[14px] border border-border bg-surface px-4 py-3.5 transition-colors hover:bg-surface-2"
        >
          <Smartphone size={18} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">Get ByteBox on Android</span>
            <span className="block text-[12px] text-text-muted">Back up your photos and videos automatically</span>
          </span>
          <ArrowRight size={15} className="shrink-0 text-text-faint" />
        </a>
      </main>
    </div>
  );
}

function Hero({
  posterUrl,
  streamUrl,
  previewUrl,
  file,
}: {
  posterUrl: string;
  streamUrl?: string;
  previewUrl: string;
  file: SharedFile;
}) {
  // The full stream is public only for video and audio on links without a
  // password. Everything else falls back to the teaser clip the transcode worker
  // cut, then to the poster, then to a plain type badge. There is deliberately
  // no public URL for image bytes, so an image share shows its badge until it is
  // saved.
  const playable = streamUrl || previewUrl;

  if (playable) {
    return (
      <video
        src={playable}
        poster={posterUrl || undefined}
        controls
        playsInline
        preload="metadata"
        className="aspect-video w-full rounded-[12px] bg-black"
      />
    );
  }

  if (posterUrl) {
    return <img src={posterUrl} alt="" className="aspect-video w-full rounded-[12px] object-cover" />;
  }

  return (
    <div className="flex aspect-video w-full items-center justify-center rounded-[12px] bg-surface-2">
      <FileBadge kind={file.kind} size={64} />
    </div>
  );
}

function FolderCard({
  folder,
  ownerName,
}: {
  folder: NonNullable<import("../../lib/types").ShareView["folder"]>;
  ownerName: string;
}) {
  const totalBytes = folder.files.reduce((n, f) => n + f.size_bytes, 0);

  return (
    <div className="rounded-[16px] border border-border bg-surface p-5 shadow-sm">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-[12px] bg-accent-soft">
          <FolderGlyph size={22} />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-[17px] font-semibold">{folder.name}</h1>
          <p className="tnum text-[13px] text-text-muted">
            {folder.subfolders.length + folder.files.length} items · {formatBytes(totalBytes)} · shared by {ownerName}
          </p>
        </div>
      </div>

      <ul className="mt-4 max-h-[380px] divide-y divide-border overflow-y-auto rounded-[12px] border border-border">
        {folder.subfolders.map((sub) => (
          <li key={sub.id} className="flex items-center gap-3 px-3 py-2.5">
            <FolderGlyph size={18} />
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{sub.name}</span>
          </li>
        ))}
        {folder.files.map((f) => (
          <li key={f.id} className="flex items-center gap-3 px-3 py-2.5">
            <FileBadge kind={f.kind} size={30} />
            <span className="min-w-0 flex-1 truncate text-[13px]">{f.name}</span>
            <span className="tnum shrink-0 text-[12px] text-text-muted">{formatBytes(f.size_bytes)}</span>
          </li>
        ))}
        {!folder.subfolders.length && !folder.files.length && (
          <li className="px-3 py-6 text-center text-[13px] text-text-faint">This folder is empty</li>
        )}
      </ul>

      {/* handleSaveShare resolves the share through a query that inner-joins
          `files`, so a folder link has nothing to save. Say so rather than
          offering a button that 404s. */}
      <div className="mt-4 flex items-start gap-2.5 rounded-[12px] bg-surface-2 px-4 py-3">
        <FolderOpen size={16} className="mt-0.5 shrink-0 text-text-faint" />
        <p className="text-[12px] leading-relaxed text-text-muted">
          Folder links can be browsed but not saved in one go yet. Ask for a link to an individual file, or open this
          in the ByteBox app.
        </p>
      </div>
    </div>
  );
}

function UnavailableCard({ error }: { error: unknown }) {
  const status = error instanceof ApiError ? error.status : 0;
  const gone = status === 410;

  return (
    <div className="rounded-[16px] border border-border bg-surface p-6">
      <ErrorState
        message={
          gone
            ? error instanceof ApiError && error.code === "revoked"
              ? "This link was revoked by the person who shared it."
              : "This link has expired."
            : "This link is invalid or was removed."
        }
      />
      <div className="mt-2 flex justify-center">
        <Link to="/" className="flex items-center gap-1.5 text-[13px] font-medium text-accent hover:underline">
          <Link2Off size={14} />
          Go to ByteBox
        </Link>
      </div>
    </div>
  );
}
