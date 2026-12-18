import type { AstroSession } from 'astro';
import { env } from 'cloudflare:workers';
import type { Role } from './squads';

/*
 * Shared coach login for pitch booking.
 *
 * KNOWN INSECURE — kept at the club's request, to match the old Joomla site's
 * single shared `coach` account. Everyone who books uses the same username and
 * password, so there is no record of WHO made a booking (booked_by is just
 * 'coach'), anyone who has ever been told the password can book or delete any
 * team's slot until it is changed, and leavers cannot be removed individually.
 *
 * The per-manager email sign-in (Cloudflare Access, src/lib/access.ts) is still
 * in the code, commented out where the booking pages used it, so it can be
 * switched back on. The admin pages still use it.
 *
 * The username and password are the COACH_USERNAME and COACH_PASSWORD secrets
 * on the Worker (and in .dev.vars locally) rather than in source, because this
 * repo is public. If either is unset, nobody can sign in.
 *
 * Bookings made this way are recorded with booked_by 'coach' whatever the
 * username is, so changing the username doesn't orphan earlier bookings.
 *
 * The signed-in state lives in an Astro server session (KV, the SESSION
 * binding): the browser holds only a random session id, so there is nothing in
 * the cookie to forge.
 */

const SESSION_KEY = 'coach';

export type BookingUser = { email: string; role: Role };

/** The shared coach account. Books, edits and deletes for any team. */
const COACH: BookingUser = { email: 'coach', role: 'coach' };

async function sha256(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
}

/** Constant-time compare (hash first so lengths always match). */
async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  return crypto.subtle.timingSafeEqual(x, y);
}

export async function checkCredentials(username: string, password: string): Promise<boolean> {
  const expectedUser = env.COACH_USERNAME?.trim().toLowerCase();
  const expectedPass = env.COACH_PASSWORD;
  if (!expectedUser || !expectedPass) return false;
  const userOk = await same(username.trim().toLowerCase(), expectedUser);
  const passOk = await same(password, expectedPass);
  return userOk && passOk;
}

export async function signIn(session: AstroSession | undefined) {
  if (!session) throw new Error('Astro sessions are not configured');
  // New id on sign-in, so an id planted before login is worthless afterwards.
  await session.regenerate();
  session.set(SESSION_KEY, true);
}

export function signOut(session: AstroSession | undefined) {
  session?.destroy();
}

/** The signed-in booking user, or null. */
export async function getBookingUser(session: AstroSession | undefined): Promise<BookingUser | null> {
  if (!session) return null;
  return (await session.get(SESSION_KEY)) === true ? COACH : null;
}

/** Roles that may book for, and change bookings of, any team. */
export function managesAll(role: Role): boolean {
  return role === 'admin' || role === 'coach';
}
