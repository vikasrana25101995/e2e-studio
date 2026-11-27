import type { SupabaseClient } from '@supabase/supabase-js';
import { TestCaseSchema, type Step } from '@e2e-studio/steps';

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

export interface TestSummary {
  id: string;
  title: string;
  status: 'draft' | 'saved';
  source: 'ai' | 'manual' | 'recorded';
  updated_at: string;
}
export interface TestRow extends TestSummary { project_id: string; steps: Step[] }
export interface SaveTestInput { id?: string; projectId: string; title: string; steps: Step[]; status: 'draft' | 'saved' }

export const listTests = (db: SupabaseClient, projectId: string) =>
  q<TestSummary[]>(
    db.from('tests').select('id, title, status, source, updated_at').eq('project_id', projectId).order('updated_at', { ascending: false }),
  );

export const getTest = (db: SupabaseClient, id: string) =>
  q<TestRow>(db.from('tests').select('id, project_id, title, status, source, updated_at, steps').eq('id', id).single());

export async function saveTest(db: SupabaseClient, input: SaveTestInput): Promise<string> {
  const test = TestCaseSchema.parse({ title: input.title, steps: input.steps });
  if (input.id) {
    await q(db.from('tests').update({ title: test.title, steps: test.steps, status: input.status }).eq('id', input.id).select('id').single());
    return input.id;
  }
  const row = await q<{ id: string }>(
    db.from('tests')
      .insert({ project_id: input.projectId, title: test.title, steps: test.steps, status: input.status, source: 'manual' })
      .select('id')
      .single(),
  );
  return row.id;
}

export async function deleteTest(db: SupabaseClient, id: string): Promise<void> {
  await q(db.from('tests').delete().eq('id', id));
}

export interface Variable { key: string; value: string }

export const listVariables = (db: SupabaseClient, projectId: string) =>
  q<Variable[]>(db.from('project_variables').select('key, value').eq('project_id', projectId).order('key'));

export async function setVariable(db: SupabaseClient, projectId: string, key: string, value: string): Promise<void> {
  await q(db.from('project_variables').upsert({ project_id: projectId, key, value }));
}

export async function deleteVariable(db: SupabaseClient, projectId: string, key: string): Promise<void> {
  await q(db.from('project_variables').delete().eq('project_id', projectId).eq('key', key));
}
