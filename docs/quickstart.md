# Quickstart

## Why a container

The daemon dispatches AI CLIs (`claude`, `codex`) with sandbox-bypass flags so agents can edit files and run tools without per-call prompts. The container is what bounds that blast radius, running the binary on your host is not supported. See [security.md](security.md) for the threat model.

## Bring up the daemon

```bash
curl -fsSL https://raw.githubusercontent.com/eloylp/agents/main/scripts/quickstart.sh | bash
```

The script downloads the Compose file, walks through `.env` creation, and starts the daemon. Configure at least one backend credential path (Claude or Codex) before expecting agent runs to succeed.

This requires Bash, `curl`, Docker, and Docker Compose v2.

The daemon image (`ghcr.io/eloylp/agents`) is the control plane: UI, REST/MCP, scheduler, queue, traces, and SQLite. Agent work runs in fresh ephemeral containers from the runner image (`ghcr.io/eloylp/agents-runner`), which contains Claude Code, Codex, `gh`, git, Go, Rust/Cargo, Node/npm, TypeScript, Flutter/Dart, and the other execution tools. The daemon boots against an empty database with built-in defaults, no YAML seed is required.

Compose mounts `/var/run/docker.sock` into the daemon so it can start runner containers. The shipped Compose file runs the daemon process as root inside the container because Docker socket group IDs vary by host; Docker socket access is root-equivalent on the host, so treat it as a production security boundary.

> **First-run note.** The compose file pulls `ghcr.io/eloylp/agents:latest`, which is only updated from version tags. Main-branch builds are published separately as `ghcr.io/eloylp/agents:dev-<short_sha>` so users do not accidentally pull development images.

Verify the daemon is healthy:

```bash
curl -s http://localhost:8080/status | jq
```

Configure each GitHub repository webhook to send **all events** to
`https://<your-daemon-host>/webhooks/github` with the generated
`GITHUB_WEBHOOK_SECRET`. Label-triggered agents only need labeled issue/PR
events to start, but observability and self-improvement attribution depend on
the surrounding GitHub event stream, including `push`, `pull_request`,
`pull_request_review`, `pull_request_review_comment`, and `issue_comment`.

## Credential reference

The quickstart script writes credentials to `.env`. Production runs are env-driven: credentials are injected into each short-lived runner container and are not exported through UI, REST, MCP, or fleet YAML.

- `GITHUB_TOKEN`: used for GitHub MCP and `gh` fallback. Use `repo` scope minimum; add `workflow` if agents touch CI.
- Git identity: set `AGENTS_GIT_USER_NAME` and `AGENTS_GIT_USER_EMAIL`; the runner configures them as `git config --global user.name/user.email` before each AI CLI starts.
- Claude: preferred path, run `claude setup-token` locally and set the returned value as `CLAUDE_CODE_OAUTH_TOKEN`. API-key deployments may instead set `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`.
- Codex: for ChatGPT/Plus/Pro subscription access, run `codex login` locally with file-based credential storage and set `CODEX_AUTH_JSON_BASE64` from `~/.codex/auth.json`; alternatively set `OPENAI_API_KEY` for OpenAI Platform API-billed usage. When both are set, `CODEX_AUTH_JSON_BASE64` wins for Codex runs.

Under the hood, quickstart runs [`scripts/init-env.sh`](../scripts/init-env.sh), which generates `GITHUB_WEBHOOK_SECRET`, explains each credential, and prompts for values interactively. To rerun only the credential helper later after rotating credentials:

```bash
cd agents
curl -fsSL https://raw.githubusercontent.com/eloylp/agents/main/scripts/init-env.sh | sh
docker compose up -d --force-recreate agents
```

For Claude subscription auth:

```bash
claude setup-token
# Paste the returned value when the script asks for CLAUDE_CODE_OAUTH_TOKEN.
```

For Codex subscription auth, make sure the local CLI writes a portable auth file:

```toml
# ~/.codex/config.toml
cli_auth_credentials_store = "file"
```

Then run:

```bash
codex login
test -f ~/.codex/auth.json
CODEX_AUTH_JSON_BASE64="$(base64 < ~/.codex/auth.json | tr -d '\n')"
```

