# 🐳 Shared application launcher

<a id="shared-application-launcher"></a>

[`release.py`](release.py) launches the backend and frontend for Notoli and MacroMapper. FullStackTemplate supplies an example configuration for adopters. Each app owns its reviewed Compose file, environment and readiness rules. Infrastructure owns this launcher, the bundle builder, the common tests, and the generated deployment workflow.

<a id="host-inputs"></a>

## 🔧 Host inputs

The deployment identity owns the app root and its `incoming/` directory (0700) and can access the existing nonempty `db.sqlite3`. The host operator provisions the external networks, gateway, and `/var/lib/jude-deploy-locks` with a stable `maintenance.lock` and `<app>.lock` (0600). The gateway holds the maintenance lock exclusively during its own launch.

`app.json` declares each app’s service and container names, network membership, exact trusted peers, database bind, production environment values, and readiness responses. An offline companion application may be absent. An unexpected peer, subnet or published backend port fails the checks. The workflow uses `DEPLOY_PORT` for directory reservation, upload, and activation. It defaults to port 22 when the repository variable is unset. Each app lists its SSH inputs, secrets and MCP settings under **Production releases** in its own `deploy/README.md`.

<a id="launch"></a>

## 🚀 Launch

1. The app workflow verifies shared files against Infrastructure's `main`, builds the two images and uploads a checksummed bundle to `$DEPLOY_PATH/incoming/$RELEASE_ID`. Only the deploying identity may read the environment file. The release ID identifies the source commit and GitHub run attempt. Before launch, the workflow gives the extracted `workers/` directory the same owner and group as the reserved release directory.
2. The launcher acquires a shared host maintenance lock and the app’s exclusive deployment lock. It checks the bundle, existing database, trusted gateway and external route networks before pulling the exact image digests.
3. It prepares the enabled host worker, stops any previous worker, and stops this app’s frontend and backend. It verifies the SQLite backup and saves the existing containers before migrating.
4. The new backend image runs `manage.py check --deploy` and `migrate --noinput`. Compose then starts both services and the launcher checks their port bindings, networks, direct backend response and public routes.
5. Once the web readiness checks pass, the launcher starts the enabled feedback worker and verifies its systemd state. A startup or readiness failure disarms the worker and stops the app services. The shared gateway and other apps keep serving. The next launch requires a new attempt. The production containers use `restart: unless-stopped` so a daemon restart respects that stop.

<a id="github-deployment-records"></a>

### GitHub Deployment records

To enable reporting, set `workflow.deployment_records` in `app.json` and keep the app's caller at `.github/workflows/ci-record-deployment.yml`. FullStackTemplate includes the caller for new apps. Each app defines its triggers and calls [Infrastructure's reusable workflow](../.github/workflows/ci-record-deployment.yml). The workflow runs [the reporter](../.github/scripts/record-deployment.js) from the same Infrastructure revision and writes Deployment records with the calling app's token. The recorded app and image names come from `app.json` at the deployed or restored revision.

After an owner-authorized `env-prod` deployment attempt completes, the app's **Record production deployment** workflow on `main` writes its result under **Deployments → production**. The record links the exact Actions run attempt and includes the SHA and both digest-pinned image references when the build produced them. The run also carries a `release-images-<attempt>` artifact containing only the image and revision metadata from `release.json`.

**Success** requires the activation step and its readiness checks to pass. GitHub displays cancellations as **Error** with a cancellation description and failed runs as **Failure**. If activation passed before a run failed or was cancelled, the record calls that out. A re-run of **Deploy** creates a new attempt record. If the reporter itself fails, re-run **Record production deployment** to finish writing that attempt's record. Review the Actions summary for missing image evidence and the host when activation could not be confirmed.

