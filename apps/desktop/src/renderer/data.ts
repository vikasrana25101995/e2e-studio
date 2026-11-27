import type { SupabaseClient } from '@supabase/supabase-js';

export interface Team { id: string; name: string; monthly_token_limit: number }
export interface Project { id: string; team_id: string; name: string; base_url: string }

type Result = PromiseLike<{ data: unknown; error: { message: string } | null }>;

async function q<T>(request: Result): Promise<T> {
  const { data, error } = await request;
  if (error) throw new Error(error.message);
  return data as T;
}

export const createTeam = (db: SupabaseClient, name: string) => q<string>(db.rpc('create_team', { p_name: name }));

export const listTeams = (db: SupabaseClient) =>
  q<Team[]>(db.from('teams').select('id, name, monthly_token_limit').order('created_at'));

export async function addTeamMember(db: SupabaseClient, teamId: string, email: string): Promise<void> {
  await q(db.rpc('add_team_member', { p_team: teamId, p_email: email }));
}

export const listProjects = (db: SupabaseClient, teamId: string) =>
  q<Project[]>(db.from('projects').select('id, team_id, name, base_url').eq('team_id', teamId).order('created_at'));

export async function createProject(db: SupabaseClient, teamId: string, name: string, baseUrl: string): Promise<Project> {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Base URL must start with http:// or https://');
  }
  const base_url = url.href;
  return q<Project>(
    db.from('projects').insert({ team_id: teamId, name, base_url }).select('id, team_id, name, base_url').single(),
  );
}
