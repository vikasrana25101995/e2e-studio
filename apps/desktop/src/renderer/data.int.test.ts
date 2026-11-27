import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { addTeamMember, createProject, createTeam, listProjects, listTeams } from './data.ts';

async function newUser() {
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const email = `int-${crypto.randomUUID()}@example.com`;
  const { error } = await db.auth.signUp({ email, password: crypto.randomUUID() });
  if (error) throw error;
  return { db, email };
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

  it('keeps teams apart until a member is added', async () => {
    const a = await newUser();
    const b = await newUser();
    const teamId = await createTeam(a.db, 'Shared');
    await createProject(a.db, teamId, 'Web', 'http://localhost:3000/');
    expect(await listProjects(b.db, teamId)).toEqual([]);
    await addTeamMember(a.db, teamId, b.email);
    expect((await listTeams(b.db)).map((t) => t.id)).toEqual([teamId]);
    expect((await listProjects(b.db, teamId)).length).toBe(1);
  });
});
