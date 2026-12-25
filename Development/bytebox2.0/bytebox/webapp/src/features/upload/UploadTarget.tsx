import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * Where a drag-and-drop lands.
 *
 * The drop zone covers the whole window, but "the current folder" is knowledge
 * only the files view has. It publishes the folder it is showing here, and
 * anything that starts an upload reads it. Root (null) is the safe default, and
 * is what every non-files page uses.
 */
interface UploadTargetValue {
  folderId: string | null;
  setFolderId: (id: string | null) => void;
  /** Read without subscribing, for event handlers that must not re-bind. */
  current: () => string | null;
}

const Ctx = createContext<UploadTargetValue | null>(null);

export function UploadTargetProvider({ children }: { children: ReactNode }) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const ref = useRef<string | null>(null);
  ref.current = folderId;

  const value = useMemo<UploadTargetValue>(
    () => ({ folderId, setFolderId, current: () => ref.current }),
    [folderId],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUploadTarget(): UploadTargetValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useUploadTarget must be used inside UploadTargetProvider");
  return v;
}
