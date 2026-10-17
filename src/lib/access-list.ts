/*
 * Rebuild the "LJFC Emails" Cloudflare list — the one the Access policy on the
 * booking and admin pages reads — through the Zero Trust lists API.
 *
 * The admin pages call this after every save, so the list always matches what
 * roleFor() will accept: squad managers, admins from the JSON, and the
 * ADMIN_EMAILS secret. Anything else on the list is removed.
 *
 * Config is passed in rather than read from `env` so this can be exercised
 * outside a Worker.
 */

export type ListConfig = {
  token: string; // API token: Account → Zero Trust → Edit
  accountId: string;
  listName: string; // 'LJFC Emails'
  api?: string; // defaults to https://api.cloudflare.com/client/v4
};

export type SyncResult =
  | { ok: true; added: string[]; removed: string[] }
  | { ok: false; message: string };

type Envelope<T> = {
  success: boolean;
  errors?: { message: string }[];
  result?: T;
  result_info?: { total_pages?: number };
};

async function call<T>(cfg: ListConfig, path: string, init: RequestInit = {}): Promise<Envelope<T>> {
  const res = await fetch(`${cfg.api ?? 'https://api.cloudflare.com/client/v4'}/accounts/${cfg.accountId}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const body = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (!res.ok || !body?.success) {
    const why = body?.errors?.map((e) => e.message).join('; ') || res.statusText;
    throw new Error(`Cloudflare API ${res.status}: ${why}`);
  }
  return body;
}

async function currentItems(cfg: ListConfig, listId: string): Promise<string[]> {
  const values: string[] = [];
  for (let page = 1; ; page++) {
    const body = await call<unknown[]>(cfg, `/gateway/lists/${listId}/items?per_page=1000&page=${page}`);
    // .flat(): older responses wrapped the items in an extra array.
    for (const item of (body.result ?? []).flat() as { value: string }[]) values.push(item.value);
    if (page >= (body.result_info?.total_pages ?? 1)) return values;
  }
}

/** Make the list hold exactly `desired`. Never throws: failures come back as { ok: false }. */
export async function syncList(cfg: ListConfig, desired: string[]): Promise<SyncResult> {
  try {
    // Refuse rather than empty the list: that would lock every manager out.
    if (!desired.length) return { ok: false, message: 'no addresses to put on the list' };

    const lists = await call<{ id: string; name: string }[]>(cfg, '/gateway/lists?type=EMAIL');
    const list = (lists.result ?? []).find((l) => l.name === cfg.listName);
    if (!list) return { ok: false, message: `no email list named "${cfg.listName}"` };

    const want = new Set(desired.map((e) => e.toLowerCase()));
    const have = await currentItems(cfg, list.id);
    const haveLower = new Set(have.map((e) => e.toLowerCase()));
    const added = [...want].filter((e) => !haveLower.has(e)).sort();
    // Removed by their stored value, which may differ in case from ours.
    const removed = have.filter((e) => !want.has(e.toLowerCase())).sort();

    if (added.length || removed.length) {
      await call(cfg, `/gateway/lists/${list.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ append: added.map((value) => ({ value })), remove: removed }),
      });
    }
    return { ok: true, added, removed };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
