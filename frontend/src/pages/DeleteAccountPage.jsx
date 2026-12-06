import { useState } from "react";
import { useNavigate } from "react-router-dom";
import ReadingContainer from "../components/layout/ReadingContainer";
import { useAuth } from "../hooks/useAuth";

/**
 * Public Account Deletion Page (/delete-account)
 *
 * Matches Tixar's verified account deletion contract: permanently deletes
 * account identity and user-associated learning records, while retaining only
 * minimal anti-resurrection lock state and bounded 90-day lifecycle metadata.
 */
export default function DeleteAccountPage() {
  const navigate = useNavigate();
  const { session, deleteAccount, openAuthWithReason } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deletedSuccess, setDeletedSuccess] = useState(false);
  const [error, setError] = useState("");

  const handleConfirmDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setError("");
    try {
      const res = await deleteAccount();
      if (res?.deleted && (res?.status === "COMPLETED" || res?.alreadyCompleted || res?.verified)) {
        setDeletedSuccess(true);
        setConfirming(false);
      } else {
        setError("Account deletion could not be verified as completed. Please try again.");
      }
    } catch (err) {
      setError(err?.message || "Failed to delete account. Please try again online.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div id="v-delete-account" className="view active" style={{ paddingTop: "0.5rem", paddingBottom: "4rem" }}>
      <ReadingContainer>
        <div style={{ marginBottom: "var(--space-4)" }}>
          <button
            type="button"
            className="secondary-action-btn"
            style={{ width: "auto", padding: 0, minHeight: "auto", color: "var(--tixar-blue-core, #287ce0)", fontWeight: 500 }}
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/welcome"))}
          >
            ← Back
          </button>
        </div>

        <div className="type-meta" style={{ color: "var(--tixar-blue-core, #287ce0)", textTransform: "uppercase", marginBottom: "4px" }}>
          Tixar Account &amp; Data Deletion
        </div>
        <h1 className="type-page-heading" style={{ fontSize: "26px", marginBottom: "1rem" }}>
          Delete Your Tixar Account
        </h1>

        <p>
          You can permanently delete your Tixar account from inside the Tixar app
          (<strong>Account Settings → Delete account</strong>) or directly from this page when signed in.
        </p>

        <h3>What is permanently deleted</h3>
        <ul>
          <li>Your authentication account (<code>auth.users</code>), email address, profile identity, and login credentials</li>
          <li>Your personal notes, subject enrollments, question attempts, diagnosed mistakes, topic progress, achievements, spaced reviews, learning events, and intelligence decisions</li>
          <li>Your user-linked operational audit/telemetry rows, active sessions, authentication tokens, pending offline sync outbox items, and local device caches</li>
        </ul>

        <h3>Limited operational records retained</h3>
        <ul>
          <li>
            <strong>Deletion Lifecycle Record (90 days):</strong> Tixar retains a minimal server-side deletion
            request record containing a keyed HMAC user identifier, lifecycle status, timestamps, and safe error
            code (no email, name, notes, or learning history) for 90 days to verify completion and prevent duplicate processing.
          </li>
          <li>
            <strong>Anti-Resurrection Lock Tombstone:</strong> Tixar retains a minimal server-side account lock
            record (user UUID lock state, inaccessible to ordinary clients) so stale offline sync queues or cached
            tokens cannot recreate deleted records.
          </li>
          <li>
            Deleted accounts cannot be restored, and any future account created (even with the same email)
            is treated as a separate account with no access to deleted data.
          </li>
        </ul>

        <div style={{ marginTop: "1.5rem", paddingTop: "1rem", borderTop: "1px solid var(--border-subtle, #e2e8f0)" }}>
          {deletedSuccess ? (
            <div role="status" style={{ padding: "1rem", borderRadius: "8px", border: "1px solid #bbf7d0", background: "#f0fdf4" }}>
              <p style={{ margin: "0 0 0.5rem 0", fontWeight: 700, color: "#166534" }}>
                Your account has been deleted.
              </p>
              <p style={{ margin: 0, color: "#14532d" }}>
                Your Tixar account and associated personal learning records have been removed.
              </p>
            </div>
          ) : session ? (
            !confirming ? (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                style={{
                  padding: "0.75rem 1.25rem",
                  background: "#dc2626",
                  color: "#fff",
                  border: "none",
                  borderRadius: "8px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Delete My Account ({session.user?.email || "Signed In"})
              </button>
            ) : (
              <div role="alertdialog" aria-label="Confirm permanent account deletion">
                <p style={{ color: "#dc2626", fontWeight: 600, marginBottom: "0.75rem" }}>
                  Delete your account? This permanently deletes your account, notes, progress, quiz history, mistakes, and achievements and cannot be undone.
                </p>
                {error && <p style={{ color: "#dc2626", marginBottom: "0.75rem" }}>{error}</p>}
                <div style={{ display: "flex", gap: "0.75rem" }}>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleConfirmDelete}
                    style={{
                      padding: "0.75rem 1.25rem",
                      background: "#dc2626",
                      color: "#fff",
                      border: "none",
                      borderRadius: "8px",
                      fontWeight: 600,
                      cursor: deleting ? "not-allowed" : "pointer",
                    }}
                  >
                    {deleting ? "Deleting..." : "Continue with deletion"}
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => setConfirming(false)}
                    style={{
                      padding: "0.75rem 1.25rem",
                      background: "transparent",
                      border: "1px solid var(--border-subtle, #e2e8f0)",
                      borderRadius: "8px",
                      cursor: "pointer",
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )
          ) : (
            <div>
              <p style={{ marginBottom: "0.75rem", opacity: 0.85 }}>
                Sign in with your Tixar account to verify ownership and delete your account immediately.
                Unauthenticated email-link deletion is currently disabled while transactional email verification is being configured.
              </p>
              <button
                type="button"
                className="primary-action-btn"
                onClick={() =>
                  openAuthWithReason?.("Sign in to the account you want to permanently delete.")
                }
              >
                Sign In to Delete Account
              </button>
            </div>
          )}
        </div>
      </ReadingContainer>
    </div>
  );
}
