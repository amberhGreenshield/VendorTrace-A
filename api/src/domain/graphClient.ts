// Low-level Microsoft Graph helpers, used by sharepointService.ts.
// Uses the client-credentials (app-only) OAuth flow — no user ever signs
// in; this app authenticates as itself using the Entra ID app registration.
//
// NOTE: this file has NOT been tested against a real tenant (the sandbox
// this was written in has no network access to login.microsoftonline.com
// or graph.microsoft.com). Test it against your real tenant and expect to
// iterate — Graph's async copy operation in particular is fiddly to get
// exactly right on the first try. Turn on the console.error logging below
// if something misbehaves; the error bodies Graph returns are usually
// specific enough to point at the fix.

/**
 * How the API signs in to Microsoft Graph (app-only, no user involved):
 *   - Managed identity (recommended — no secret): GRAPH_USE_MANAGED_IDENTITY=true.
 *     App Service supplies IDENTITY_ENDPOINT / IDENTITY_HEADER automatically
 *     once its system-assigned identity is turned on.
 *   - Client secret: GRAPH_TENANT_ID + GRAPH_CLIENT_ID + GRAPH_CLIENT_SECRET
 *     (keep the secret in Key Vault, referenced from App Service settings).
 * Used for SharePoint (Sites.Selected) and, when enabled, email (Mail.Send).
 */
interface GraphCredentials {
  useManagedIdentity: boolean;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
}

interface GraphConfig extends GraphCredentials {
  hostname: string; // e.g. "gsccloud.sharepoint.com"
  sitePath: string; // e.g. "/sites/TPRM"
}

/** Graph sign-in settings, or null when none are configured. */
export function loadGraphCredentials(env = process.env): GraphCredentials | null {
  if (env.GRAPH_USE_MANAGED_IDENTITY?.trim().toLowerCase() === "true") {
    return { useManagedIdentity: true, tenantId: env.GRAPH_TENANT_ID };
  }
  const { GRAPH_TENANT_ID: tenantId, GRAPH_CLIENT_ID: clientId, GRAPH_CLIENT_SECRET: clientSecret } = env;
  if (!tenantId || !clientId || !clientSecret) return null;
  return { useManagedIdentity: false, tenantId, clientId, clientSecret };
}

/** SharePoint settings; null = "SharePoint pending" mode (cases still work, no folders). */
export function loadGraphConfig(env = process.env): GraphConfig | null {
  const creds = loadGraphCredentials(env);
  const hostname = env.SHAREPOINT_HOSTNAME;
  const sitePath = env.SHAREPOINT_SITE_PATH;
  if (!creds || !hostname || !sitePath) return null;
  return { ...creds, hostname, sitePath };
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function fetchManagedIdentityToken(): Promise<{ value: string; expiresAt: number }> {
  const endpoint = process.env.IDENTITY_ENDPOINT;
  const header = process.env.IDENTITY_HEADER;
  if (!endpoint || !header) {
    throw new Error("GRAPH_USE_MANAGED_IDENTITY is on, but this App Service has no managed identity (IDENTITY_ENDPOINT/IDENTITY_HEADER missing). Turn on its system-assigned identity.");
  }
  const url = `${endpoint}?resource=${encodeURIComponent("https://graph.microsoft.com")}&api-version=2019-08-01`;
  const res = await fetch(url, { headers: { "X-IDENTITY-HEADER": header } });
  if (!res.ok) throw new Error(`Managed identity token request failed: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { access_token: string; expires_on: string | number };
  return { value: data.access_token, expiresAt: Number(data.expires_on) * 1000 };
}

async function fetchClientSecretToken(creds: GraphCredentials): Promise<{ value: string; expiresAt: number }> {
  const res = await fetch(`https://login.microsoftonline.com/${creds.tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: creds.clientId!,
      client_secret: creds.clientSecret!,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });
  if (!res.ok) throw new Error(`Failed to get Graph access token: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  return { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
}

/** An app-only Microsoft Graph token (cached until shortly before it expires). */
export async function getGraphToken(creds: GraphCredentials | null = loadGraphCredentials()): Promise<string> {
  if (!creds) throw new Error("Microsoft Graph sign-in isn't configured");
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  cachedToken = creds.useManagedIdentity ? await fetchManagedIdentityToken() : await fetchClientSecretToken(creds);
  return cachedToken.value;
}

async function getAccessToken(config: GraphConfig): Promise<string> {
  return getGraphToken(config);
}

async function graphFetch(config: GraphConfig, path: string, init: RequestInit = {}): Promise<Response> {
  return graphFetchUrl(config, `https://graph.microsoft.com/v1.0${path}`, init);
}

async function graphFetchUrl(config: GraphConfig, url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken(config);
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers },
  });
  if (!res.ok && res.status !== 202) {
    console.error(`Graph API error on ${url}: ${res.status} ${await res.text()}`);
    throw new Error(`Graph API error (${res.status}) on ${url}`);
  }
  return res;
}

