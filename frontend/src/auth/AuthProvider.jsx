import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../supabase";
import toast from "react-hot-toast";
import { AuthContext } from "./AuthContext";
import { clearUserDataForUserSwitch, migrateGuestDataToUser } from "../utils/userCleanup";
import { handleUserSwitch } from "../utils/userSwitchTransaction";
import { requestAccountDeletion } from "../services/accountService";
import { registerNativeListeners } from "../utils/nativePlatform";

const SESSION_CACHE_KEY = "shifter_cached_session";
const CURRENT_USER_ID_KEY = "shifter_current_user_id";

/** Read the last known session from localStorage synchronously (works offline). */
function readCachedSession() {
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Persist session to localStorage so it survives network outages. */
function cacheSession(session) {
  try {
    if (session) {
      localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(SESSION_CACHE_KEY);
    }
  } catch {
    // localStorage may be unavailable in private browsing — fail silently
  }
}

export function AuthProvider({ children }) {
  // Initialise immediately from cache — no network required
  const [session, setSession] = useState(() => readCachedSession());
  // If we already have a cached session, mark loading as done straight away
  const [sessionLoading, setSessionLoading] = useState(() => readCachedSession() === null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authReason, setAuthReason] = useState(null);
  const navigate = useNavigate();
  const nativeAuthHandledRef = useRef(false);
  const lastWelcomedUserIdRef = useRef(null);

  const openAuthWithReason = (reason) => {
    setAuthReason(reason);
    setShowAuthModal(true);
  };

  useEffect(() => {
    // Try to get the live session from Supabase (may fail if offline — that's OK,
    // we already have the cached session in state above).
    supabase.auth.getSession()
      .then(async ({ data: { session: existingSession }, error }) => {
        if (existingSession) {
          const prevUserId = localStorage.getItem(CURRENT_USER_ID_KEY);
          const newUserId = existingSession.user?.id;
          if (prevUserId && newUserId && prevUserId !== newUserId) {
            await handleUserSwitch({ previousUserId: prevUserId, nextUserId: newUserId });
          }
          if (newUserId) {
            localStorage.setItem(CURRENT_USER_ID_KEY, newUserId);
            migrateGuestDataToUser(newUserId).catch(() => {});
          }
          setSession(existingSession);
          cacheSession(existingSession);
        } else if (!error && (typeof navigator === "undefined" || navigator.onLine !== false)) {
          // Online check confirmed no active Supabase session — clear stale cached session
          cacheSession(null);
          setSession(null);
        }
        setSessionLoading(false);
      })
      .catch((err) => {
        // Offline or Supabase unreachable — rely on cached session loaded above
        console.debug("Note: Could not reach Supabase for session (offline mode):", err?.message);
        setSessionLoading(false);
      });

    // Active auth state listener
    let subscription;
    try {
      const completeLoginNavigation = (activeSession) => {
        const uid = activeSession?.user?.id || null;
        if (uid && lastWelcomedUserIdRef.current !== uid) {
          lastWelcomedUserIdRef.current = uid;
          toast.success(
            `Welcome! Logged in as ${activeSession.user.user_metadata?.full_name || activeSession.user.email}`
          );
        }

        const pendingSubject = sessionStorage.getItem("tixar_pending_subject");
        const isOnLanding =
          window.location.pathname === "/" ||
          window.location.pathname === "/welcome";

        if (pendingSubject) {
          sessionStorage.removeItem("tixar_pending_subject");
          navigate(`/subjects/${pendingSubject}`, { replace: true });
        } else if (isOnLanding) {
          navigate("/subjects", { replace: true });
        }
        setShowAuthModal(false);
      };

      const result = supabase.auth.onAuthStateChange(async (event, newSession) => {
        const prevUserId = localStorage.getItem(CURRENT_USER_ID_KEY);
        const newUserId = newSession?.user?.id;

        if (newSession) {
          if (prevUserId && newUserId && prevUserId !== newUserId) {
            await handleUserSwitch({ previousUserId: prevUserId, nextUserId: newUserId });
          }
          if (newUserId) {
            localStorage.setItem(CURRENT_USER_ID_KEY, newUserId);
            migrateGuestDataToUser(newUserId).catch(() => {});
          }
          setSession(newSession);
          setSessionLoading(false);
          cacheSession(newSession);

          const isWebAuthCallback =
            window.location.hash.includes("access_token=") ||
            window.location.search.includes("code=");

          if (isWebAuthCallback) {
            setTimeout(() => {
              window.history.replaceState({}, document.title, window.location.pathname);
            }, 500);
          }

          const isNewSignIn =
            event === "SIGNED_IN" ||
            isWebAuthCallback ||
            nativeAuthHandledRef.current;

          if (isNewSignIn && event !== "TOKEN_REFRESHED") {
            nativeAuthHandledRef.current = false;
            completeLoginNavigation(newSession);
          }
        } else if (event === "SIGNED_OUT" || !newSession) {
          if (event === "SIGNED_OUT") {
            lastWelcomedUserIdRef.current = null;
            nativeAuthHandledRef.current = false;
            await handleUserSwitch({ previousUserId: prevUserId, nextUserId: null });
            cacheSession(null);
            setSession(null);
            setSessionLoading(false);
            navigate("/welcome");
          }
        }
      });
      subscription = result?.data?.subscription;

    } catch (err) {
      console.error("Failed to set up auth listener", err);
      setTimeout(() => setSessionLoading(false), 0);
    }

    const unregisterNative = registerNativeListeners({
      supabaseClient: supabase,
      navigate,
      onAuthHandled: async (callbackResult) => {
        nativeAuthHandledRef.current = true;
        const callbackSession = callbackResult?.session || null;
        if (callbackSession) {
          const uid = callbackSession.user?.id || null;
          if (uid) {
            localStorage.setItem(CURRENT_USER_ID_KEY, uid);
            migrateGuestDataToUser(uid).catch(() => {});
          }
          setSession(callbackSession);
          setSessionLoading(false);
          cacheSession(callbackSession);
          setShowAuthModal(false);
          const pendingSubject = sessionStorage.getItem("tixar_pending_subject");
          if (pendingSubject) {
            sessionStorage.removeItem("tixar_pending_subject");
            navigate(`/subjects/${pendingSubject}`, { replace: true });
          } else if (
            window.location.pathname === "/" ||
            window.location.pathname === "/welcome"
          ) {
            navigate("/subjects", { replace: true });
          }
        }
      },
      onAuthError: (reason) => {
        toast.error(`Sign-in could not complete (${reason || "network error"}). Please try again.`);
      },
    });

    return () => {
      unregisterNative();
      if (subscription) {
        subscription.unsubscribe();
      }
    };
  }, [navigate]);

  const logout = async () => {
    try {
      const currentUserId = session?.user?.id || localStorage.getItem(CURRENT_USER_ID_KEY);
      if (currentUserId) {
        await handleUserSwitch({ previousUserId: currentUserId, nextUserId: null });
      }
      cacheSession(null); // Clear offline cache on explicit logout
      setSession(null);
      await supabase.auth.signOut();
      toast.success("Logged out successfully");
      navigate("/welcome");
    } catch (err) {
      console.error("Logout error:", err);
      toast.error(`Logout failed: ${err.message}`);
    }
  };

  const deleteAccount = async () => {
    const currentUserId = session?.user?.id || localStorage.getItem(CURRENT_USER_ID_KEY);
    const accessToken = session?.access_token;
    const res = await requestAccountDeletion({
      accessToken,
      userId: currentUserId,
    });
    if (
      !res?.deleted ||
      (res?.status !== "COMPLETED" && !res?.alreadyCompleted && !res?.verified)
    ) {
      const err = new Error("Account deletion could not be verified as completed.");
      err.code = res?.code || "VERIFICATION_INCOMPLETE";
      err.deletionStatus = res?.deletionStatus || res?.status || "FAILED_RETRYABLE";
      throw err;
    }
    cacheSession(null);
    setSession(null);
    toast.success("Your account has been deleted.");
    return res;
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        sessionLoading,
        showAuthModal,
        setShowAuthModal,
        authReason,
        setAuthReason,
        openAuthWithReason,
        logout,
        deleteAccount,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
