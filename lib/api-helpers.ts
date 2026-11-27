import "server-only";
import { VpcInputError } from "./vpc-store";

/** Turn a store call into a JSON response; VpcInputError becomes 400 with field errors. */
export function respond(label: string, fn: () => unknown) {
  try {
    const result = fn();
    return Response.json(result ?? { ok: true });
  } catch (err) {
    if (err instanceof VpcInputError) {
      const notFound = Object.values(err.errors).some((m) => /not found/i.test(m));
      return Response.json({ error: Object.values(err.errors)[0], errors: err.errors }, { status: notFound ? 404 : 400 });
    }
    console.error(`[${label}]`, err);
    return Response.json({ error: "Something went wrong. Try again." }, { status: 500 });
  }
}

export async function readJson<T>(req: Request): Promise<T | null> {
  const body = (await req.json().catch(() => null)) as T | null;
  return body && typeof body === "object" ? body : null;
}
