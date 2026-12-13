/** Checks the `Authorization: Bearer <CRON_SECRET>` header of an internal cron request. */
export function authorizeCronRequest(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();

  if (!secret) {
    return { ok: false as const, status: 500, error: "CRON_SECRET is not configured." };
  }

  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return { ok: false as const, status: 401, error: "Unauthorized." };
  }

  return { ok: true as const };
}
