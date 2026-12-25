import { Navigate, Route, Routes } from "react-router-dom";
import { Landing } from "./pages/Landing";
import { Download } from "./pages/Download";
import { Share } from "./pages/Share";
import { Store } from "./pages/Store";
import { Invited } from "./pages/Invited";
import { InviteOpen } from "./pages/InviteOpen";
import { ConsentPopup } from "./components/ConsentPopup";
import { GetAppPopup } from "./components/GetAppPopup";

// ByteBox web = the funnel into the mobile app: app-intro landing, the Play
// Store hand-off, and the public share/invite pages that redirect visitors
// into the app.
export default function App() {
  return (
    <>
      {/* Privacy consent, shown once per browser above whatever page is routed. */}
      <ConsentPopup />
      {/* Play Store nudge, once per session, queued behind the consent popup. */}
      <GetAppPopup />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/download" element={<Download />} />
        <Route path="/s/:token" element={<Share />} />
        <Route path="/store/:token" element={<Store />} />
        <Route path="/r/:code" element={<Invited />} />
        {/* Channel/group invites — the app claims these as App Links; this is
            the no-app fallback that routes to Play with the invite intact. */}
        <Route path="/c/:token" element={<InviteOpen kind="c" />} />
        <Route path="/g/:token" element={<InviteOpen kind="g" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
