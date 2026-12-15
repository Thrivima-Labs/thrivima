/** gc-server REST shapes shared by several areas (a subset of @graphicad/protocol). */

export interface User { id: string; name: string; email: string }
export interface Org { id: string; name: string; role?: string }
export interface Me { user: User; orgs: Org[] }
export interface Project { id: string; org_id: string; name: string; description: string; document_count: number; role: string | null }
export interface DocInfo {
  id: string; project_id: string; project_name: string; name: string; description: string;
  updated_at: number; starred: boolean; role: "owner" | "editor" | "commenter" | "viewer" | null; can_export: boolean; trashed_at: number | null;
  thumbnail_updated_at?: number | null;
  /** The free plan's limits on this document (server: store/docs.rs DocPlanInfo); absent when nothing limits it. */
  plan?: { locked: boolean; document_limit: number; component_limit: number; assembly_limit: number };
}
export interface Branch {
  id: string;
  name: string;
  protected: boolean;
  head_seq: number;
  base_branch_id?: string | null;
  base_branch_name?: string | null;
  base_branch_deleted?: boolean;
  base_seq?: number | null;
  created_at?: number;
  last_op_at?: number | null;
  last_editor?: { id: string; name: string } | null;
}
export interface DocDetail extends DocInfo { branches: Branch[] }
export interface Version {
  id: string;
  name: string;
  description: string;
  branch_id?: string;
  branch_name: string;
  branch_deleted?: boolean;
  seq: number;
  created_at: number;
  created_by: { id: string; name: string };
}
export interface MergeEvent {
  id: string;
  source_branch_id: string;
  source_branch: string;
  target_branch_id: string;
  target_branch: string;
  source_seq: number;
  target_seq: number;
  review_id?: string | null;
  merged_by: { id: string; name: string };
  created_at: number;
}
export interface Comment {
  id: string; body: string; author: { id: string; name: string }; created_at: number; resolved: boolean;
  tab_id?: string | null; feature_id?: string | null; anchor?: unknown; replies?: Comment[];
}
