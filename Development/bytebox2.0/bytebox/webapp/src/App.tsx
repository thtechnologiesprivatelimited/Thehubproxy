import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Spinner, Toaster } from "./components/ui";
import { useSession } from "./lib/session";
import { uploadQueue } from "./features/upload/queue";
import { UploadTargetProvider } from "./features/upload/UploadTarget";
import { Shell } from "./app/Shell";
import { LoginPage } from "./features/auth/LoginPage";
import { VerifyEmailPage } from "./features/auth/VerifyEmailPage";
import { ShareLandingPage } from "./features/share/ShareLandingPage";
import { DashboardPage } from "./features/dashboard/DashboardPage";
import { FilesPage } from "./features/files/FilesPage";
import { ScopedFilesPage } from "./features/files/ScopedFilesPage";
import { TypeFilesPage } from "./features/files/TypeFilesPage";
import { SearchPage } from "./features/search/SearchPage";
import { SharedPage } from "./features/shared/SharedPage";
import { StoragePage } from "./features/storage/StoragePage";
import { TrashPage } from "./features/trash/TrashPage";
import { NotificationsPage } from "./features/notifications/NotificationsPage";
import { SettingsPage } from "./features/settings/SettingsPage";

export default function App() {
  const { status, user } = useSession();
  const location = useLocation();
  const queryClient = useQueryClient();

  // A finished upload changes the folder listing and the storage figures, and
  // both are server-owned, so refetch rather than patching the cache by hand.
  useEffect(
    () =>
      uploadQueue.onComplete(() => {
        void queryClient.invalidateQueries({ queryKey: ["files"] });
        void queryClient.invalidateQueries({ queryKey: ["me"] });
      }),
    [queryClient],
  );

  if (status === "bootstrapping") {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="text-accent" />
      </div>
    );
  }

  // The share landing is public and must render in every auth state: it is the
  // one page a stranger is expected to arrive on, and bouncing them to a login
  // wall is exactly the drop-off it exists to prevent.
  const shareRoute = <Route path="/s/:token" element={<ShareLandingPage />} />;

  if (status === "signed-out") {
    return (
      <>
        <Routes>
          {shareRoute}
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname }} />} />
        </Routes>
        <Toaster />
      </>
    );
  }

  // Parity with the Android app's RootGate: an account that has an email but has
  // not confirmed it is held at the verification screen. This is a product gate,
  // not a security control, and the API is not relying on it either.
  const needsEmailVerification = !!user?.email && !user.email_verified;
  if (needsEmailVerification) {
    return (
      <>
        <Routes>
          {shareRoute}
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="*" element={<Navigate to="/verify-email" replace />} />
        </Routes>
        <Toaster />
      </>
    );
  }

  return (
    <UploadTargetProvider>
      <Routes>
        {shareRoute}
        <Route path="/login" element={<AfterLogin />} />
        <Route path="/verify-email" element={<Navigate to="/" replace />} />
        <Route element={<Shell />}>
          <Route index element={<DashboardPage />} />
          <Route path="/files" element={<FilesPage />} />
          <Route path="/files/f/:folderId" element={<FilesPage />} />
          <Route path="/type/:kind" element={<TypeFilesPage />} />
          <Route path="/recent" element={<ScopedFilesPage scope="recent" />} />
          <Route path="/starred" element={<ScopedFilesPage scope="starred" />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/shared" element={<SharedPage />} />
          <Route path="/storage" element={<StoragePage />} />
          <Route path="/trash" element={<TrashPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <Toaster />
    </UploadTargetProvider>
  );
}

/**
 * Where a freshly signed-in user lands.
 *
 * Someone who hit a share link while signed out is sent to /login?next=/s/token,
 * so signing in has to return them to the file they were trying to save rather
 * than dumping them on the dashboard.
 */
function AfterLogin() {
  const [params] = useSearchParams();
  const next = params.get("next");
  // Only same-site paths, so a crafted ?next= cannot bounce anyone off-site.
  const safe = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  return <Navigate to={safe} replace />;
}
