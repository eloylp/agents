# Troubleshooting

Start in the deployment directory containing `docker-compose.yaml`. The
daemon and each execution runner are separate: a healthy daemon does not mean
the runner image, backend credentials, or repository binding are ready.

## The dashboard does not open

```sh
docker info
docker compose ps -a
docker compose logs --tail=80 agents
curl -fsS http://localhost:8080/status
```

- If `docker info` cannot reach Docker, start the engine or select the correct
  Docker context before retrying Compose.
- If Compose reports that port 8080 is already in use, stop the service using
  it or change the **host** side of the published port (for example
  `8081:8080`). Use that host port in the dashboard and status URLs.
- If the status endpoint responds, open `/` to create the first admin on an
  empty database or sign in to an existing one. See the
  [first-run steps](quickstart.md#bring-up-the-daemon) and
  [authentication notes](security.md#daemon-auth).

## A run starts but fails

On **Runners**, open the failing row and check its error and trace steps.
Match the timestamp with `docker compose logs --tail=80 agents`. Runner
containers are removed after a run, so start with the persisted trace and
daemon logs rather than looking for a stopped runner container.

If the runner cannot start, check Docker socket access and the configured
runner image under **Config → Runtime**. If the backend exits, check
**Config → Backends** for its diagnostics. The runner receives credentials
from the daemon's environment; a working `gh` or backend login on the host
does not establish that the runner has credentials. After changing `.env`,
recreate the service with `docker compose up -d --force-recreate agents`;
restarting the old container does not reload its environment. Re-run backend
discovery, then smoke-test on a test repository before retrying a real run.

## A webhook was accepted but no agent ran

Open the delivery under the repository's webhook settings and check the
event, action, HTTP status, and delivery ID. A `401 invalid signature` from
the daemon means it could not verify the delivery. Check that both sides use
the same secret and the proxy forwards the signature header and request body
unchanged. Do not disable verification.

A `202` does not mean that an agent ran. Search the daemon log for the
delivery ID: duplicate deliveries, disabled or unconfigured repos, and
unsupported events can be accepted without starting a run. If the event
appears under **Events**, open **View runners** to distinguish an event that
was skipped from one that launched a runner and failed. Check that the
configured repo and binding match the event or label. See
[Events](events.md) and [Runners](ui.md#runners).

## An MCP client cannot list tools

Use the daemon's `/mcp` endpoint with Streamable HTTP, not `/status` or
`/ui/`. Supply a named API token created in **Config → Authentication** as
a bearer token. If the dashboard works but MCP returns `401`, check the
client's token configuration and whether a reverse proxy forwards the
Authorization header. The browser session is separate from API token auth.
See [registration examples](mcp.md#register-the-server).

## An imported configuration does not start runs

The [sample configurations](../config_examples/) are starting points. Check
that the agent resolves its prompt reference in the intended workspace, that
the configured backend and pinned model are available, and that the enabled
repo has a binding for the expected trigger. Importing an agent definition
does not by itself schedule or trigger it. See [Configuration](configuration.md).

## A self-improvement proposal is missing or cannot publish

Open **Improvements** and check the recommendation status. A `no_action` or
`needs_more_context` response does not produce a publishable bundle. A failed
analysis can be retried; a conflict with another pending item is a different
case. Inspect the pending bundle and resolve it before staging another change
to the same asset. If publication reports a stale base, review the current
catalog version before retrying. Publication is atomic; a failed publish
does not apply the other items. See
[Proposal bundles](self-improvement-feedback.md#proposal-bundles).

## What to include in a bug report

Include the daemon and runner image tags, the failing step, the timestamp,
and the event ID, span ID, or webhook delivery ID when available. Include
only the relevant error and a short redacted excerpt of the logs. Do not
share `.env`, tokens, authentication headers, raw webhook payloads,
composed prompts, or repository data that should stay private.
