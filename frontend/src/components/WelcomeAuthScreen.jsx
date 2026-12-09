import AuthForm from "./AuthForm";
import InstallBanner from "./InstallBanner";

export default function WelcomeAuthScreen() {
  return (
    <div className="welcome-auth-container">
      <div className="welcome-auth-card">
        <picture>
          <source srcSet="/tixar-logo.webp?v=4" type="image/webp" />
          <img
            src="/tixar-logo.png?v=4"
            alt="Tixar Logo"
            width="56"
            height="56"
            style={{
              borderRadius: "14px",
              marginBottom: "1rem",
              background: "#fff",
              padding: "4px",
              boxShadow: "0 4px 12px rgba(0, 0, 0, 0.08)",
            }}
          />
        </picture>

        <h1
          style={{
            fontFamily: "'Manrope', sans-serif",
            fontSize: "1.65rem",
            fontWeight: 800,
            color: "var(--t)",
            marginBottom: "0.4rem",
            letterSpacing: "-0.02em",
          }}
        >
          Welcome to Tixar
        </h1>

        <p
          style={{
            fontSize: "0.9rem",
            color: "var(--t2)",
            lineHeight: 1.5,
            marginBottom: "1.8rem",
            maxWidth: "340px",
          }}
        >
          Sign in to track your progress and sync across devices.
        </p>

        <AuthForm
          googleButtonStyle={{ width: "100%", justifyContent: "center" }}
          emailButtonStyle={{
            width: "100%",
            justifyContent: "center",
            borderColor: "var(--v)",
            color: "var(--v)",
            background: "rgba(117, 82, 243, 0.04)",
          }}
        />
      </div>

      <InstallBanner />
    </div>
  );
}
