import { env } from 'cloudflare:workers';
import type { GitHubConfig } from './github';
import { syncList, type ListConfig } from './access-list';
import { allowlistChange } from './admin';

/*
 * Worker config for the admin pages (see README → Admin pages):
 *   GITHUB_TOKEN   secret — fine-grained token, this repo only, Contents read & write
 *   GITHUB_REPO    var in wrangler.jsonc — 'owner/name'
 *   GITHUB_BRANCH  var in wrangler.jsonc — the branch Workers Builds deploys ('main')
 *   CF_API_TOKEN   secret — Cloudflare API token, Account → Zero Trust → Edit
 *   CF_ACCOUNT_ID  var in wrangler.jsonc — the account that holds the LJFC Emails list
 */
export function githubConfig(): GitHubConfig | null {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return null;
  return { token: env.GITHUB_TOKEN, repo: env.GITHUB_REPO, branch: env.GITHUB_BRANCH || 'main' };
}

/** Admin addresses held only in the ADMIN_EMAILS secret (kept out of the public repo). */
export function secretAdminEmails(): Set<string> {
  return new Set(
    String(env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** The Cloudflare list the Access policy reads (Zero Trust → Reusable components → Lists). */
export const ACCESS_LIST_NAME = 'LJFC Emails';

export function accessListConfig(): ListConfig | null {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return null;
  return { token: env.CF_API_TOKEN, accountId: env.CF_ACCOUNT_ID, listName: ACCESS_LIST_NAME };
}

/**
 * After a save: rebuild the LJFC Emails list from the saved JSON plus the
 * ADMIN_EMAILS secret, and record the outcome in `params` for AdminSaved.
 * `before` / `after` are allowlistFrom() of the JSON either side of the save.
 *
 * Never throws — the commit has already happened. If the list can't be updated
 * (not configured, API error) the page falls back to listing what to change by
 * hand, as before.
 */
export async function syncBookingAccess(params: URLSearchParams, before: string[], after: string[]) {
  const secret = secretAdminEmails();
  const cfg = accessListConfig();
  if (cfg) {
    const result = await syncList(cfg, [...new Set([...after, ...secret])]);
    if (result.ok) {
      params.set('list', 'synced');
      if (result.added.length) params.set('add', result.added.join(','));
      if (result.removed.length) params.set('remove', result.removed.join(','));
      return;
    }
    params.set('listError', result.message);
  }
  const change = allowlistChange(before, after, secret);
  if (change.add.length) params.set('add', change.add.join(','));
  if (change.remove.length) params.set('remove', change.remove.join(','));
}
