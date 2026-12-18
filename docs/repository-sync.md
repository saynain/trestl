# Sync project issues with a repository

Projects can run entirely in Trestl. For a project that also tracks code, open **Resources → Connect repository** as a workspace administrator. Choose a saved connection or authorize a provider, then search for and select one or more repositories. Each repository can feed one project in a workspace. The same account can be reused for other repositories and projects.

## Choose what the team shares

- For a mixed project, keep **Trestl only** as the destination for new work. Choose a repository when creating an issue or open an existing item and select **Publish to repository**. For a feature spanning several repositories, keep the parent in Trestl and publish each implementation task to its own repository.
- For a code project, enable **Default new tasks and bugs to this repository** on one repository. Check the destination in the project’s new-item form before saving. You can always choose **Trestl only**. Changing the default leaves existing items alone. Moving items, restoring drafts, creating recurring successors and using the CLI or MCP do not automatically publish work.
- Private items and work beneath a private item cannot be published. Everyone with access to the Trestl project can read imported issues and their discussion. Anyone with repository access can read published content, including the public on a public repository. Check both audiences before connecting a repository.
- Open issues enter **Backlog**. **Import filters and automation** can restrict intake to one label or include closed issues. The filter applies to new imports. Existing links keep syncing if the label changes. Pull requests and confidential GitLab issues are skipped.

## What stays in sync

**Allow two-way issue sync** shares the title and description in both directions. Clear it for a read-only import. Existing imports retain their previous behavior until the connection owner changes their settings. Each item can sync to one issue.

| Setting | Effect |
| --- | --- |
| Completion and reopening | With this off, a closed issue flags unfinished work for review. With it on, **Done** and **Canceled** close the issue. Returning to an active status reopens it. A remote close completes ordinary work and a remote reopen moves completed work to **Backlog**. Complete recurring work in Trestl to create its successor. |
| Labels | The first import copies labels. Enable sync to share subsequent changes. Create labels in Gitea first. |
| Assignees | Matches personal accounts connected to the same provider and host in this workspace. Trestl represents one assignee. Ambiguous or unmatched remote assignments are left alone during import. |
| Development links | Signed deliveries can link branches, commits and pull or merge requests to synced items by identifier or repository issue number. An open, ready-for-review request moves **Todo** or **In progress** work to **In review**. |

Priority, dates, milestones, dependencies, parent items and planning views stay in Trestl. Use **Add internal note** for team discussion. Choose **Reply on GitHub**, **Reply on Gitea** or **Reply on GitLab** to share a particular reply. Existing notes stay local. Remove Trestl-only image references and internal mention links before sharing. Repository mentions may notify people there.

## Configure access on the server

Set a durable `APP_SECRET` of at least 32 characters. Back it up separately from the database. For browser authorization, set `APP_ORIGIN` to the exact browser origin, for example `https://work.example.com`. Use HTTPS in production. Loopback HTTP is supported for development. Keep authorization callback query strings out of access logs. Restart the server after changing environment variables, or recreate the app container when using Compose.

Choose a connection type for the project.

- **Personal GitHub** uses a [GitHub App](github-app.md). Configure `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and `GITHUB_APP_SLUG`. Select repositories on GitHub, then choose the subset for the project in Trestl. Grant Metadata read and Issues read and write for two-way sync. Existing read-only installations may need approval for the additional permission.
- **Personal Gitea or GitLab** uses a confidential OAuth application on the chosen host. Register `https://work.example.com/api/v1/git/oauth/callback` with your actual Trestl origin. Use the settings below. Trestl stores credentials encrypted, verifies the browser session and renews expiring tokens. Use **Connect** again with the same account to renew access.
- **Shared service account** uses **Administration → Integrations → Add connection**. Use a [GitHub App installation](github-installation.md) or a service token. Grant issue read access for imports and issue write access for two-way sync. Limit the account to repositories appropriate for the workspace. Workspace members can look up issues with this connection. Project members can publish through it when two-way sync is enabled. The provider attributes changes to the shared account.

| Provider | Server settings | Requested scopes |
| --- | --- | --- |
| [Gitea](https://docs.gitea.com/development/oauth2-provider/) | `GITEA_OAUTH_URL`, `GITEA_OAUTH_CLIENT_ID`, `GITEA_OAUTH_CLIENT_SECRET` | `read:user read:repository write:issue` |
| [GitLab](https://docs.gitlab.com/api/oauth2/) | `GITLAB_OAUTH_URL` (defaults to `https://gitlab.com`), `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_CLIENT_SECRET` | `api` |

Use the server’s base URL, including any deployment subpath, without the API suffix. Each OAuth configuration serves one host per provider. Additional hosts can use saved tokens. For legacy personal tokens, allow additional origins explicitly with `INTEGRATION_ALLOWED_ORIGINS`.

A personal connection imports under its owner’s access. Other project members need their own matching personal account for writes. They can use **Resources → Connect my account**. The administrator who connected the repository must retain access to the project. If a team needs a shared writing identity, choose a shared connection during setup.

## Delivery and recovery

Trestl saves outbound changes in the database. The worker checks for writes every two seconds. Incremental imports run every five minutes by default, including on installations unreachable from the provider. Configure `INTEGRATION_SYNC_INTERVAL_MS` with a minimum of 60000 milliseconds. A daily reconciliation and **Sync** in Resources also check older issues. Legacy imports without a policy keep their original interval configuration.

On [multiple servers](../deploy/README.md#multiple-application-replicas), PostgreSQL assigns each repository connection to one worker at a time. Scheduled imports, manual syncs, webhooks and queued writes share this lease. A busy manual sync returns HTTP 409. Verified webhooks received during a sync queue one follow-up poll. Different repositories can run concurrently.

Each server runs up to four background syncs at once and sends up to 25 queued changes per repository per turn. Workers renew a 30-second lease every 10 seconds. If a worker stops, another can reclaim its unfinished work after the lease expires. A failed poll waits for the next interval, webhook or manual sync. Keep the hidden marker in newly published issues and replies until Trestl confirms delivery so a retry can recognize them.

For faster updates, open the connected repository’s settings and select **Webhook setup**. Copy its unique URL and secret into a repository webhook with a JSON payload. Forward `/hooks/git/` through your proxy and allow the provider to reach it. Subscribe to issue and issue comment events, plus push and pull or merge request events for development links. Use a [GitHub webhook secret](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [Gitea webhook secret](https://docs.gitea.com/usage/repository/webhooks/) or [GitLab secret token](https://docs.gitlab.com/user/project/integrations/webhooks/). Trestl verifies the request and retrieves issues from the configured provider. Polling continues if deliveries fail.

Check **Resources** for the last sync, pending changes and errors. Open a work item to retry a failed write or compare conflicting values. Independent edits can merge. If both sides changed the same field, choose **Use repository version** or **Keep my changes**. New issues and replies include a hidden Markdown comment to recognize a successful submission after a lost response.

**Unlink issue** keeps both copies, the discussion and a link to the original issue. Unlinking or deleting a Trestl item suppresses reimport of that issue. **Disconnect** stops syncing the repository and cancels pending changes. Existing work keeps its last known source. Neither action deletes anything on the provider.
