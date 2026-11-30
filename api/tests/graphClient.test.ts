import { test } from "node:test";
import assert from "node:assert/strict";
import { loadGraphCredentials, loadGraphConfig } from "../src/domain/graphClient.js";
import { businessOwnerAccessRole } from "../src/domain/sharepointService.js";

test("managed identity needs no client ID or secret", () => {
  assert.deepEqual(loadGraphCredentials({ GRAPH_USE_MANAGED_IDENTITY: "true" }), { useManagedIdentity: true, tenantId: undefined });
  const cfg = loadGraphConfig({ GRAPH_USE_MANAGED_IDENTITY: "true", SHAREPOINT_HOSTNAME: "gsccloud.sharepoint.com", SHAREPOINT_SITE_PATH: "/sites/TPRM" });
  assert.equal(cfg?.useManagedIdentity, true);
});

test("client secret mode needs all three values; otherwise SharePoint stays pending", () => {
  assert.equal(loadGraphCredentials({ GRAPH_TENANT_ID: "t", GRAPH_CLIENT_ID: "c" }), null);
  assert.equal(loadGraphConfig({ GRAPH_TENANT_ID: "t", GRAPH_CLIENT_ID: "c", GRAPH_CLIENT_SECRET: "s" }), null, "no site settings");
  assert.equal(loadGraphConfig({ GRAPH_TENANT_ID: "t", GRAPH_CLIENT_ID: "c", GRAPH_CLIENT_SECRET: "s", SHAREPOINT_HOSTNAME: "h", SHAREPOINT_SITE_PATH: "/sites/TPRM" })?.useManagedIdentity, false);
});

test("Business Owner folder access defaults to edit", () => {
  assert.equal(businessOwnerAccessRole({}), "write");
  assert.equal(businessOwnerAccessRole({ SHAREPOINT_BO_ACCESS: "read" }), "read");
});
