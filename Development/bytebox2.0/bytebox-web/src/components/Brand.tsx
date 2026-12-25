import { Box } from "lucide-react";
import { Link } from "react-router-dom";

export function Logo({ size = 30, text = true }: { size?: number; text?: boolean }) {
  return (
    <Link to="/" style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", color: "var(--color-text)" }}>
      <span
        style={{
          width: size,
          height: size,
          borderRadius: size / 3.5,
          background: "var(--color-accent)",
          display: "grid",
          placeItems: "center",
        }}
      >
        <Box size={size * 0.62} color="#fff" />
      </span>
      {text && <span style={{ fontSize: size * 0.62, fontWeight: 500 }}>ByteBox</span>}
    </Link>
  );
}

export function NavBar() {
  return (
    <header
      style={{
        position: "sticky",
        top: 0,
        zIndex: 10,
        backdropFilter: "blur(10px)",
        background: "rgba(244,246,250,0.78)",
        borderBottom: "1px solid var(--color-border)",
      }}
    >
      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "14px 22px", display: "flex", alignItems: "center" }}>
        <Logo />
        <div style={{ flex: 1 }} />
        <nav style={{ display: "flex", alignItems: "center", gap: 22 }}>
          <a href="#features" style={navLink}>Features</a>
          <a href="#pricing" style={navLink}>Pricing</a>
          <Link to="/download" style={{ ...navLink, color: "var(--color-accent)", fontWeight: 500, background: "var(--color-accent-soft)", padding: "8px 15px", borderRadius: 9 }}>
            Get the app
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer style={{ borderTop: "1px solid var(--color-border)", marginTop: 80 }}>
      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "26px 22px", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Logo size={24} />
        <span style={{ color: "var(--color-text-faint)", fontSize: 13 }}>1 TB free. Encrypted. No ads.</span>
        <div style={{ flex: 1 }} />
        <span style={{ color: "var(--color-text-faint)", fontSize: 13 }}>© {new Date().getFullYear()} ByteBox</span>
      </div>
    </footer>
  );
}

const navLink: React.CSSProperties = {
  fontSize: 14,
  color: "var(--color-text-muted)",
  textDecoration: "none",
};
