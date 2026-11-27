import "server-only";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { db, newId } from "./db";
import { SIGNUP_COOKIE } from "./jwt";

/** Wizard steps, in order. */
export type SignupStep = "captcha" | "confirm" | "code" | "password";

export type SignupSession = {
  id: string;
  email: string;
  accountName: string;
  step: SignupStep;
  captchaText: string | null;
  codeHash: string | null;
  codeExpiresAt: number | null;
  codeSentAt: number | null;
  attempts: number;
  createdAt: number;
};

export const SIGNUP_TTL_MS = 30 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const RESEND_AFTER_MS = 60 * 1000;
export const MAX_CODE_ATTEMPTS = 5;

type Row = {
  id: string;
  email: string;
  account_name: string;
  step: SignupStep;
  captcha_text: string | null;
  code_hash: string | null;
  code_expires_at: number | null;
  code_sent_at: number | null;
  attempts: number;
  created_at: number;
};

function toSession(r: Row): SignupSession {
  return {
    id: r.id,
    email: r.email,
    accountName: r.account_name,
    step: r.step,
    captchaText: r.captcha_text,
    codeHash: r.code_hash,
    codeExpiresAt: r.code_expires_at,
    codeSentAt: r.code_sent_at,
    attempts: r.attempts,
    createdAt: r.created_at,
  };
}

/** Keyed hash so a leaked database row can't be reversed into a code. */
export function hashSecret(value: string): string {
  const key = process.env.SESSION_SECRET || "rivan-dev-only-secret-do-not-use-in-prod";
  return createHmac("sha256", key).update(value).digest("hex");
}

export function matchesHash(value: string, hash: string | null): boolean {
  if (!hash) return false;
  const a = Buffer.from(hashSecret(value), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function generateCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export async function createSignupSession(email: string, accountName: string) {
  const id = newId();
  db.prepare("DELETE FROM signup_sessions WHERE created_at < ?").run(Date.now() - SIGNUP_TTL_MS);
  db.prepare(
    `INSERT INTO signup_sessions (id, email, account_name, step, created_at)
     VALUES (?, ?, ?, 'captcha', ?)`,
  ).run(id, email.toLowerCase(), accountName, Date.now());
  (await cookies()).set(SIGNUP_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    maxAge: SIGNUP_TTL_MS / 1000,
  });
}

export async function getSignupSession(): Promise<SignupSession | null> {
  const id = (await cookies()).get(SIGNUP_COOKIE)?.value;
  if (!id) return null;
  const row = db.prepare("SELECT * FROM signup_sessions WHERE id = ?").get(id) as Row | undefined;
  if (!row || Date.now() - row.created_at > SIGNUP_TTL_MS) return null;
  return toSession(row);
}

export function updateSignupSession(
  id: string,
  fields: Partial<{
    step: SignupStep;
    captcha_text: string | null;
    code_hash: string | null;
    code_expires_at: number | null;
    code_sent_at: number | null;
    attempts: number;
  }>,
) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sql = `UPDATE signup_sessions SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`;
  db.prepare(sql).run(...(Object.values(fields) as (string | number | null)[]), id);
}

export async function clearSignupSession(id: string) {
  db.prepare("DELETE FROM signup_sessions WHERE id = ?").run(id);
  (await cookies()).delete(SIGNUP_COOKIE);
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const ACCOUNT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{2,49}$/;
