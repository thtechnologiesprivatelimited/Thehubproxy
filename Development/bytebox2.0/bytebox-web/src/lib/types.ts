export interface User {
  id: string;
  email: string | null;
  phone: string | null;
  display_name: string;
  avatar_url: string | null;
  plan: string;
  quota_bytes: number;
  used_bytes: number;
  email_verified: boolean;
  phone_verified: boolean;
  created_at: string;
}

export interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
}

export type FileKind = "video" | "image" | "doc" | "audio" | "archive" | "other";
export type FileStatus = "uploading" | "processing" | "ready" | "failed";

export interface FileItem {
  id: string;
  name: string;
  folder_id: string | null;
  blob_sha256: string | null;
  size_bytes: number;
  kind: FileKind;
  status: FileStatus;
  starred: boolean;
  created_at: string;
  updated_at: string;
}

export interface Listing {
  folder_id: string | null;
  folders: Folder[];
  files: FileItem[];
}

export interface Plan {
  id: string;
  name: string;
  quota_bytes: number;
  max_file_bytes: number;
  speed_unthrottled: boolean;
  price_inr: number;
  features: Record<string, unknown>;
}

export interface ShareView {
  token: string;
  permission: "view" | "download";
  has_password: boolean;
  owner_name: string;
  preview_url: string;
  poster_url: string;
  preview_seconds: number;
  file: { id: string; name: string; size_bytes: number; kind: FileKind; status: FileStatus };
}

export interface AuthResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: User;
}
