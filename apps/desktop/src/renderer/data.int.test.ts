import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import {
  AiError,
  acceptInvite,
  createProject,
  createRun,
  createTeam,
  declineInvite,
  deleteRun,
  deleteTest,
  deleteVariable,
  generateTests,
  getAiBudget,
  getTest,
  inviteMember,
  listMembers,
  listProjects,
  listRuns,
  listTeamInvites,
  listTeams,
  listTests,
  listVariables,
  myInvites,
  recordSteps,
  removeMember,
  revokeInvite,
  saveDrafts,
  saveTest,
  setMemberRole,
  setTeamAi,
  setVariable,
  updateRun,
  teamAiKeySet,
  updateProject,
  watchRuns,
  watchRunSteps,
} from './data.ts';

async function newUser() {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const email = `int-${crypto.randomUUID()}@example.com`;
  const { data, error } = await db.auth.signUp({ email, password: crypto.randomUUID() });
  if (error) throw error;
  await db.realtime.setAuth(); // signUp (autoconfirm) session is not pushed to Realtime until asked
  return { db, email, id: data.user!.id };
}

describe('teams and projects', () => {
  it('creates a team with AI off by default', async () => {
    const { db } = await newUser();
    const id = await createTeam(db, 'Team A');
    expect(await listTeams(db)).toEqual([{ id, name: 'Team A', monthly_token_limit: 0 }]);
  });

  it('creates and lists projects with a normalised base URL', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const p = await createProject(db, teamId, 'Web', 'http://localhost:3000');
    expect(p).toMatchObject({ team_id: teamId, name: 'Web', base_url: 'http://localhost:3000/' });
    expect(await listProjects(db, teamId)).toEqual([p]);
  });

  it('rejects an invalid base URL', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    await expect(createProject(db, teamId, 'Web', 'not a url')).rejects.toThrow();
  });

  it('rejects a non-http(s) base URL', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    await expect(createProject(db, teamId, 'Web', 'javascript:alert(1)')).rejects.toThrow(
      'Base URL must start with http:// or https://',
    );
  });

  it('edits a project name and base URL, normalising the URL', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const p = await createProject(db, teamId, 'Web', 'http://localhost:3000');
    const edited = await updateProject(db, p.id, { name: 'Web app', baseUrl: 'https://staging.example.com' });
    expect(edited).toEqual({ ...p, name: 'Web app', base_url: 'https://staging.example.com/' });
    expect(await listProjects(db, teamId)).toEqual([edited]);
    await expect(updateProject(db, p.id, { name: 'Web', baseUrl: 'javascript:alert(1)' })).rejects.toThrow('Base URL must start with http:// or https://');
  });

  it('does not let an outsider edit a project', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'T');
    const p = await createProject(a.db, teamId, 'Web', 'http://localhost:3000');
    await expect(updateProject(b.db, p.id, { name: 'Hacked', baseUrl: 'http://evil.test' })).rejects.toThrow();
    expect((await listProjects(a.db, teamId))[0].base_url).toBe('http://localhost:3000/');
  });

  it('keeps teams apart until a member is added', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Shared');
    await createProject(a.db, teamId, 'Web', 'http://localhost:3000/');
    expect(await listProjects(b.db, teamId)).toEqual([]);
    await inviteMember(a.db, teamId, b.email);
    await acceptInvite(b.db, teamId);
    expect((await listTeams(b.db)).map((t) => t.id)).toEqual([teamId]);
    expect((await listProjects(b.db, teamId)).length).toBe(1);
  });
});

