# Android dashboard preview

The companion MTerm-CLI checkout provides the Android runtime and an owner-authored local JSON profile. This manager exposes a shared grant on the existing authenticated HTTP MCP bridge. No ADB port, public shell, installer, database migration or additional website identity is required. Never pass an executable, device serial or profile over HTTP.

## Local integration

Use the built MTerm-CLI module and its installed dependencies. The CLI guide in docs/ANDROID.md describes calibration, device permissions and the optional OCR and image disclosures. Add both options to an owner-managed admin process in an isolated test environment.

```text
node admin.mjs --config ABS_MANAGER_JSON --android-module ABS_CLI_DIST_ANDROID_JS --android-profile ABS_PRIVATE_PROFILE_JSON
```

These startup paths are trusted code and authority. Keep them outside any untrusted or remotely writable directories. Omit both to restore the default behavior. The restricted DEV manager rejects the options. No live service has been reconfigured by adding these sources.

The session begins off. The owner signs in to /admin/mcp and chooses observation or control. A change requires the current revision. Stop remains available even with an obsolete revision and cancels the owned session. A stop cannot undo a gesture already sent to Android. Refresh after an uncertain request. The authenticated owner API returns session metadata only. Screen contents, actual device IDs and executable paths do not belong in dashboard responses or audit entries.

## Client setup and limits

Each compatible client authorizes https://mcp.m-techlabs.com/mcp separately using the existing OAuth setup. Refresh discovery after a host upgrade. Try mterm_android_status, then mterm_android_observe. Enable mterm_android_act only for a profile with calibrated actions on an isolated test backend. Use the latest observationId and one available action. Pausing the manager blocks tool calls. Read-only policy blocks gestures. Existing terminal, file and other non-Android tools retain their own capabilities.

The manager shares the session across authorized clients. A client label cannot identify a person. A new observation invalidates earlier action IDs. Use one operator at a time. Stop or expiry does not revoke OAuth. Standalone stdio sessions, including the local Satelligence adapter, have independent grants. Do not run two hosts against the same device.

## Verification

From the website checkout, build the UI with `npm run build`, run `npm run check` and `npm test`. In the manager folder, install the pinned SDK with `npm ci --ignore-scripts`. Set MTERM_ANDROID_TEST_MODULE to the absolute trusted dist/android.js in the compiled MTerm checkout, then run `node --test test/*.test.mjs`. The cross-repository test uses a private loopback fixture and a non-existent ADB binary. It validates shared MCP state, tool discovery, stale revision rejection and stop. It does not play a live game.

For release, verify real device state, app and server isolation, OAuth in every required client, no private screen content in telemetry, verified input and stop, and rollback with both flags omitted. Rebuild the Worker assets, qualify the exact local manager and Worker pair and get explicit deployment authorization. The hosted page does not automatically track this branch.
