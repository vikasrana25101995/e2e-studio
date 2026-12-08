import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { TestCaseSchema, type Step, type TestCase } from '@e2e-studio/steps';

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

export interface Member { user_id: string; email: string; role: 'owner' | 'member' }
export interface Invite { team_id: string; team_name: string; email: string; created_at: string }

/** Same result whether or not the email has an account (spec §6.1); a repeat invite is a no-op. */
export async function inviteMember(db: SupabaseClient, teamId: string, email: string): Promise<void> {
  await q(
    db.from('team_invites').upsert({ team_id: teamId, email: email.trim().toLowerCase() }, { onConflict: 'team_id,email', ignoreDuplicates: true }),
  );
}

export const listTeamInvites = async (db: SupabaseClient, teamId: string) =>
  (await q<{ email: string }[]>(db.from('team_invites').select('email').eq('team_id', teamId).order('created_at'))).map((i) => i.email);

export async function revokeInvite(db: SupabaseClient, teamId: string, email: string): Promise<void> {
  await q(db.from('team_invites').delete().eq('team_id', teamId).eq('email', email));
}

export const myInvites = (db: SupabaseClient) => q<Invite[]>(db.rpc('my_invites'));

export async function acceptInvite(db: SupabaseClient, teamId: string): Promise<void> {
  await q(db.rpc('accept_invite', { p_team: teamId }));
}

export const declineInvite = revokeInvite;

export const listMembers = (db: SupabaseClient, teamId: string) => q<Member[]>(db.rpc('team_roster', { p_team: teamId }));

export async function setMemberRole(db: SupabaseClient, teamId: string, userId: string, role: Member['role']): Promise<void> {
  // .single() turns an RLS no-op (0 rows) into an error.
  await q(db.from('team_members').update({ role }).eq('team_id', teamId).eq('user_id', userId).select('user_id').single());
}

/** Also how a user leaves: pass their own id. */
export async function removeMember(db: SupabaseClient, teamId: string, userId: string): Promise<void> {
  await q(db.from('team_members').delete().eq('team_id', teamId).eq('user_id', userId).select('user_id').single());
}

export const listProjects = (db: SupabaseClient, teamId: string) =>
  q<Project[]>(db.from('projects').select('id, team_id, name, base_url').eq('team_id', teamId).order('created_at'));

function normaliseBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Base URL must start with http:// or https://');
  }
  return url.href;
}

export async function createProject(db: SupabaseClient, teamId: string, name: string, baseUrl: string): Promise<Project> {
  return q<Project>(
    db.from('projects').insert({ team_id: teamId, name, base_url: normaliseBaseUrl(baseUrl) }).select('id, team_id, name, base_url').single(),
  );
}

export async function updateProject(db: SupabaseClient, id: string, patch: { name: string; baseUrl: string }): Promise<Project> {
  // .single() turns an RLS no-op (0 rows) into an error instead of silent success.
  return q<Project>(
    db.from('projects').update({ name: patch.name, base_url: normaliseBaseUrl(patch.baseUrl) }).eq('id', id).select('id, team_id, name, base_url').single(),
  );
}

export interface TestSummary {
  id: string;
  title: string;
  status: 'draft' | 'saved';
  source: 'ai' | 'manual' | 'recorded';
  updated_at: string;
  description: string | null;
  tags: string[];
  group_name: string | null;
}
export interface TestRow extends TestSummary { project_id: string; steps: Step[]; timeout_ms: number | null; variables: Record<string, string> }
export interface SaveTestInput {
  id?: string;
  projectId: string;
  title: string;
  steps: Step[];
  status: 'draft' | 'saved';
  /** Insert only; an update never changes where a test came from. */
  source?: TestSummary['source'];
  /** Step timeout in ms; null = default. Left out on update = unchanged. */
  timeoutMs?: number | null;
  /** What the test checks; null = none. Left out on update = unchanged. */
  description?: string | null;
  /** Left out on update = unchanged. */
  tags?: string[];
  /** The one group the test is listed under; null = ungrouped. Left out on update = unchanged. */
  group?: string | null;
  /** This test's own variables, over the project's. Left out on update = unchanged. */
  variables?: Record<string, string>;
}

