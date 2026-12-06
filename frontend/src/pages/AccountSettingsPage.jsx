import { useState } from "react";
import { useNavigate } from "react-router-dom";
import ReadingContainer from "../components/layout/ReadingContainer";
import { useAuth } from "../hooks/useAuth";

/**
 * Account Settings Screen (/account)
 *
 * Keeps normal sign-out simple and accessible while making permanent account
 * deletion deliberate, informative, and verified-only.
 */
export default function AccountSettingsPage() {
  const navigate = useNavigate();
  const { session, logout, deleteAccount, openAuthWithReason } = useAuth();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deletedSuccess, setDeletedSuccess] = useState(false);
  const [errorState, setErrorState] = useState(null);

  const userEmail = session?.user?.email || "";
  const userName =
    session?.user?.user_metadata?.full_name ||
    (userEmail ? userEmail.split("@")[0] : "Student");
  const provider = session?.user?.app_metadata?.provider || "Email";

  const handleSignOut = async () => {
    await logout();
  };

  const handleContinueDeletion = async () => {
    if (deleting) return;
    setDeleting(true);
    setErrorState(null);
    try {
      const res = await deleteAccount();
      if (res?.deleted && (res?.status === "COMPLETED" || res?.alreadyCompleted || res?.verified)) {
        setDeletedSuccess(true);
        setConfirmOpen(false);
      } else {
        setErrorState({
          message: "Deletion could not be verified as completed. Please try again.",
          retryable: true,
        });
      }
    } catch (err) {
      const status = err?.deletionStatus || null;
      const code = err?.code || null;
      const isFinal = status === "FAILED_FINAL";
      const isExpiredAuth = err?.status === 401;
      const isInProgress = err?.status === 409 && code === "DELETION_IN_PROGRESS";

      let message = err?.message || "Account deletion failed. Please check your connection and try again.";
      if (isExpiredAuth) {
        message = "Your session expired. Please sign in again to verify ownership and delete your account.";
      } else if (isInProgress) {
        message = "An account deletion request is already in progress. Please wait a moment before retrying.";
      } else if (isFinal) {
        message = "Account deletion could not be completed automatically. Please contact Tixar support.";
      }

      setErrorState({
        message,
        retryable: !isFinal,
        expiredAuth: isExpiredAuth,
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div id="v-account-settings" className="view active" style={{ paddingTop: "0.5rem", paddingBottom: "4rem" }}>
      <ReadingContainer>
        <div style={{ marginBottom: "var(--space-4)" }}>
          <button
            type="button"
            className="secondary-action-btn"
            style={{ width: "auto", padding: 0, minHeight: "auto", color: "var(--tixar-blue-core, #287ce0)", fontWeight: 500 }}
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/subjects"))}
          >
            ← Back
          </button>
        </div>

        <div className="type-meta" style={{ color: "var(--tixar-blue-core, #287ce0)", textTransform: "uppercase", marginBottom: "4px" }}>
          Settings → Account
        </div>
        <h1 className="type-page-heading" style={{ fontSize: "26px", marginBottom: "1rem" }}>
          Account Settings
        </h1>

        {deletedSuccess ? (
          <div role="status" style={{ padding: "1.25rem", borderRadius: "10px", border: "1px solid #bbf7d0", background: "#f0fdf4" }}>
            <h2 style={{ margin: "0 0 0.5rem 0", fontSize: "1.1rem", color: "#166534" }}>
              Your account has been deleted.
            </h2>
            <p style={{ margin: "0 0 1rem 0", color: "#14532d" }}>
              Your Tixar account, personal learning records, and local device data have been removed.
            </p>
            <button
              type="button"
              className="primary-action-btn"
              onClick={() => navigate("/welcome", { replace: true })}
            >
              Return to Welcome
            </button>
          </div>
        ) : !session ? (
          <div>
            <p>You are currently signed out. Sign in to view your account details or manage your account.</p>
            <button
              type="button"
              className="primary-action-btn"
              onClick={() => openAuthWithReason?.("Sign in to manage your Tixar account.")}
            >
              Sign In
            </button>
          </div>
        ) : (
          <>
            <section style={{ marginBottom: "1.5rem", paddingBottom: "1rem", borderBottom: "1px solid var(--border-subtle, #e2e8f0)" }}>
              <h2 style={{ fontSize: "1rem", marginBottom: "0.5rem" }}>Account Information</h2>
              <p style={{ margin: "0.25rem 0" }}><strong>Name:</strong> {userName}</p>
              <p style={{ margin: "0.25rem 0" }}><strong>Email:</strong> {userEmail}</p>
              <p style={{ margin: "0.25rem 0" }}><strong>Sign-in method:</strong> {provider}</p>
            </section>

            <section style={{ marginBottom: "2rem", paddingBottom: "1rem", borderBottom: "1px solid var(--border-subtle, #e2e8f0)" }}>
              <h2 style={{ fontSize: "1rem", marginBottom: "0.5rem" }}>Sign Out</h2>
              <p style={{ margin: "0 0 0.75rem 0", opacity: 0.85 }}>
                Signing out ends your session on this device while keeping your account and learning progress intact.
              </p>
              <button
                type="button"
                className="secondary-action-btn"
                onClick={handleSignOut}
              >
                Sign out
              </button>
            </section>

            <section>
              <h2 style={{ fontSize: "1rem", color: "#dc2626", marginBottom: "0.5rem" }}>Delete Account</h2>
              {!confirmOpen ? (
                <>
                  <p style={{ margin: "0 0 0.75rem 0", opacity: 0.85 }}>
                    Permanently delete your Tixar account and associated personal learning records.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorState(null);
                      setConfirmOpen(true);
                    }}
                    style={{
                      padding: "0.65rem 1rem",
                      background: "transparent",
                      color: "#dc2626",
                      border: "1px solid #dc2626",
                      borderRadius: "8px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Delete account
                  </button>
                </>
              ) : (
                <div
                  role="alertdialog"
                  aria-label="Delete your account confirmation"
                  style={{
                    padding: "1rem",
                    border: "1px solid #fecaca",
                    borderRadius: "10px",
                    background: "rgba(220, 38, 38, 0.04)",
                  }}
                >
                  <h3 style={{ margin: "0 0 0.5rem 0", color: "#dc2626", fontSize: "1.05rem" }}>
                    Delete your account?
                  </h3>
                  <p style={{ margin: "0 0 0.5rem 0" }}>
                    Deleting your Tixar account is permanent. You will lose access to your account, personal notes, learning progress, quiz and attempt history, mistakes, achievements, and associated account records.
                  </p>
                  <p style={{ margin: "0 0 0.5rem 0", fontWeight: 600 }}>
                    This action cannot be undone.
                  </p>
                  <p style={{ margin: "0 0 0.75rem 0", fontSize: "0.88rem", opacity: 0.85 }}>
                    Some limited operational security records (such as anti-resurrection lock state and bounded deletion-request metadata) may be retained as described in our Privacy Policy.
                  </p>

                  {errorState && (
                    <div role="alert" style={{ marginBottom: "0.75rem", color: "#dc2626", fontWeight: 600 }}>
                      <p style={{ margin: 0 }}>{errorState.message}</p>
                      {errorState.expiredAuth && (
                        <button
                          type="button"
                          className="secondary-action-btn"
                          style={{ marginTop: "0.5rem" }}
                          onClick={() => openAuthWithReason?.("Re-authenticate to complete account deletion.")}
                        >
                          Sign In Again
                        </button>
                      )}
                    </div>
                  )}

                  <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={handleContinueDeletion}
                      style={{
                        padding: "0.65rem 1.1rem",
                        background: "#dc2626",
                        color: "#fff",
                        border: "none",
                        borderRadius: "8px",
                        fontWeight: 600,
                        cursor: deleting ? "not-allowed" : "pointer",
                      }}
                    >
                      {deleting ? "Deleting account..." : errorState?.retryable ? "Retry deletion" : "Continue with deletion"}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => {
                        setConfirmOpen(false);
                        setErrorState(null);
                      }}
                      style={{
                        padding: "0.65rem 1.1rem",
                        background: "transparent",
                        border: "1px solid var(--border-subtle, #e2e8f0)",
                        borderRadius: "8px",
                        cursor: deleting ? "not-allowed" : "pointer",
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </ReadingContainer>
    </div>
  );
}
