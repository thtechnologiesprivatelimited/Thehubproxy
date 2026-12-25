import { useRef, type ReactNode } from "react";
import { UploadCloud } from "lucide-react";
import { Button } from "../../components/ui";
import { uploadQueue } from "./queue";

/** Opens the file picker and queues whatever comes back into [folderId]. */
export function UploadButton({
  folderId,
  children,
  variant = "primary",
  directory = false,
}: {
  folderId: string | null;
  children?: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  directory?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <>
      <input
        ref={input}
        type="file"
        multiple={!directory}
        hidden
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length) uploadQueue.add(picked, folderId);
          e.target.value = "";
        }}
        {...(directory ? ({ webkitdirectory: "", directory: "" } as Record<string, string>) : {})}
      />
      <Button variant={variant} onClick={() => input.current?.click()}>
        <UploadCloud size={16} />
        {children ?? "Upload files"}
      </Button>
    </>
  );
}
