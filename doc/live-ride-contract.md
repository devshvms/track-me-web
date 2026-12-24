# TASK-467 and TASK-471 · Live ride evaluation · 24 December

Based on web d580c48 and SCOPE 1.9.8 §14. Proposed for Claude Code and mobile review. Only the viewer read path is in this slice.

## Decision

Reuse both relays, with one server-owned lifetime. Keep five riders including the host. The existing default is five and join admits an existing UID at capacity. Raising it needs sync payload, phone and relay load measurements. No evidence here supports an increase. Counts describe roster seats and recent viewer IDs. Neither proves a person is watching or safe.

## Start and identity

- Require the mobile rx_live_ride flag and a default-off server gate RX_LIVE_RIDE=true. Leave legacy requests, /g and trusted watcher delivery intact. Never accept a client-selected group ID for association.
- Extend authenticated track/start with a typed liveRide request containing activity (walk, run, cycle, bike, car) and the existing encrypted group create fields. Return the normal host link and private group ID to the owner. Only the app appends #<token>. Do not include the token in push payloads. Trusted notices open Watch. Joining needs the actual invite.
- Use strict Redis. Extend the create script in lib/group/store.ts to write the session and LIVE group together, checking collisions and quotas first. Store liveRide {groupId, activity} privately on the session and a reverse session ID on the group. Never link an unrelated existing group. Dispatch notifications after success. Make retried starts idempotent.
- api/track/start.ts allows 1440 minutes and lib/group/model.ts defaults to 240. Require explicit duration within both limits for paired starts and show the limit before sharing. Reject longer requests with the supported maximum. Preserve standalone sharing. Apply the same absolute expiry to both. Do not restart the group clock on a later state change.

## Counting and privacy

- api/track/[sessionId]/ping.ts already tracks recent viewer IDs (15 s cadence, 40 s window, default cap 10). Use one stable ID per viewing client. Riders stop pinging when joining. A departing watcher can still count for 40 seconds. The existing check and add are separate, so the watcher cap is best effort during races.
- On active GET location, read HLEN of the private roster and ZCOUNT of recent pings in one transaction. Only publish liveRide {activity, riders, watchers}. Unknown counts are null and the UI hides them. Never publish a roster, member positions, group ID, invite material or account identity. Host-only location still works if counters fail. Active GET already has a 2-second shared cache. Measure additional Redis commands before rollout.
- The public viewer must ignore the fragment except to pass it to the native app. public/tracker.html currently builds two Android intent and two iOS scheme links without it. Preserve a validated fragment through device-tested handoff. Keep it out of analytics, store fallbacks, metadata and logs. Audit full URL reads and third-party scripts before enabling. Browser Watch must never fetch group data. Possession of a forwarded invite permits joining in the app, so app-only display is not an access guarantee against every link holder.

## Rate limits and ending

- lib/group/rate-limit.ts defaults per account are 5 group creates per 10 minutes and 20 per day, 6 share starts per 5 minutes and 30 per day, 20 join attempts per hour. Enforce both create budgets together. Return Retry-After. Code lookup is 5/min/IP and the code expires after 30 minutes at most. Keep existing /g behavior.
- doc/group-crypto-contract.md assigns token generation to the client. No in-place rotation in this proposal. Revoke by ending both relays and creating a new session with fresh invite material. Removing a member alone does not rotate a forwarded link.
- Host stop from either route must atomically mark sharing stopped, delete viewers and all group keys, and reject late writes. Guard location updates against racing stop. Keep the existing stopped host summary buffer only. Reject joins after expiry. A host disconnect is not a confirmed stop. Retry termination on reconnect and bound orphan lifetime by expiry.
- Join after explicit consent and recording permission. Obtain a seat before starting the normal local recorder. Release the seat on recorder failure. Mark the local ride live without persisting an invite. Stop saves locally even offline and retries leave. Host stop ends shared presence. Do not silently discard another rider's recording.

## Release checks still required

Race the last seat, duplicate start, join versus stop, expiry and late host writes against real isolated Redis. Verify no group keys survive stop. Check flag-off parity, old /g, trusted notices, Android and iOS fragment handoff, browser refresh, denied permissions and offline save. No production change is implied by this evaluation.
