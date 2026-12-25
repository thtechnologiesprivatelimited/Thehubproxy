// Phone frame that wraps a real app screenshot. The frame is light to match the
// new ByteBox look; screenshots are tall (1320x2868) and fill the screen.

export function PhoneFrame({ children, width = 250 }: { children: React.ReactNode; width?: number }) {
  return (
    <div
      style={{
        width,
        borderRadius: 38,
        background: "#0e1116",
        padding: 9,
        boxShadow: "0 24px 60px rgba(37,64,120,0.18), 0 4px 14px rgba(15,23,42,0.10)",
      }}
    >
      <div
        style={{
          borderRadius: 30,
          overflow: "hidden",
          background: "var(--color-surface)",
          position: "relative",
          display: "block",
        }}
      >
        {children}
      </div>
    </div>
  );
}

// Renders a real app screenshot filling the phone screen, with rounded corners
// handled by the PhoneFrame above. Keeps the native ~9:19.5 aspect ratio.
export function ScreenShot({ src, alt }: { src: string; alt: string }) {
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      style={{
        display: "block",
        width: "100%",
        aspectRatio: "1320 / 2868",
        objectFit: "cover",
        objectPosition: "top",
      }}
    />
  );
}

// Back-compat: the old DriveMock/PlayerMock are now thin wrappers over real
// screenshots so any existing import keeps rendering something sensible.
export function DriveMock() {
  return <ScreenShot src="/screen-home.png" alt="ByteBox home — your files and backups" />;
}

export function PlayerMock() {
  return <ScreenShot src="/screen-files.png" alt="ByteBox files — instant in-app video" />;
}
