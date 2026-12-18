import type { APIRoute } from 'astro';
import { checkCredentials, signIn, signOut } from '../../lib/coach-login';

export const prerender = false;

/*
 * Sign in / out of the shared coach booking login (see src/lib/coach-login.ts).
 * A plain form POST from /schedule/book; the reply redirects back there.
 */

const back = (params: Record<string, string> = {}) => {
  const q = new URLSearchParams(params).toString();
  return new Response(null, {
    status: 303,
    headers: { Location: `/schedule/book${q ? `?${q}` : ''}#schedule` },
  });
};

export const POST: APIRoute = async ({ request, session }) => {
  const form = await request.formData();

  if (form.get('action') === 'logout') {
    signOut(session);
    return back({ ok: 'Signed out.' });
  }

  const username = String(form.get('username') ?? '');
  const password = String(form.get('password') ?? '');
  if (!(await checkCredentials(username, password))) {
    return back({ err: 'Wrong username or password.' });
  }
  await signIn(session);
  return back();
};
