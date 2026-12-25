import { Navigate, Route, Routes } from "react-router-dom";
import { Landing } from "./pages/Landing";
import { Download } from "./pages/Download";
import { Share } from "./pages/Share";
import { Invite } from "./pages/Invite";
import { ConsentPopup } from "./components/ConsentPopup";

// ByteBox web = the funnel into the mobile app: app-intro landing, direct APK
// download, and the public share-link page that redirects visitors into the app.
export default function App() {
  return (
    <>
      {/* Privacy consent, shown once per browser above whatever page is routed. */}
      <ConsentPopup />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/download" element={<Download />} />
        <Route path="/s/:token" element={<Share />} />
        <Route path="/c/:token" element={<Invite kind="channel" />} />
        <Route path="/g/:token" element={<Invite kind="group" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
