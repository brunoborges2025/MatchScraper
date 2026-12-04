export type LeadStatus = 'NOVO' | 'CONTATADO' | 'DESCARTADO';
export type LeadIntent = 'COMPRA' | 'ALUGUEL' | 'PERMUTA_OU_OUTRO';
export type LeadSortOrder = 'newest' | 'oldest';
export type GeminiModelOption = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export interface Lead {
  id: string;
  post_hash: string;
  group_name: string;
  author_name: string;
  author_url: string | null;
  post_url: string;
  raw_text: string;
  intent_type: LeadIntent;
  confidence_score: number;
  property_type: string;
  location_mentioned: string;
  budget_mentioned: string;
  contact_in_text: string | null;
  summary: string;
  suggested_opener: string;
  status: LeadStatus;
  published_at?: string | null;
  captured_at: string;
}

export interface MonitoredGroup {
  id?: string;
  name: string;
  url: string;
  active: boolean;
  max_posts: number;
}

export interface IntentLabelsConfig {
  primary: string;
  secondary: string;
  other: string;
}

export interface SearchCriteriaConfig {
  nicheName: string;
  searchGoal: string;
  includeKeywords: string[];
  excludeKeywords: string[];
  intentLabels?: IntentLabelsConfig;
}

export interface RadarSettings {
  geminiModel: GeminiModelOption;
  minConfidence: number;
  priorityLocations: string;
  fbAccountLabel: string;
  searchCriteria?: SearchCriteriaConfig;
}

export interface DashboardStats {
  novos_hoje: number;
  total_novos: number;
  total_contatados: number;
  total_descartados: number;
  total_leads: number;
  total_posts_vistos: number;
  active_groups: number;
}

export interface ScanRun {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: 'RUNNING' | 'COMPLETED' | 'CHECKPOINT' | 'ERROR';
  posts_collected: number;
  posts_new: number;
  leads_created: number;
  checkpoint_alert: number;
  message: string | null;
}

export interface RawPostInput {
  post_hash?: string;
  group_name: string;
  group_url: string;
  author_name: string;
  author_url?: string | null;
  post_url: string;
  raw_text: string;
  published_at?: string | null;
}

export interface ClassifiedPostResult {
  post_hash: string;
  is_lead: boolean;
  intent_type: LeadIntent;
  confidence_score: number;
  property_type: string;
  location_mentioned: string;
  budget_mentioned: string;
  contact_in_text: string | null;
  summary: string;
  suggested_opener: string;
  author_name?: string;
  author_url?: string | null;
  post_url?: string;
  group_name?: string;
  raw_text?: string;
  duplicate?: boolean;
}

export interface PythonProjectFileEntry {
  path: string;
  size: number;
  category: 'config' | 'backend' | 'template' | 'docs';
}