describe('test cases', () => {
  async function project() {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const p = await createProject(db, teamId, 'Web', 'http://localhost:3000');
    return { db, projectId: p.id };
  }

  it('saves a manual test and lists it', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'Login', steps: [{ action: 'goto', url: 'login' }], status: 'draft' });
    expect(await listTests(db, projectId)).toMatchObject([{ id, title: 'Login', status: 'draft', source: 'manual' }]);
    expect((await getTest(db, id)).steps).toEqual([{ action: 'goto', url: 'login' }]);
  });

  it('saveDrafts saves the valid tests and returns the failed one with its steps', async () => {
    const { db, projectId } = await project();
    const good = { title: 'Good', steps: [{ action: 'goto' as const, url: 'a' }] };
    const bad = { title: 'Bad', steps: [] };
    const r = await saveDrafts(db, projectId, [good, bad], 'ai');
    expect(r.saved).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].test).toBe(bad);
    expect(await listTests(db, projectId)).toMatchObject([{ title: 'Good', status: 'draft', source: 'ai' }]);
  });

  it('updates title, steps and status, and moves the test to the top', async () => {
    const { db, projectId } = await project();
    const first = await saveTest(db, { projectId, title: 'A', steps: [{ action: 'goto', url: 'a' }], status: 'draft' });
    const second = await saveTest(db, { projectId, title: 'B', steps: [{ action: 'goto', url: 'b' }], status: 'draft' });
    await saveTest(db, { id: first, projectId, title: 'A2', steps: [{ action: 'press', key: 'Enter' }], status: 'saved' });
    const list = await listTests(db, projectId);
    expect(list.map((t) => t.id)).toEqual([first, second]);
    expect(list[0]).toMatchObject({ title: 'A2', status: 'saved' });
  });

  it('refuses invalid tests before touching the database', async () => {
    const { db, projectId } = await project();
    await expect(saveTest(db, { projectId, title: 'Empty', steps: [], status: 'draft' })).rejects.toThrow();
    expect(await listTests(db, projectId)).toEqual([]);
  });

  it('deletes a test', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'X', steps: [{ action: 'goto', url: 'x' }], status: 'draft' });
    await deleteTest(db, id);
    expect(await listTests(db, projectId)).toEqual([]);
  });

  it('stores a step timeout and keeps it when an update leaves it out', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'T', steps: [{ action: 'goto', url: 'a' }], status: 'draft', timeoutMs: 5000 });
    expect((await getTest(db, id)).timeout_ms).toBe(5000);
    await saveTest(db, { id, projectId, title: 'T2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect((await getTest(db, id)).timeout_ms).toBe(5000);
    await saveTest(db, { id, projectId, title: 'T3', steps: [{ action: 'goto', url: 'a' }], status: 'saved', timeoutMs: null });
    expect((await getTest(db, id)).timeout_ms).toBeNull();
  });

  it('stores a description, lists it, and keeps it when an update leaves it out', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'D', steps: [{ action: 'goto', url: 'a' }], status: 'draft', description: 'Checks the dashboard' });
    expect((await getTest(db, id)).description).toBe('Checks the dashboard');
    expect((await listTests(db, projectId))[0].description).toBe('Checks the dashboard');
    await saveTest(db, { id, projectId, title: 'D2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect((await getTest(db, id)).description).toBe('Checks the dashboard');
    await saveTest(db, { id, projectId, title: 'D3', steps: [{ action: 'goto', url: 'a' }], status: 'saved', description: null });
    expect((await getTest(db, id)).description).toBeNull();
  });

  it('stores tags, lists them, and keeps them when an update leaves them out', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'G', steps: [{ action: 'goto', url: 'a' }], status: 'draft' });
    expect((await getTest(db, id)).tags).toEqual([]);
    await saveTest(db, { id, projectId, title: 'G', steps: [{ action: 'goto', url: 'a' }], status: 'saved', tags: ['smoke', 'dashboard'] });
    expect((await listTests(db, projectId))[0].tags).toEqual(['smoke', 'dashboard']);
    await saveTest(db, { id, projectId, title: 'G2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect((await getTest(db, id)).tags).toEqual(['smoke', 'dashboard']);
  });

  it('stores a group, lists it, clears it with null, and keeps it when an update leaves it out', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'Gr', steps: [{ action: 'goto', url: 'a' }], status: 'draft' });
    expect((await getTest(db, id)).group_name).toBeNull();
    await saveTest(db, { id, projectId, title: 'Gr', steps: [{ action: 'goto', url: 'a' }], status: 'saved', group: 'Communication' });
    expect((await listTests(db, projectId))[0].group_name).toBe('Communication');
    await saveTest(db, { id, projectId, title: 'Gr2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect((await getTest(db, id)).group_name).toBe('Communication');
    await saveTest(db, { id, projectId, title: 'Gr3', steps: [{ action: 'goto', url: 'a' }], status: 'saved', group: null });
    expect((await getTest(db, id)).group_name).toBeNull();
  });

  it('stores test variables, and keeps them when an update leaves them out', async () => {
    const { db, projectId } = await project();
    const id = await saveTest(db, { projectId, title: 'V', steps: [{ action: 'goto', url: 'a' }], status: 'draft' });
    expect((await getTest(db, id)).variables).toEqual({});
    await saveTest(db, { id, projectId, title: 'V', steps: [{ action: 'goto', url: 'a' }], status: 'saved', variables: { searchText: 'inbox' } });
    expect((await getTest(db, id)).variables).toEqual({ searchText: 'inbox' });
    await saveTest(db, { id, projectId, title: 'V2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect((await getTest(db, id)).variables).toEqual({ searchText: 'inbox' });
  });

  it('deletes a finished run with its steps but refuses a running one', async () => {
    const { db, projectId } = await project();
    const testId = await saveTest(db, { projectId, title: 'R', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    const done = await createRun(db, testId);
    await recordSteps(db, done, [{ index: 0, status: 'passed', error: null, screenshot_path: null }]);
    await updateRun(db, done, { status: 'passed', duration_ms: 5 });
    const live = await createRun(db, testId);
    await deleteRun(db, done);
    expect((await listRuns(db, testId)).map((r) => r.id)).toEqual([live]);
    await expect(deleteRun(db, live)).rejects.toThrow('cannot be deleted');
  });
});

describe('project variables', () => {
  it('sets, upserts, lists and deletes', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const { id: projectId } = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    await setVariable(db, projectId, 'email', 'a@b.com');
    await setVariable(db, projectId, 'email', 'c@d.com');
    await setVariable(db, projectId, 'base.path', '/app');
    expect(await listVariables(db, projectId)).toEqual([
      { key: 'base.path', value: '/app' },
      { key: 'email', value: 'c@d.com' },
    ]);
    await deleteVariable(db, projectId, 'email');
    expect((await listVariables(db, projectId)).map((v) => v.key)).toEqual(['base.path']);
  });

  it('rejects names the {{var}} syntax cannot use', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const { id: projectId } = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    await expect(setVariable(db, projectId, 'has space', 'x')).rejects.toThrow();
  });
});