export const listTests = (db: SupabaseClient, projectId: string) =>
  q<TestSummary[]>(
    db.from('tests').select('id, title, status, source, updated_at, description, tags, group_name').eq('project_id', projectId).order('updated_at', { ascending: false }),
  );

export const getTest = (db: SupabaseClient, id: string) =>
  q<TestRow>(db.from('tests').select('id, project_id, title, status, source, updated_at, description, tags, group_name, steps, timeout_ms, variables').eq('id', id).single());

export async function saveTest(db: SupabaseClient, input: SaveTestInput): Promise<string> {
  const test = TestCaseSchema.parse({ title: input.title, steps: input.steps });
  if (input.id) {
    await q(db.from('tests').update({ title: test.title, steps: test.steps, status: input.status, ...(input.timeoutMs !== undefined && { timeout_ms: input.timeoutMs }), ...(input.description !== undefined && { description: input.description }), ...(input.tags !== undefined && { tags: input.tags }), ...(input.group !== undefined && { group_name: input.group }), ...(input.variables !== undefined && { variables: input.variables }) }).eq('id', input.id).select('id').single());
    return input.id;
  }
  const row = await q<{ id: string }>(
    db.from('tests')
      .insert({ project_id: input.projectId, title: test.title, steps: test.steps, status: input.status, source: input.source ?? 'manual', timeout_ms: input.timeoutMs ?? null, description: input.description ?? null, tags: input.tags ?? [], group_name: input.group ?? null, variables: input.variables ?? {} })
      .select('id')
      .single(),
  );
  return row.id;
}

export interface SaveDraftsResult { saved: number; failed: { test: TestCase; error: string }[] }

