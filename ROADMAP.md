# Roadmap / remaining work

The full, current list of what's left before and after go-live — including
exactly which settings and files change when each piece of information
arrives — is in the **VendorTrace Engineer Handover** document. Summary:

| Area | Code | Waiting on |
|---|---|---|
| Microsoft sign-in (SSO) | Built — `src/lib/msalConfig.ts`, `api/src/auth/entraAuth.ts` | Client IDs for "VendorTrace Web" and "VendorTrace API" |
| Access roles (Saviynt) | Built — `api/src/auth/access.ts` | App roles + groups created in Entra/Saviynt |
| SharePoint | Built, not yet run against the tenant — `api/src/domain/graphClient.ts`, `sharepointService.ts` | Sites.Selected + TPRM site grant; managed identity turned on |
| Email + reminders | Built — `api/src/domain/notificationService.ts`, `api/src/jobs/*Reminders.ts` | Shared mailbox + Mail.Send approval; then `NOTIFICATION_MODE=test`, then `live` |
| Office/VPN-only access | Not started (configuration) | Office/VPN IP ranges; Conditional Access policy |

Later improvements:
- Read team membership for emails straight from Entra (Graph group lookup),
  so reviewers get emails before their first sign-in.
- A test/staging environment (App Service slot or a second Static Web App
  environment) so changes aren't tested in production.
- Deep links from emails straight to a case.
