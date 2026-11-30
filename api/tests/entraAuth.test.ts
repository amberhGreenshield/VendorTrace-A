// Token checks for the API (api/src/auth/entraAuth.ts), using locally-signed
// tokens in place of Microsoft's. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from "jose";
import { entraAuth, allowedOrigins } from "../src/auth/entraAuth.js";

const TENANT = "92c35dd7-ce82-4780-95b1-7a86113d755c";
const API = "11111111-2222-3333-4444-555555555555";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] });
const other = await generateKeyPair("RS256");

const token = (claims: Record<string, unknown> = {}, o: { iss?: string; aud?: string; exp?: string | number; key?: CryptoKey } = {}) =>
  new SignJWT({ tid: TENANT, scp: "access_as_user", oid: "oid-1", preferred_username: "Test.User@greenshield.ca", name: "Test User", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(o.iss ?? `https://login.microsoftonline.com/${TENANT}/v2.0`)
    .setAudience(o.aud ?? API)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? "1h")
    .sign((o.key ?? privateKey) as any);

async function withServer(required: boolean, fn: (call: (t?: string) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const app = express();
  app.use("/api", entraAuth({ tenantId: TENANT, apiClientId: API, required }, keys));
  app.get("/api/me", (req, res) => res.json({ auth: req.auth ?? null }));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/me`;
  try {
    await fn(async (t) => {
      const r = await fetch(url, { headers: t ? { authorization: `Bearer ${t}` } : {} });
      return { status: r.status, body: await r.json() };
    });
  } finally {
    server.close();
  }
}

for (const required of [true, false]) {
  test(`token checks (AUTH_REQUIRED=${required})`, async () => {
    await withServer(required, async (call) => {
      const ok = await call(await token());
      assert.equal(ok.status, 200);
      assert.equal(ok.body.auth.email, "test.user@greenshield.ca");
      assert.equal((await call(await token({}, { aud: `api://${API}` }))).status, 200, "api:// audience accepted");
      const none = await call();
      if (required) assert.equal(none.status, 401);
      else assert.deepEqual([none.status, none.body.auth], [200, null]);
      assert.equal((await call(await token({}, { key: other.privateKey as any }))).status, 401, "forged signature");
      assert.equal((await call(await token({}, { aud: "another-app" }))).status, 401, "wrong audience");
      assert.equal((await call(await token({}, { iss: "https://login.microsoftonline.com/x/v2.0" }))).status, 401, "wrong issuer");
      assert.equal((await call(await token({ tid: "other-tenant" }))).status, 401, "wrong tenant");
      assert.equal((await call(await token({ scp: "User.Read" }))).status, 401, "missing scope");
      assert.equal((await call(await token({}, { exp: Math.floor(Date.now() / 1000) - 600 }))).status, 401, "expired");
      assert.equal((await call("not-a-token")).status, 401, "garbage");
      const roles = await call(await token({ roles: ["VendorTrace.CaseAdmin"] }));
      assert.deepEqual(roles.body.auth.roles, ["VendorTrace.CaseAdmin"]);
    });
  });
}

test("required but not configured refuses everything", async () => {
  const app = express();
  app.use("/api", entraAuth({ required: true }));
  app.get("/api/me", (_req, res) => res.json({}));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/me`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: "Bearer x" } })).status, 401);
  } finally {
    server.close();
  }
});

test("allowed origins", () => {
  assert.deepEqual(allowedOrigins({}), ["https://red-tree-07300420f.7.azurestaticapps.net", "http://localhost:5173"]);
  assert.deepEqual(allowedOrigins({ ALLOWED_ORIGINS: "https://a.example/, https://b.example" }), ["https://a.example", "https://b.example"]);
});
