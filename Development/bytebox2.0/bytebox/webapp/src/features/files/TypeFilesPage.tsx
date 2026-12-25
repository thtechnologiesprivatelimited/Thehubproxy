import { Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { api } from "../../lib/api";
import { IconButton } from "../../components/ui";
import { FileIcon } from "../../components/FileIcon";
import { kindPlural } from "../storage/breakdown";
import type { FileItem, FileKind } from "../../lib/types";
import { FileCollectionPage } from "./FileCollectionPage";

const KINDS: FileKind[] = ["video", "image", "doc", "audio", "archive", "app", "other"];

// Built once at module scope so each predicate keeps a stable identity across
// renders and the list memo is not invalidated on every paint.
const PREDICATES = Object.fromEntries(
  KINDS.map((k) => [k, (f: FileItem) => f.kind === k]),
) as Record<FileKind, (f: FileItem) => boolean>;

/**
 * Everything of one type, across every folder.
 *
 * Sourced from the same complete listing the storage page totals, so clicking
 * "Videos, 1.5 GB" lands on exactly the files that produced that number, and
 * switching type costs no extra request. /v1/files/search?kind= would have been
 * the obvious route, but it caps at 200 rows and would quietly disagree with the
 * figure the user just clicked.
 */
export function TypeFilesPage() {
  const { kind } = useParams();
  const navigate = useNavigate();

  if (!kind || !KINDS.includes(kind as FileKind)) return <Navigate to="/storage" replace />;
  const fileKind = kind as FileKind;

  return (
    <FileCollectionPage
      key={fileKind}
      title={kindPlural[fileKind]}
      subtitle="Across every folder, largest first"
      emptyIcon={<FileIcon kind={fileKind} size={36} />}
      emptyTitle={`No ${kindPlural[fileKind].toLowerCase()} yet`}
      emptyBody="Files of this type will appear here once you upload some."
      queryKey={["files", "all"]}
      fetch={() => api.allFiles()}
      filter={PREDICATES[fileKind]}
      defaultSort="size"
      headerExtra={
        <IconButton label="Back to storage" onClick={() => navigate("/storage")}>
          <ArrowLeft size={18} />
        </IconButton>
      }
    />
  );
}