/** Saves each test as a draft; collects failures (keeping the test) so paid/recorded work is never lost. */
export async function saveDrafts(db: SupabaseClient, projectId: string, tests: TestCase[], source: 'ai' | 'recorded'): Promise<SaveDraftsResult> {
  const out: SaveDraftsResult = { saved: 0, failed: [] };
  for (const test of tests) {
    try {
      await saveTest(db, { projectId, title: test.title, steps: test.steps, status: 'draft', source });
      out.saved++;
    } catch (e) {
      out.failed.push({ test, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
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

export type RunStatus = 'queued' | 'running' | 'passed' | 'failed';
export interface RunRow { id: string; status: RunStatus; error: string | null; started_at: string; duration_ms: number | null }
export interface RunStepRow { index: number; status: 'passed' | 'failed' | 'skipped'; error: string | null; screenshot_path: string | null }

export async function createRun(db: SupabaseClient, testId: string): Promise<string> {
  const row = await q<{ id: string }>(db.from('runs').insert({ test_id: testId }).select('id').single());
  return row.id;
}

export async function updateRun(
  db: SupabaseClient,
  id: string,
  patch: Partial<{ status: RunStatus; error: string | null; duration_ms: number }>,
): Promise<void> {
  // .single() turns an RLS no-op (0 rows) into an error instead of silent success.
  await q(db.from('runs').update(patch).eq('id', id).select('id').single());
}

/** Marks the run running and stamps heartbeat_at with the server clock (spec §7). */
export async function beatRun(db: SupabaseClient, runId: string): Promise<void> {
  await q(db.rpc('beat_run', { p_run: runId }));
}

export async function recordSteps(db: SupabaseClient, runId: string, rows: RunStepRow[]): Promise<void> {
  if (rows.length) await q(db.from('run_steps').insert(rows.map((r) => ({ run_id: runId, ...r }))));
}

export const listRuns = (db: SupabaseClient, testId: string) =>
  q<RunRow[]>(
    db.from('runs').select('id, status, error, started_at, duration_ms').eq('test_id', testId).order('started_at', { ascending: false }).limit(10),
  );

export const listRunSteps = (db: SupabaseClient, runId: string) =>
  q<RunStepRow[]>(db.from('run_steps').select('index, status, error, screenshot_path').eq('run_id', runId).order('index'));

/** Deletes a finished run, its steps (FK cascade) and its uploaded screenshots. */
export async function deleteRun(db: SupabaseClient, runId: string): Promise<void> {
  const shots = (await listRunSteps(db, runId)).flatMap((s) => (s.screenshot_path ? [s.screenshot_path] : []));
  const gone = await q<{ id: string }[]>(db.from('runs').delete().eq('id', runId).select('id'));
  if (gone.length === 0) throw new Error('This run cannot be deleted: it is still running or already gone.');
  // ponytail: best effort; a failed remove leaves orphan files in the bucket, harmless but not freed.
  if (shots.length) await db.storage.from('screenshots').remove(shots);
}

export async function uploadScreenshot(db: SupabaseClient, teamId: string, runId: string, index: number, png: Uint8Array): Promise<string> {
  const path = `${teamId}/${runId}/${index}.png`;
  const { error } = await db.storage.from('screenshots').upload(path, png, { contentType: 'image/png' });
  if (error) throw new Error(error.message);
  return path;
}

export async function screenshotUrl(db: SupabaseClient, path: string): Promise<string> {
  const { data, error } = await db.storage.from('screenshots').createSignedUrl(path, 3600);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

export const failInterruptedRuns = (db: SupabaseClient) => q<number>(db.rpc('fail_interrupted_runs'));

export type AiInputKind = 'description' | 'doc';
export interface AiInput { kind: AiInputKind; text: string; baseUrl: string }
export interface Rejected { title?: string; error: string }

export class AiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'AiError';
  }
}

const GenerateReplySchema = z.object({ tests: z.array(z.unknown()), rejected: z.array(z.unknown()) });

export async function generateTests(db: SupabaseClient, teamId: string, input: AiInput): Promise<{ tests: TestCase[]; rejected: Rejected[] }> {
  const { data, error } = await db.functions.invoke('generate-tests', { body: { teamId, input } });
  if (!error) {
    const ok = GenerateReplySchema.safeParse(data);
    if (ok.success) return data as { tests: TestCase[]; rejected: Rejected[] };
    throw new AiError('AI_UNAVAILABLE', 'AI service unavailable');
  }
  if (error instanceof FunctionsHttpError) {
    const body = await (error.context as Response).json().catch(() => null);
    const e = body?.error as { code?: unknown; message?: unknown } | undefined;
    if (typeof e?.code === 'string') throw new AiError(e.code, String(e.message ?? e.code));
  }
  // Network, relay or an unreadable reply: spec §7 treats it as AI unavailable → manual fallback.
  throw new AiError('AI_UNAVAILABLE', 'AI service unavailable');
}

export interface AiBudget { used: number; limit: number }

export async function getAiBudget(db: SupabaseClient, teamId: string): Promise<AiBudget | null> {
  const rows = await q<{ used: number; monthly_limit: number }[] | null>(db.rpc('ai_budget', { p_team: teamId }));
  const row = rows?.[0];
  return row ? { used: Number(row.used), limit: Number(row.monthly_limit) } : null;
}

/** Whether the team saved its own Anthropic key (the key itself is never readable by clients). */
export const teamAiKeySet = (db: SupabaseClient, teamId: string) => q<boolean>(db.rpc('team_ai_key_set', { p_team: teamId }));

/** Owners only. key: null keeps the saved key, '' removes it (AI turns off), else saves it encrypted. */
export async function setTeamAi(db: SupabaseClient, teamId: string, key: string | null, limit: number): Promise<void> {
  await q(db.rpc('set_team_ai', { p_team: teamId, p_key: key, p_limit: limit }));
}

/** Spec §6.5: teammates see runs change live. RLS still filters what each client receives. */
function watch(db: SupabaseClient, table: 'runs' | 'run_steps', filter: string, onChange: () => void, onReady?: () => void): () => void {
  const channel = db
    .channel(`${table}:${filter}:${crypto.randomUUID()}`)
    // No DELETE: Realtime neither filters nor RLS-checks it, so outsiders would see primary keys.
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter }, () => onChange())
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table, filter }, () => onChange())
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onReady?.();
    });
  return () => void db.removeChannel(channel);
}

export const watchRuns = (db: SupabaseClient, testId: string, onChange: () => void, onReady?: () => void) =>
  watch(db, 'runs', `test_id=eq.${testId}`, onChange, onReady);

export const watchRunSteps = (db: SupabaseClient, runId: string, onChange: () => void, onReady?: () => void) =>
  watch(db, 'run_steps', `run_id=eq.${runId}`, onChange, onReady);
