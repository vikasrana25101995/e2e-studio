import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import { handleGenerate, type Deps } from './handler.ts';
import { makeGenerate } from './claude.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const asUser = (token: string) =>
  createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });

// A missing key surfaces as AI_UNAVAILABLE on first use, not a boot crash.
const serverKey = Deno.env.get('ANTHROPIC_API_KEY');

const deps: Deps = {
  async getUserId(token) {
    const { data } = await service.auth.getUser(token);
    return data.user?.id ?? null;
  },
  async getBudget(token, teamId) {
    const { data, error } = await asUser(token).rpc('ai_budget', { p_team: teamId });
    if (error) throw error;
    const row = (data as { used: number; monthly_limit: number }[] | null)?.[0];
    return row ? { used: Number(row.used), limit: Number(row.monthly_limit) } : null;
  },
  async getApiKey(teamId) {
    const { data, error } = await service.rpc('team_ai_key', { p_team: teamId });
    if (error) throw error;
    return (data as string | null) || null;
  },
  // ponytail: a client per call; cache by key if construction ever shows up in latency.
  generate: (prompt, apiKey) => makeGenerate(new Anthropic({ apiKey: apiKey ?? serverKey }))(prompt),
  async recordUsage(teamId, userId, u) {
    const { error } = await service
      .from('ai_usage')
      .insert({ team_id: teamId, user_id: userId, input_tokens: u.inputTokens, output_tokens: u.outputTokens });
    if (error) throw error;
  },
};

Deno.serve((req) => handleGenerate(req, deps));