describe('AI', () => {
  it('reports the budget for members and null for outsiders', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'T');
    expect(await getAiBudget(a.db, teamId)).toEqual({ used: 0, limit: 0 });
    expect(await getAiBudget(b.db, teamId)).toBeNull();
  });

  it('lets an owner save a team API key and limit, never reads it back, and removing it turns AI off', async () => {
    const owner = await newUser();
    const member = await newUser();
    const teamId = await createTeam(owner.db, 'T');
    await inviteMember(owner.db, teamId, member.email);
    await acceptInvite(member.db, teamId);
    await expect(setTeamAi(owner.db, teamId, null, 5000)).rejects.toThrow('save an API key before setting a limit');
    await setTeamAi(owner.db, teamId, 'sk-ant-int-test', 5000);
    expect(await teamAiKeySet(member.db, teamId)).toBe(true);
    expect(await getAiBudget(member.db, teamId)).toEqual({ used: 0, limit: 5000 });
    await expect(setTeamAi(member.db, teamId, 'sk-ant-other', 1)).rejects.toThrow('only team owners');
    expect((await member.db.rpc('team_ai_key', { p_team: teamId })).error).not.toBeNull();
    await setTeamAi(owner.db, teamId, '', 0);
    expect(await teamAiKeySet(owner.db, teamId)).toBe(false);
    expect(await getAiBudget(owner.db, teamId)).toEqual({ used: 0, limit: 0 });
  });

  it('gets BUDGET_EXCEEDED from the real function when AI is not enabled (no Claude call)', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const err = await generateTests(db, teamId, { kind: 'description', text: 'login', baseUrl: 'http://localhost:3000/' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: 'BUDGET_EXCEEDED', message: 'AI is not enabled for this team' });
  });

  it('saves AI tests as drafts with source ai and keeps the source on update', async () => {
    const { db } = await newUser();
    const teamId = await createTeam(db, 'T');
    const { id: projectId } = await createProject(db, teamId, 'Web', 'http://localhost:3000/');
    const id = await saveTest(db, { projectId, title: 'AI', steps: [{ action: 'goto', url: 'a' }], status: 'draft', source: 'ai' });
    await saveTest(db, { id, projectId, title: 'AI 2', steps: [{ action: 'goto', url: 'a' }], status: 'saved' });
    expect(await listTests(db, projectId)).toMatchObject([{ id, title: 'AI 2', status: 'saved', source: 'ai' }]);
  });
});

