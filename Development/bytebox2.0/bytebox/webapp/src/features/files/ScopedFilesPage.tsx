import { Clock, Star } from "lucide-react";
import { api } from "../../lib/api";
import { FileCollectionPage } from "./FileCollectionPage";

const scopes = {
  recent: {
    title: "Recent",
    subtitle: "Your most recently added files",
    icon: <Clock size={36} />,
    emptyTitle: "Nothing recent",
    emptyBody: "Files you add will show up here.",
    fetch: () => api.recentFiles(100),
  },
  starred: {
    title: "Starred",
    subtitle: "Files you have marked",
    icon: <Star size={36} />,
    emptyTitle: "No starred files",
    emptyBody: "Star a file to find it quickly later.",
    fetch: () => api.starredFiles(),
  },
} as const;

export function ScopedFilesPage({ scope }: { scope: keyof typeof scopes }) {
  const config = scopes[scope];
  return (
    <FileCollectionPage
      title={config.title}
      subtitle={config.subtitle}
      emptyIcon={config.icon}
      emptyTitle={config.emptyTitle}
      emptyBody={config.emptyBody}
      queryKey={["files", scope]}
      fetch={config.fetch}
    />
  );
}
