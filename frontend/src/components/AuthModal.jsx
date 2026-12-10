import { useAuth } from "../hooks/useAuth";
import AuthForm from "./AuthForm";
import { getAuthRedirectUrl } from "../utils/nativePlatform";

export default function AuthModal({ isOpen, onClose }) {
  const { authReason, setAuthReason } = useAuth();

  if (!isOpen) return null;

  const handleClose = () => {
    if (setAuthReason) setAuthReason(null);
    onClose();
  };

  return (
    <div className="auth-overlay" onClick={handleClose}>
      <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
        <button
          className="auth-close"
          onClick={handleClose}
          aria-label="Close"
        >
          ✕
        </button>

        <picture>
          <source srcSet="/tixar-logo.webp?v=4" type="image/webp" />
          <img
            src="/tixar-logo.png?v=4"
            alt="Tixar Logo"
            className="auth-logo"
            width="48"
            height="48"
          />
        </picture>

        {authReason && (
          <div
            style={{
              background: "rgba(117, 82, 243, 0.08)",
              border: "1px solid rgba(117, 82, 243, 0.25)",
              borderRadius: "12px",
              padding: "0.65rem 0.85rem",
              marginBottom: "1rem",
              fontSize: "0.825rem",
              color: "var(--v)",
              fontWeight: 600,
              textAlign: "center",
            }}
          >
            {authReason}
          </div>
        )}

        <h2 className="auth-title">Sign In to Tixar</h2>
        <p className="auth-desc">
          Save your learning progress, view analytics, and sync across devices.
        </p>

        <AuthForm
          emailButtonStyle={{
            borderColor: "var(--v)",
            color: "var(--v)",
            background: "rgba(117, 82, 243, 0.04)",
          }}
          footerClassName="auth-legal-footer"
          emailRedirectTo={getAuthRedirectUrl()}
          onEmailSuccess={() => handleClose()}
          onBeforeNavigate={() => handleClose()}
        />
      </div>
    </div>
  );
}
