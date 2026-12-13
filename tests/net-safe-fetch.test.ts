import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchOnce } from "@/lib/net/safe-fetch";

test("fetchOnce refuses IP literals and unverifiable hosts before connecting", async () => {
  const deadline = Date.now() + 5_000;

  for (const host of ["127.0.0.1", "169.254.169.254", "::1", "[::1]", "localhost", "intranet.local", "client.com:8080", ""]) {
    for (const protocol of ["https", "http"] as const) {
      await assert.rejects(fetchOnce(host, "/", deadline, { protocol }), /invalid host/, `${protocol} ${host}`);
    }
  }
});
