export interface AppConfig {
  force_enabled: boolean;
  skippable: boolean;
  min_build: number;
  latest_build: number;
  latest_name: string;
  store_url: string;
  force_message: string;
  soft_message: string;
  updated_at?: string;
}

export type CampaignStatus =
  | "draft"
  | "scheduled"
  | "sending"
  | "sent"
  | "failed"
  | "canceled";

export type Segment = "all" | "plan:free" | "plan:premium" | "users";

export type NotificationKind =
  | "info"
  | "upload"
  | "share"
  | "storage"
  | "referral"
  | "system";

export interface Campaign {
  id: string;
  title: string;
  body: string;
  image_url: string | null;
  link: string | null;
  kind: NotificationKind;
  segment: Segment;
  target_user_ids: string[] | null;
  status: CampaignStatus;
  scheduled_at: string | null;
  recipients: number;
  sent_count: number;
  failed_count: number;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

export interface AdminUser {
  id: string;
  display_name: string;
  email: string | null;
  phone: string | null;
  username: string | null;
  plan: string;
}

export interface Audience {
  devices: number;
  users: number;
}

export type CampaignAction = "draft" | "send_now" | "schedule";

export interface CampaignInput {
  title: string;
  body: string;
  image_url?: string;
  link?: string;
  kind: NotificationKind;
  segment: Segment;
  target_user_ids?: string[];
  action?: CampaignAction;
  scheduled_at?: string;
}

// ── Analytics ───────────────────────────────────────────────────────────────

export interface AnalyticsOverview {
  users: {
    dau: number;
    wau: number;
    mau: number;
    stickiness_pct: number;
    total_active: number;
    premium: number;
    free: number;
    premium_pct: number;
  };
  storage: { physical_bytes: number; logical_bytes: number; dedup_savings_pct: number };
  share_loop: { views: number; downloads: number; saves: number; save_rate_pct: number };
  activation: {
    signups: number;
    ever_uploaded: number;
    activated_24h: number;
    ever_shared: number;
    ever_messaged: number;
    activation_pct: number;
  };
  referrals: { count: number; reward_bytes: number };
}

export interface DayMetrics {
  dau?: number;
  signups?: number;
  activated?: number;
  uploads_count?: number;
  uploads_bytes?: number;
  downloads_count?: number;
  downloads_bytes?: number;
  shares_created?: number;
  messages_sent?: number;
  cumulative_physical_bytes?: number;
  cumulative_logical_bytes?: number;
  signups_by_method?: Record<string, number>;
  uploads_by_kind?: Record<string, { count: number; bytes: number }>;
  downloads_by_kind?: Record<string, { count: number; bytes: number }>;
}

export interface TimeseriesPoint {
  day: string;
  data: DayMetrics;
}

export interface StorageBreakdown {
  physical_bytes: number;
  logical_bytes: number;
  dedup_savings_pct: number;
  recycle: { bytes: number; files: number };
  by_plan: { plan: string; users: number; bytes: number }[];
  by_kind: { kind: string; files: number; bytes: number }[];
}

export interface FilesBreakdown {
  by_kind: { kind: string; files: number; bytes: number }[];
  top_downloaded: { file_id: string; name: string | null; kind: string | null; downloads: number }[];
}

export interface TopUser {
  id: string;
  display_name: string;
  email: string | null;
  plan: string;
  used_bytes?: number;
  bytes?: number;
  downloads?: number;
  created_at?: string;
  last_active_at?: string | null;
}

export interface FunnelStage {
  key: string;
  label: string;
  count: number;
}

export interface SystemHealth {
  transcode_processing: number;
  uploads_in_flight: number;
  recycle_pending_gc: { bytes: number; files: number };
}

export interface FeatureAdoption {
  active_users: number;
  features: { feature: string; users: number; pct: number }[];
}

export type UserStatus = "active" | "suspended" | "deleted";

export interface AdminUserRow {
  id: string;
  display_name: string;
  email: string | null;
  phone: string | null;
  username: string | null;
  plan: string;
  status: UserStatus;
  used_bytes: number;
  last_active_at: string | null;
  created_at: string;
}

export interface AdminUserDetail extends AdminUserRow {
  quota_bytes: number;
  email_verified: boolean;
  phone_verified: boolean;
  file_count: number;
  share_count: number;
}
