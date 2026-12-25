import { fetchAsObjectUrl, resolveMedia } from "../../lib/api";
import { toast } from "../../components/ui";
import type { FileItem } from "../../lib/types";

// Downloading from a browser is more awkward than it looks.
//
// GET /v1/files/{id}/content needs an Authorization header, which a plain
// navigation cannot carry, so the bytes have to come from a presigned R2 URL
// instead. But the API decides the Content-Disposition when it signs: media
// kinds get `inline` (so the app can stream them) and everything else gets
// `attachment`. A presigned inline URL opens the file in a tab rather than
// saving it, and the HTML `download` attribute is ignored cross-origin.
//
// So: small files are fetched through the API with auth and saved from a blob,
// which gives the right filename for every kind. Large files go to the
// presigned URL, which is correct for documents and archives, and opens the
// player for large media. A `?dl=1` disposition override on the API would
// remove this split entirely and is worth adding.
const BLOB_LIMIT = 64 * 1024 * 1024;

const isMedia = (f: FileItem) => f.kind === "image" || f.kind === "video" || f.kind === "audio";

export async function downloadFile(file: FileItem): Promise<void> {
  try {
    if (file.size_bytes <= BLOB_LIMIT) {
      const objectUrl = await fetchAsObjectUrl(file.id, "content");
      saveAs(objectUrl, file.name);
      // Revoke late: Safari needs the URL to survive the click.
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      return;
    }

    const url = await resolveMedia(file.id, "content");
    if (!url) {
      // No presigning available: fall back to the proxied path and accept the
      // memory cost rather than failing the download.
      const objectUrl = await fetchAsObjectUrl(file.id, "content");
      saveAs(objectUrl, file.name);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      return;
    }

    if (isMedia(file)) {
      window.open(url, "_blank", "noopener");
      toast.show("Opened in a new tab. Use your browser's save option to keep it.");
      return;
    }
    window.location.href = url;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Could not download this file");
  }
}

function saveAs(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
