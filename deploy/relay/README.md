# Hosted relay updates

Host: `root@89.167.112.36`. Caddy proxies `relay.colophon.news` to
`colophon-relay:8080` on Docker network `colophon`.
The relay runs as user `relay`, with `--restart unless-stopped` and named volume
`colophon-mailboxes` mounted at `/data`. Never replace or remove that volume.

## Build and deploy

1. Commit the release first. Run `npm pack ./tools/zettel-cli --pack-destination <fresh-directory>`.
   This builds the bundled CLI locally; do not install the unrelated public npm package.
2. Copy `/opt/colophon-relay/Dockerfile` from the server into that directory. It uses
   `node:22-alpine`, installs the tarball and starts
   `zettel relay --port 8080 --state-dir /data/zettel/relay` as a non-root user.
   Include exactly one tarball in the build context.
3. Upload to a fresh directory under `/opt/colophon-relay/releases/`. Build an image tagged
   with both the CLI version and commit. Start a candidate on the same Docker network with
   `--state-dir /tmp/relay`, without the production volume. Bind any test port to loopback.
4. Check the candidate version and attachment transfers for clear and sealed test records.
   Include body and reply attachments, a failed upload followed by retry, and a peer catching up.
5. Inspect the live container's image, mounts, network and restart policy. Stop it briefly,
   back up the volume and record its file hashes. Retain the old container under a versioned
   name with its restart policy disabled. Start the new container as `colophon-relay`, using
   the same network, volume and restart policy. Roll back if startup or health checks fail.
6. Verify HTTPS and the saved mailbox hashes, then repeat attachment checks through the public
   relay. Stop the test candidate. Publish the client update only after these checks pass.

## Current deployment and rollback

Deployed on 2026-09-17: `colophon-relay:0.160.0-e277be62`.
The exact switch script is retained at
`/opt/colophon-relay/releases/colophon-relay-0.160.0/deploy.sh`.
It refuses a different starting image, backs up before replacement, and restores the previous
container on failure. It is a one-time deployment script, not a command to rerun.

Backup: `/opt/colophon-relay/backups/before-0.160.0-e277be62/` contains the previous container
configuration, `mailboxes.tar.gz` and `mailboxes.sha256`. These are private server files.
The previous container is `colophon-relay-before-0.160.0` (CLI 0.136.7).

To roll back this deployment, first confirm those container names still identify these builds:

```sh
docker stop colophon-relay
docker rename colophon-relay colophon-relay-failed-0.160.0
docker rename colophon-relay-before-0.160.0 colophon-relay
docker update --restart=unless-stopped colophon-relay
docker start colophon-relay
curl --fail https://relay.colophon.news/.well-known/zettel
```

Keep the current mailbox volume; restoring the backup would discard later arrivals. The old
relay can continue syncing text but cannot serve attachments. Never silently downgrade the
published app feed; fix forward with a new app version if one is needed.