describe('team management', () => {
  async function teamWithMember() {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Crew');
    await inviteMember(a.db, teamId, b.email.toUpperCase());
    await acceptInvite(b.db, teamId);
    return { a, b, teamId };
  }

  it('invites without revealing accounts and adds nobody until they accept', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Crew');
    await inviteMember(a.db, teamId, 'nobody-' + crypto.randomUUID() + '@example.com');
    await inviteMember(a.db, teamId, b.email);
    await inviteMember(a.db, teamId, b.email); // repeat is a no-op
    expect(await listTeamInvites(a.db, teamId)).toHaveLength(2);
    expect(await listTeams(b.db)).toEqual([]);
    expect(await myInvites(b.db)).toEqual([expect.objectContaining({ team_id: teamId, team_name: 'Crew', email: b.email })]);
  });

  it('joins on accept and removes the invite', async () => {
    const { b, teamId } = await teamWithMember();
    expect((await listTeams(b.db)).map((t) => t.id)).toEqual([teamId]);
    expect(await myInvites(b.db)).toEqual([]);
  });

  it('declines an invite, after which it cannot be accepted', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Crew');
    await inviteMember(a.db, teamId, b.email);
    await declineInvite(b.db, teamId, b.email);
    expect(await myInvites(b.db)).toEqual([]);
    await expect(acceptInvite(b.db, teamId)).rejects.toThrow('no invite for this team');
  });

  it('lets only owners invite, and owners revoke', async () => {
    const { a, b, teamId } = await teamWithMember();
    await expect(inviteMember(b.db, teamId, 'x@example.com')).rejects.toThrow();
    await inviteMember(a.db, teamId, 'x@example.com');
    await revokeInvite(a.db, teamId, 'x@example.com');
    expect(await listTeamInvites(a.db, teamId)).toEqual([]);
  });

  it('lists the roster for members only', async () => {
    const { a, b, teamId } = await teamWithMember();
    const roster = await listMembers(b.db, teamId);
    expect(roster.map((m) => [m.user_id, m.role]).sort()).toEqual([[a.id, 'owner'], [b.id, 'member']].sort());
    expect(await listMembers((await newUser()).db, teamId)).toEqual([]);
  });

  it('keeps an owner: the last owner cannot leave until another is promoted', async () => {
    const { a, b, teamId } = await teamWithMember();
    await expect(removeMember(a.db, teamId, a.id)).rejects.toThrow('a team needs at least one owner');
    await setMemberRole(a.db, teamId, b.id, 'owner');
    await removeMember(a.db, teamId, a.id);
    expect(await listTeams(a.db)).toEqual([]);
  });

  it('lets a member leave and an owner remove a member', async () => {
    const one = await teamWithMember();
    await removeMember(one.b.db, one.teamId, one.b.id);
    expect(await listTeams(one.b.db)).toEqual([]);
    const two = await teamWithMember();
    await removeMember(two.a.db, two.teamId, two.b.id);
    expect((await listMembers(two.a.db, two.teamId)).map((m) => m.user_id)).toEqual([two.a.id]);
  });
});

describe('realtime', () => {
  it('tells teammates when a run and its steps change, and tells outsiders nothing', async () => {
    const a = await newUser();
    const b = await newUser();
    const c = await newUser();
    const teamId = await createTeam(a.db, 'Live');
    await inviteMember(a.db, teamId, b.email);
    await acceptInvite(b.db, teamId);
    const p = await createProject(a.db, teamId, 'Web', 'http://localhost:3000');
    const testId = await saveTest(a.db, { projectId: p.id, title: 'Live', status: 'saved', steps: [{ action: 'goto', url: 'x' }] });

    let teammate = 0;
    let outsider = 0;
    const offs: (() => void)[] = [];
    await new Promise<void>((ready) => offs.push(watchRuns(b.db, testId, () => teammate++, ready)));
    await new Promise<void>((ready) => offs.push(watchRuns(c.db, testId, () => outsider++, ready)));

    const runId = await createRun(a.db, testId);
    await expect.poll(() => teammate, { timeout: 10_000 }).toBeGreaterThan(0);

    let steps = 0;
    await new Promise<void>((ready) => offs.push(watchRunSteps(b.db, runId, () => steps++, ready)));
    await recordSteps(a.db, runId, [{ index: 0, status: 'passed', error: null, screenshot_path: null }]);
    await expect.poll(() => steps, { timeout: 10_000 }).toBe(1);

    expect(outsider).toBe(0);
    offs.forEach((off) => off());
  });
});