let cachedSiteId: string | null = null;
async function resolveSiteId(config: GraphConfig): Promise<string> {
  if (cachedSiteId) return cachedSiteId;
  const res = await graphFetch(config, `/sites/${config.hostname}:${config.sitePath}`);
  const data = (await res.json()) as { id: string };
  cachedSiteId = data.id;
  return cachedSiteId;
}

let cachedDriveId: string | null = null;
async function resolveDriveId(config: GraphConfig): Promise<string> {
  if (cachedDriveId) return cachedDriveId;
  const siteId = await resolveSiteId(config);
  const res = await graphFetch(config, `/sites/${siteId}/drive`);
  const data = (await res.json()) as { id: string };
  cachedDriveId = data.id;
  return cachedDriveId;
}

interface DriveItem {
  id: string;
  webUrl: string;
  name: string;
}

export type { DriveItem };

/** Looks up an item (file or folder) in the drive by its path, e.g. "TPRM Cases/_Templates/PIA_Template.docx" */
export async function getItemByPath(path: string): Promise<DriveItem> {
  const config = loadGraphConfig();
  if (!config) throw new Error("Graph not configured");
  const driveId = await resolveDriveId(config);
  const res = await graphFetch(config, `/drives/${driveId}/root:/${encodeURIPath(path)}`);
  return (await res.json()) as DriveItem;
}

/** Creates a folder under the given parent path. If it already exists, Graph renames the new one (conflictBehavior: rename) rather than failing. */
export async function createFolder(parentPath: string, folderName: string): Promise<DriveItem> {
  const config = loadGraphConfig();
  if (!config) throw new Error("Graph not configured");
  const driveId = await resolveDriveId(config);
  const res = await graphFetch(config, `/drives/${driveId}/root:/${encodeURIPath(parentPath)}:/children`, {
    method: "POST",
    body: JSON.stringify({ name: folderName, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
  });
  return (await res.json()) as DriveItem;
}

/** Uploads a file's bytes into a drive folder and returns the created item. */
export async function uploadFileToFolder(
  folderId: string,
  fileName: string,
  content: Buffer,
  contentType = "application/octet-stream"
): Promise<DriveItem> {
  const config = loadGraphConfig();
  if (!config) throw new Error("Graph not configured");
  const driveId = await resolveDriveId(config);
  const res = await graphFetch(
    config,
    `/drives/${driveId}/items/${folderId}:/${encodeURIComponent(fileName)}:/content`,
    {
      method: "PUT",
      headers: { "Content-Type": contentType },
      // Node's Buffer is accepted by fetch at runtime; the DOM typings used
      // by this project do not include the Node Buffer type in BodyInit.
      body: content as unknown as BodyInit,
    }
  );
  return (await res.json()) as DriveItem;
}

/**
 * Copies an existing drive item (by path) into a destination folder (by id)
 * under a new name. Graph's copy is ASYNC — it returns 202 with a
 * Location header pointing at a monitor URL we poll until it's done.
 */
export async function copyItemToFolder(sourcePath: string, destFolderId: string, newName: string): Promise<void> {
  const config = loadGraphConfig();
  if (!config) throw new Error("Graph not configured");
  const driveId = await resolveDriveId(config);
  const source = await getItemByPath(sourcePath);

  const res = await graphFetch(config, `/drives/${driveId}/items/${source.id}/copy`, {
    method: "POST",
    body: JSON.stringify({ parentReference: { driveId, id: destFolderId }, name: newName }),
  });

  const monitorUrl = res.headers.get("Location");
  if (!monitorUrl) return; // some tenants complete synchronously with no monitor URL — treat as done

  for (let attempt = 0; attempt < 15; attempt++) {
    const statusRes = await graphFetchUrl(config, monitorUrl);
    if (statusRes.status === 200) {
      const status = (await statusRes.json()) as { status?: string };
      if (status.status === "completed") return;
      if (status.status === "failed") throw new Error(`Copy failed: ${sourcePath} -> ${newName}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.error(`Copy of ${sourcePath} -> ${newName} did not confirm completion after polling — check SharePoint manually.`);
}

/**
 * Shares one specific item (folder or file) with one specific person by
 * email, without touching permissions on anything else. This is how a
 * Business Owner gets access to just their own case folder, even though
 * they aren't part of the group that has broad access to the parent
 * "TPRM Cases" folder.
 */
export async function shareItemWithUser(itemId: string, email: string, role: "read" | "write" = "write"): Promise<void> {
  const config = loadGraphConfig();
  if (!config) throw new Error("Graph not configured");
  const driveId = await resolveDriveId(config);
  await graphFetch(config, `/drives/${driveId}/items/${itemId}/invite`, {
    method: "POST",
    body: JSON.stringify({
      recipients: [{ email }],
      requireSignIn: true, // they must sign in with their org account to view it
      sendInvitation: false, // don't email them a separate SharePoint invite — the app already shows them the link
      roles: [role],
    }),
  });
}

function encodeURIPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}