Copy that value into `.env`. Treat it like a password; it contains Codex session credentials. The daemon does not mount your home directory or any Codex volume into runner containers. It passes the base64 value through the runner environment and materializes `auth.json` only inside each ephemeral runner container.

Important caveat: Codex may refresh and rotate the auth file during a run. Because runner containers are ephemeral, the refreshed `auth.json` is discarded when the run ends. If a later run reports that the refresh token was already used, run `codex login` again, regenerate `CODEX_AUTH_JSON_BASE64`, update `.env`, and recreate the daemon container as above. Concurrent Codex runs that share the same `CODEX_AUTH_JSON_BASE64` can also race on the same refresh chain; use `OPENAI_API_KEY` for API-billed automation when you need parallel Codex runs without ChatGPT-session refresh caveats.

Then open `http://localhost:8080/`, bootstrap the first admin user, and use Config -> Runtime / Backends diagnostics to verify the runner image, credentials, and backend readiness. Fleet configuration (workspaces, agents, prompts, skills, repos, bindings, webhooks) lives in the dashboard.

Before enabling scheduled runs, perform a smoke test from the dashboard or REST API: run a trivial agent against a test repository and confirm the run creates a fresh runner container, streams trace steps while in flight, persists the final trace, and removes the runner container afterward. This proves the mounted Docker socket and configured runner image work in your environment.

## Production essentials

Before exposing the daemon publicly, open the root login page and create the first local user, then create named API tokens for MCP/REST clients from Config -> Authentication. Configure your reverse proxy for TLS/routing: see [security.md → Daemon auth](security.md#daemon-auth) and [Reverse-proxy routing](security.md#reverse-proxy-routing).

## Day-2 operations

```bash
cd agents

# Tail logs.
docker compose logs -f agents

# Graceful restart (in-flight runs are allowed to finish).
docker compose restart agents

# Upgrade to the latest published image.
docker compose pull agents && docker compose up -d agents

# To pin a tagged release, edit docker-compose.yaml to use either:
# image: ghcr.io/eloylp/agents:0.3.0
# or:
# image: ghcr.io/eloylp/agents:v0.3.0
# then run:
# docker compose pull agents && docker compose up -d agents

# To test an unreleased main-branch build, explicitly use:
# image: ghcr.io/eloylp/agents:dev-<short_sha>

# Re-run backend discovery (after rotating env credentials or changing runner image).
# Create AGENTS_API_TOKEN in Config -> Authentication first.
curl -H "Authorization: Bearer $AGENTS_API_TOKEN" \
  -X POST http://localhost:8080/backends/discover

# Snapshot the SQLite store while the daemon runs (the agents image
# does not ship sqlite3, use a one-shot Alpine sidecar against the
# data volume; SQLite's online-backup API handles concurrent writes).
docker run --rm \
  -v $(basename "$PWD")_agents-data:/src \
  -v "$PWD/backups":/dst \
  alpine sh -c 'apk add --no-cache sqlite >/dev/null && \
    sqlite3 /src/agents.db ".backup /dst/agents-$(date +%F).db"'

# Export / re-import the fleet as YAML.
curl -s -H "Authorization: Bearer $AGENTS_API_TOKEN" \
  http://localhost:8080/export > fleet.yaml
curl -H "Authorization: Bearer $AGENTS_API_TOKEN" \
  -X POST -H 'Content-Type: application/x-yaml' \
  --data-binary @fleet.yaml http://localhost:8080/import
```

The `agents-data` volume is the only piece of state worth backing up regularly. Runtime secrets should live in your environment, compose secret management, or a future secret store, not in config exports.

## Next steps

- [Troubleshooting](troubleshooting.md), what to check when setup, delivery, or a run fails.
- [Mental model](mental-model.md), how the daemon composes prompts and what an agent must return. Read this before writing your first prompt.
- [Configuration](configuration.md), full schema (workspaces, prompts, skills, agents, repos, backends, guardrails).
- [Web dashboard](ui.md), the management UI you will spend most of your time in.
- [Local models](local-models.md), running the fleet on your own LLM.
- [Security](security.md), threat model, recommendations, reverse-proxy routing.
