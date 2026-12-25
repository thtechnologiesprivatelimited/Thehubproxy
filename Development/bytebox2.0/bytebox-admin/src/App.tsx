import { Navigate, Route, Routes } from "react-router-dom";
import { auth } from "./lib/api";
import Layout from "./components/Layout";
import Login from "./pages/Login";
import ForceUpdate from "./pages/ForceUpdate";
import Notifications from "./pages/Notifications";
import Compose from "./pages/Compose";
import CampaignDetail from "./pages/CampaignDetail";
import Analytics from "./pages/Analytics";
import Users from "./pages/Users";
import UserDetail from "./pages/UserDetail";

function RequireAuth({ children }: { children: React.ReactNode }) {
  if (!auth.token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route path="/" element={<Navigate to="/analytics" replace />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/users" element={<Users />} />
        <Route path="/users/:id" element={<UserDetail />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/notifications/new" element={<Compose />} />
        <Route path="/notifications/:id" element={<CampaignDetail />} />
        <Route path="/notifications/:id/edit" element={<Compose />} />
        <Route path="/force-update" element={<ForceUpdate />} />
      </Route>
      <Route path="*" element={<Navigate to="/notifications" replace />} />
    </Routes>
  );
}
