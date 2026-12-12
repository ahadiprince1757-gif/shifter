import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { getActiveSession, isSessionUsable, supabase } from "../supabase";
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
  return getActiveSession();
}

/** Persist session to localStorage so it survives network outages. */
function cacheSession(session) {
  try {
    if (isSessionUsable(session)) {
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
  const sessionRef = useRef(session);
  const navigate = useNavigate();
  const nativeAuthHandledRef = useRef(false);
  const lastWelcomedUserIdRef = useRef(null);
  const authEpochRef = useRef(0);
  const lastFinalizedSessionKeyRef = useRef(null);
  const pendingFinalizationsRef = useRef(new Map());

  const updateSession = useCallback((nextSession) => {
    sessionRef.current = nextSession;
    setSession(nextSession);
  }, []);

  useEffect(() => {
    if (!session) return undefined;

    const expiresAt = Number(session.expires_at) * 1000;
    const accessToken = session.access_token;
    let timerId;

    const expireSession = () => {
      const currentSession = sessionRef.current;
      if (currentSession?.access_token !== accessToken) return;
      if (isSessionUsable(currentSession)) {
        timerId = setTimeout(
          expireSession,
          Math.min(expiresAt - Date.now(), 2_147_000_000)
        );
        return;
      }

      cacheSession(null);
      updateSession(null);
      setSessionLoading(false);
    };

    timerId = setTimeout(
      expireSession,
      Math.max(0, Math.min(expiresAt - Date.now(), 2_147_000_000))
    );

    return () => clearTimeout(timerId);
  }, [session, updateSession]);

  const openAuthWithReason = (reason) => {
    setAuthReason(reason);
    setShowAuthModal(true);
  };

  useEffect(() => {
    let isMounted = true;
    const mountEpoch = authEpochRef.current;

    const completeLoginNavigation = (activeSession) => {
      if (!isMounted) return;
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

      if (pendingSubject && /^[a-z0-9_-]+$/i.test(pendingSubject)) {
        sessionStorage.removeItem("tixar_pending_subject");
        navigate(`/subjects/${pendingSubject}`, { replace: true });
      } else {
        if (pendingSubject) sessionStorage.removeItem("tixar_pending_subject");
        if (isOnLanding) {
          navigate("/subjects", { replace: true });
        }
      }
      setShowAuthModal(false);
    };

    const finalizeAuthenticatedSession = async (
      activeSession,
      { shouldNavigate = false } = {}
    ) => {
      if (
        !isMounted ||
        !activeSession?.user?.id ||
        !isSessionUsable(activeSession)
      ) {
        return;
      }
      const newUserId = activeSession.user.id;
      if (sessionRef.current?.user?.id && sessionRef.current.user.id !== newUserId) {
        updateSession(null);
        cacheSession(null);
        setSessionLoading(true);
      }

      const sessionKey = `${newUserId}:${activeSession.access_token ? activeSession.access_token.slice(-16) : ""}`;
      const pendingFinalization = pendingFinalizationsRef.current.get(sessionKey);
      if (pendingFinalization) {
        await pendingFinalization;
        if (shouldNavigate) completeLoginNavigation(activeSession);
        return;
      }

      const alreadyFinalized = lastFinalizedSessionKeyRef.current === sessionKey;
      const finalize = async () => {
        const prevUserId = localStorage.getItem(CURRENT_USER_ID_KEY);

        if (prevUserId && prevUserId !== newUserId) {
          await handleUserSwitch({ previousUserId: prevUserId, nextUserId: newUserId });
        }

        if (!alreadyFinalized) {
          lastFinalizedSessionKeyRef.current = sessionKey;
          localStorage.setItem(CURRENT_USER_ID_KEY, newUserId);
          migrateGuestDataToUser(newUserId).catch(() => {});
        }

        if (!isMounted) return;
        updateSession(activeSession);
        setSessionLoading(false);
        cacheSession(activeSession);
      };

      const finalizationPromise = finalize();
      pendingFinalizationsRef.current.set(sessionKey, finalizationPromise);
      try {
        await finalizationPromise;
      } finally {
        pendingFinalizationsRef.current.delete(sessionKey);
      }

      if (shouldNavigate) completeLoginNavigation(activeSession);
    };

    // Establish auth-state listener BEFORE getSession() so no event is missed.
    let subscription;
    try {
      const result = supabase.auth.onAuthStateChange((event, newSession) => {
        // Keep the callback synchronous so we never block Supabase's internal auth lock.
        authEpochRef.current += 1;

        if (newSession?.user?.id) {
          if (!isSessionUsable(newSession)) {
            cacheSession(null);
            updateSession(null);
            setSessionLoading(false);
            return;
          }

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

          const shouldNavigate = isNewSignIn && event !== "TOKEN_REFRESHED";
          if (shouldNavigate) {
            nativeAuthHandledRef.current = false;
          }

          queueMicrotask(() => {
            void finalizeAuthenticatedSession(newSession, { shouldNavigate }).catch((err) => {
              console.error("Failed to finalize authenticated session", err);
            });
          });
        } else if (event === "SIGNED_OUT") {
          const prevUserId = localStorage.getItem(CURRENT_USER_ID_KEY);
          lastWelcomedUserIdRef.current = null;
          lastFinalizedSessionKeyRef.current = null;
          nativeAuthHandledRef.current = false;
          cacheSession(null);
          updateSession(null);
          setSessionLoading(false);

          queueMicrotask(() => {
            void handleUserSwitch({ previousUserId: prevUserId, nextUserId: null }).finally(() => {
              if (isMounted) navigate("/welcome", { replace: true });
            });
          });
        }
      });
      subscription = result?.data?.subscription;
    } catch (err) {
      console.error("Failed to set up auth listener", err);
      setTimeout(() => {
        if (isMounted) setSessionLoading(false);
      }, 0);
    }

    // Revalidate persisted session; ignore stale result if a newer auth event already occurred.
    supabase.auth.getSession()
      .then(async ({ data: { session: existingSession }, error }) => {
        if (!isMounted || authEpochRef.current !== mountEpoch) {
          if (isMounted) setSessionLoading(false);
          return;
        }
        if (existingSession?.user?.id) {
          await finalizeAuthenticatedSession(existingSession);
        } else if (!error && (typeof navigator === "undefined" || navigator.onLine !== false)) {
          // Online check confirmed no active Supabase session — clear stale cached session
          lastFinalizedSessionKeyRef.current = null;
          cacheSession(null);
          updateSession(null);
        }
        if (isMounted) setSessionLoading(false);
      })
      .catch((err) => {
        // Offline or Supabase unreachable — rely on cached session loaded above
        console.debug("Note: Could not reach Supabase for session (offline mode):", err?.message);
        if (isMounted) setSessionLoading(false);
      });

    const unregisterNative = registerNativeListeners({
      supabaseClient: supabase,
      navigate,
      onAuthHandled: async (callbackResult) => {
        const callbackSession = callbackResult?.session || null;
        if (!callbackSession?.user?.id) {
          toast.error("Sign-in did not return an active session. Please try again.");
          return;
        }
        if (!isSessionUsable(callbackSession)) {
          toast.error("Sign-in returned an expired session. Please try again.");
          return;
        }
        authEpochRef.current += 1;
        nativeAuthHandledRef.current = true;
        try {
          await finalizeAuthenticatedSession(callbackSession, { shouldNavigate: true });
        } finally {
          nativeAuthHandledRef.current = false;
        }
      },
      onAuthError: (reason) => {
        toast.error(`Sign-in could not complete (${reason || "network error"}). Please try again.`);
      },
      onAuthCancel: () => {
        console.info("[Tixar Auth] OAuth browser closed without completing sign-in.");
        toast("Google sign-in was cancelled.");
      },
    });

    return () => {
      isMounted = false;
      unregisterNative();
      if (subscription) {
        subscription.unsubscribe();
      }
    };
  }, [navigate, updateSession]);

  const logout = async () => {
    try {
      authEpochRef.current += 1;
      lastWelcomedUserIdRef.current = null;
      lastFinalizedSessionKeyRef.current = null;
      nativeAuthHandledRef.current = false;
      const currentUserId = session?.user?.id || localStorage.getItem(CURRENT_USER_ID_KEY);
      if (currentUserId) {
        await handleUserSwitch({ previousUserId: currentUserId, nextUserId: null });
      }
      cacheSession(null); // Clear offline cache on explicit logout
      updateSession(null);
      await supabase.auth.signOut();
      toast.success("Logged out successfully");
      navigate("/welcome", { replace: true });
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
    authEpochRef.current += 1;
    lastWelcomedUserIdRef.current = null;
    lastFinalizedSessionKeyRef.current = null;
    cacheSession(null);
    updateSession(null);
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