After completing an operator-authorized [manual restore](#pre-migration-backup), verify the running frontend and backend against the restored bundle's image digests and confirm direct and public readiness. From `main`, dispatch **Record production deployment** as the owner. Enter the restored bundle's ID and both `sha256:` digests, then confirm the verification checkbox. The record identifies the restored SHA and links the original release and the reporting run. This dispatch records the owner's verification and does not run a restore.

#### Active production release

For each app and the gateway, check **Deployments → production** for one **Active** record. Verify its SHA, image digests and Actions link. The reporter orders successes by the activation step's completion time or the original owner-verified rollback dispatch time. It appends **Inactive** to superseded records and retains their original run links. Failed and cancelled attempts leave the active record alone.

If reporting stops partway through, rerun **Record production deployment** for that event. If GitHub cannot establish the order of two successes, the reporter leaves both intact. Check their Actions attempts and verify the running images before correcting the records.

### Host feedback worker

For apps with `database.directory` configured, the first release backs up the existing `db.sqlite3`, then moves it to `$DEPLOY_PATH/sqlite/db.sqlite3`. Both the container and the host use this directory, including SQLite’s WAL and rollback journals. An existing database at both locations requires operator reconciliation before release.

The shared workflow supplies the feedback settings for application callers. Keep app-specific workflow inputs in `workflow.extra_env`. Public posting and background triage are independent. Either one needs `CLERK_KENT_APP_ID` and the multiline `CLERK_KENT_PRIVATE_KEY` secret. Triage also needs `CLERK_KENT_OPENAI_API_KEY`. Only the bundle step receives the signing key. The Python builder encodes it as a single JSON string in the private backend environment and sends only the release ID to the workflow output. The launcher rejects missing credentials before it stops any service.

Before setting `FEEDBACK_TRIAGE_ENABLED=1`, provision a systemd user manager for the deployment identity and enable lingering with `loginctl enable-linger DEPLOY_USER`. The deploy identity needs read/write access to the database. During preparation, the launcher uses the reviewed image’s backend source, uv binary and lockfile to create a host virtual environment. Provide compatible Linux, Python 3.12 or access to its uv download, and access to the locked packages or a populated uv cache. A failed preparation leaves the current services running.

The user service is named `jude-<app>-feedback.service`. Check it as the deployment identity with `systemctl --user status jude-<app>-feedback.service`. It uses a private settings file and the active release’s Python. Keep the release directory targeted by `$DEPLOY_PATH/feedback-worker` while the unit is armed. The launcher disarms the service before backup so a host reboot during migration cannot start the old worker. Disabling triage in the next release also stops it.

<a id="pre-migration-backup"></a>

## 💾 Pre-migration backup

Each deployment attempt keeps its own private `$DEPLOY_PATH/incoming/$RELEASE_ID/before-migration/` on the host. A retry leaves earlier copies available. On first launch the directory contains the existing database and an empty container inventory.

| File | Contents |
| --- | --- |
| `db.sqlite3` | A snapshot made with the SQLite backup API after writers stop. The launcher checks its integrity before migrating. |
| `backend.tar` and `frontend.tar` | A loadable Docker image for each existing app container, including its writable filesystem and configuration. |
| `containers.json` | The corresponding Docker inspect records from before shutdown, including the original image IDs, mounts, environment and network settings. |

For an existing single-file bind, a stopped writer can still hold committed data in a container-local WAL or rollback journal. If the launcher reports a legacy journal, preserve that container and have the operator checkpoint it before retrying. For a directory bind, SQLite reads and recovers committed journal data through its backup API after the writers stop. Unexpected data mounts also block the backup because Docker excludes mounts from container snapshots.

Keep these files private. Both the archives and the inventory can contain application credentials. Allow disk space for the database and both containers for each retained attempt. Include these directories in the host's backup retention policy and keep the last working set while a failed release is investigated.

For a manual restore, disarm the worker by removing `$DEPLOY_PATH/feedback-worker.enabled`, stop its user service, and stop the app containers before touching SQLite. The saved container inventory identifies the database mount used by the previous release. A directory-based restore uses `sqlite/db.sqlite3`. A rollback across the initial conversion uses the previous single-file mount. Keep the failed database and its journals together in a separate private location, and verify the recovered database and web app before reactivating a worker for that version.

For a manual recovery rehearsal, copy the database into a private test directory and use `docker image load --input backend.tar` and `docker image load --input frontend.tar` for the available archives. Their local tags are `<app>-backup-backend:<attempt>` and `<app>-backup-frontend:<attempt>`. Use the saved runtime settings with isolated networks and the copied database. A production restore is a separate operator action. Preserve the failed database and journals and account for writes accepted since the snapshot before replacing live data. The app can receive traffic while readiness runs.

<a id="update-the-source-and-its-consumers"></a>

## 🔄 Update the source and its consumers

1. Change [the launcher](release.py), [bundle builder](build_bundle.py), [deployment workflow template](workflow.yml), or [tests](tests/) here. Each app compares its shared release files and generated deployment workflow with the current Infrastructure `main`. Each check resolves the branch once so every file comes from the same commit.

2. Test the changes in each app using a sibling Infrastructure checkout. If the shared file list changes, first copy the updated builder to `deploy/production/build_bundle.py`. When shared tests move, remove their old copies in the same change so discovery runs each test once. Run from the application root.

   ```sh
   python3 deploy/production/build_bundle.py --check-parity --source-root ../infrastructure --sync
   python3 -m unittest discover -s deploy/tests -v
   ```

3. Merge the Infrastructure changes into `main` before running remote consumer checks. From each app, run `python3 deploy/production/build_bundle.py --check-parity --sync` to refresh the shared files and review the diff. CI runs the check without `--sync` and stops on differences. Infrastructure CI renders a disposable application using the [example release configuration](tests/fixtures). Each application also runs the release suite against its own configuration. `deploy/tests/unit` covers isolated release rules. `deploy/tests/integration` covers packaging, host checks and Docker launches. The discovery command above runs both directories.

FullStackTemplate provides onboarding examples. Each live app controls its own promotion, credentials and production acceptance. Gateway operations are described in the [gateway guide](../gateway/README.md).
