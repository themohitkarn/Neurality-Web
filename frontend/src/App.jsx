import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { useState, useEffect, useRef, lazy, Suspense } from "react";
import { AnimatePresence } from "framer-motion";

import Navbar from "./components/Navbar";
import MobileBottomNav from "./components/MobileBottomNav";
import { useAuth } from "./context/AuthContext";
import { ProtectedRoute, GuestRoute } from "./components/ProtectedRoute";
import NotificationHandler from "./components/NotificationHandler";
import CallInterface from "./components/CallInterface";
import MediaViewer from "./components/MediaViewer";
import { useCall } from "./context/CallContext";
import BiometricLock from "./components/BiometricLock";
import PWAInstallPrompt from "./components/PWAInstallPrompt";
const Home = lazy(() => import("./pages/Home"));
const Chat = lazy(() => import("./pages/Chat"));
const Explore = lazy(() => import("./pages/Explore"));
const Login = lazy(() => import("./pages/Login"));
const Notifications = lazy(() => import("./pages/Notifications"));
const Profile = lazy(() => import("./pages/Profile"));
const EditProfile = lazy(() => import("./pages/EditProfile"));
const Beat = lazy(() => import("./pages/Beat"));
const Settings = lazy(() => import("./pages/Settings"));
const Stalk = lazy(() => import("./pages/Stalk"));
const Signup = lazy(() => import("./pages/Signup"));
const Drop = lazy(() => import("./pages/Drop"));
const Saved = lazy(() => import("./pages/Saved"));
const Admin = lazy(() => import("./pages/Admin"));
const Landing = lazy(() => import("./pages/Landing"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const LegalPage = lazy(() => import("./pages/LegalPage"));
const PublicPost = lazy(() => import("./pages/PublicPost"));
const NotFound = lazy(() => import("./pages/NotFound"));


function AppShell() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [isLocked, setIsLocked] = useState(false);
  const initializedUserLockRef = useRef(null);

  useEffect(() => {
    if (!user?.id) {
      initializedUserLockRef.current = null;
      setIsLocked(false);
      return;
    }
    if (initializedUserLockRef.current === user.id) return;
    initializedUserLockRef.current = user.id;
    const settings = user.settings || {};
    const hasConfiguredFactor =
      Boolean(settings.app_lock_has_pin) ||
      Number(settings.app_lock_passkey_count || 0) > 0;
    setIsLocked(Boolean(settings.biometric_lock_enabled && hasConfiguredFactor));
  }, [user]);
  const isChatPage = location.pathname.startsWith("/chat");
  useEffect(() => {
    const routeName = location.pathname.split("/").filter(Boolean)[0] || "home";
    const names = { home: "Orbit", explore: "Explore", profile: "Profile", drop: "Create", beat: "Beats", settings: "Settings", stalk: "Search", saved: "Saved posts", notifications: "Notifications", chat: "Messages", admin: "Admin" };
    document.title = `${names[routeName] || "Neurality"} | Neurality`;
  }, [location.pathname]);
  
  const { 
    isCallInterfaceOpen, 
    setIsCallInterfaceOpen,
    activeCall,
    callStatus,
    localStream,
    remoteStream,
    acceptCall,
    rejectCall,
    endCall
  } = useCall();

  return (
    <>
      <AnimatePresence>
        {isLocked && (
          <BiometricLock
            onUnlock={() => setIsLocked(false)}
            onLogout={logout}
          />
        )}
      </AnimatePresence>
      <div
        className={`min-h-screen min-h-[100dvh] overflow-x-clip ${!isChatPage ? "lg:grid lg:grid-cols-[240px_minmax(0,1fr)]" : "flex flex-col"} ${isLocked ? "blur-xl grayscale opacity-50 pointer-events-none" : ""}`}
        style={{ background: "var(--bg)" }}
      >
        {!isChatPage && <Navbar onLogout={logout} />}
        <main className={`relative min-w-0 pb-0 lg:pb-0 ${isChatPage ? "flex-1 h-full" : ""}`}>
          <Outlet />
        </main>
        <NotificationHandler />
        <MediaViewer />
        <CallInterface 
          isOpen={isCallInterfaceOpen}
          onClose={() => setIsCallInterfaceOpen(false)}
          callData={activeCall || {}}
          status={callStatus}
          localStream={localStream}
          remoteStream={remoteStream}
          onAnswer={acceptCall}
          onReject={rejectCall}
          onHangup={endCall}
        />
        {!isChatPage && <MobileBottomNav />}
        <PWAInstallPrompt />
      </div>
    </>
  );
}


export default function App() {
  return (
    <Suspense fallback={<div className="grid min-h-screen place-items-center" style={{ background: "var(--bg)", color: "var(--text-muted)" }}>Loading Neurality…</div>}>
    <Routes>
      <Route
        path="/"
        element={<Landing />}
      />
      <Route path="/terms" element={<LegalPage type="terms" />} />
      <Route path="/privacy" element={<LegalPage type="privacy" />} />
      <Route path="/community-guidelines" element={<LegalPage type="community" />} />
      <Route path="/post/:id" element={<PublicPost />} />
      <Route
        path="/login"
        element={
          <GuestRoute>
            <Login />
          </GuestRoute>
        }
      />
      <Route
        path="/forgot-password"
        element={
          <GuestRoute>
            <ForgotPassword />
          </GuestRoute>
        }
      />
      <Route
        path="/signup"
        element={
          <GuestRoute>
            <Signup />
          </GuestRoute>
        }
      />

      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route path="/home" element={<Home />} />
          <Route path="/chat" element={<Chat />}>
            <Route path=":conversationId" element={<Chat />} />
            <Route path=":conversationId/details" element={<Chat />} />
          </Route>
          <Route path="/explore" element={<Explore />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/profile/edit" element={<EditProfile />} />
          <Route path="/profile/:id" element={<Profile />} />
          <Route path="/drop" element={<Drop />} />
          <Route path="/beat" element={<Beat />} />
          <Route path="/reels" element={<Navigate to="/beat" replace />} />
          <Route path="/settings" element={<Settings />}>
            <Route path=":category" element={<Settings />} />
          </Route>
          <Route path="/stalk" element={<Stalk />} />
          <Route path="/saved" element={<Saved />} />
          <Route path="/admin" element={<Admin />} />
        </Route>
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
  );
}
