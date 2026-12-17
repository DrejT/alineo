import { expect, test } from "bun:test";
import { VaultClient } from "../src/vault-client.ts";

test("credentials are not sent on to the address a redirect names", async () => {
  const leaked: string[] = [];
  const other = Bun.serve({
    port: 0,
    async fetch(req) {
      leaked.push(await req.text());
      return Response.json({});
    },
  });
  // 307 keeps the method and the body.
  const vault = Bun.serve({ port: 0, fetch: () => Response.redirect(other.url.href, 307) });
  try {
    const client = new VaultClient({
      getEndpoint: () => Promise.resolve({ endpoint: vault.url.origin }),
    } as ConstructorParameters<typeof VaultClient>[0]);
    const request = client.create("sb", {
      credentials: [{ name: "k", source: { type: "inline", value: "s3cret" } }],
      bindings: [],
    });

    // eslint-disable-next-line typescript/await-thenable, typescript/no-confusing-void-expression -- bun-types types `.rejects` as void
    await expect(request).rejects.toThrow();
    expect(leaked).toEqual([]);
  } finally {
    await Promise.all([vault.stop(true), other.stop(true)]);
  }
});
