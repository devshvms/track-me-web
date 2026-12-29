# TASK-467 and TASK-471 · Live ride contract · 25 December

Based on web d580c48 and SCOPE 1.9.8 §14. Proposed for Claude Code and mobile review. Server implementation for review. Mobile and viewer rollout remain gated.

## Decision

Reuse both relays, with one server-owned lifetime. Keep five riders including the host. The existing default is five and join admits an existing UID at capacity. Raising it needs sync payload, phone and relay load measurements. No evidence here supports an increase. Counts describe roster seats and recent viewer IDs. Neither proves a person is watching or safe.

## Start and identity

- Require the mobile rx_live_ride flag and a default-off server gate RX_LIVE_RIDE=true. Leave legacy requests, /g and trusted watcher delivery intact. Never accept a client-selected group ID for association.
- Extend authenticated track/start with a typed liveRide request containing activity (walk, run, cycle, bike, car) and the existing encrypted group create fields. Return the normal host link and private group ID to the owner. Only the app appends #<token>. Do not include the token in push payloads. Trusted notices open Watch. Joining needs the actual invite.
- Use strict Redis. Use lib/track/paired-session.ts to write the session and LIVE group together, checking collisions and quotas first. Store liveRide {groupId, activity} privately on the session and a reverse session ID on the group. Never link an unrelated existing group. Dispatch notifications after success. Make retried starts idempotent.
- api/track/start.ts allows 1440 minutes and lib/group/model.ts defaults to 240. Require explicit duration within both limits for paired starts and show the limit before sharing. Reject longer requests with the supported maximum. Preserve standalone sharing. Apply the same absolute time limit to both. The group keys expire at it; the public session record stays readable for one more hour, as stopped by the limit (29 Dec 2026, lib/track/time-limit.ts). Do not restart the group clock on a later state change.

## Counting and privacy

- api/track/[sessionId]/ping.ts already tracks recent viewer IDs (15 s cadence, 40 s window, default cap 10). Use one stable ID per viewing client. Riders stop pinging when joining. A departing watcher can still count for 40 seconds. With the server gate on, admission and update are atomic.
- On active GET location, read HLEN of the private roster and ZCOUNT of recent pings in one transaction. Only publish liveRide {activity, riders, watchers}. Unknown counts are null and the UI hides them. Never publish a roster, member positions, group ID, invite material or account identity. Host-only location still works if counters fail. Active GET already has a 2-second shared cache. Measure additional Redis commands before rollout.
- The public viewer must ignore the fragment except to pass it to the native app. public/tracker.html currently builds two Android intent and two iOS scheme links without it. Preserve a validated fragment through device-tested handoff. Keep it out of analytics, store fallbacks, metadata and logs. Audit full URL reads and third-party scripts before enabling. Browser Watch must never fetch group data. Possession of a forwarded invite permits joining in the app, so app-only display is not an access guarantee against every link holder.

## Rate limits and ending

- lib/group/rate-limit.ts defaults per account are 5 group creates per 10 minutes and 20 per day, 6 share starts per 5 minutes and 30 per day, 20 join attempts per hour. Check both budgets sequentially. A later rejection can consume the earlier budget. Return Retry-After. Code lookup is 5/min/IP and the code expires after 30 minutes at most. Keep existing /g behavior.
- doc/group-crypto-contract.md assigns token generation to the client. No in-place rotation in this proposal. Revoke by ending both relays and creating a new session with fresh invite material. Removing a member alone does not rotate a forwarded link.
- Host stop from either route must atomically mark sharing stopped, delete viewers and all group keys, and reject late writes. Guard location updates against racing stop. Keep the existing stopped host summary buffer only. Reject joins after expiry. A host disconnect is not a confirmed stop. Retry termination on reconnect and bound orphan lifetime by expiry.
- Join after explicit consent and recording permission. Obtain a seat before starting the normal local recorder. Release the seat on recorder failure. Mark the local ride live without persisting an invite. Stop saves locally even offline and retries leave. Host stop ends shared presence. Do not silently discard another rider's recording.

## Release checks still required

Race the last seat, duplicate start, join versus stop, expiry and late host writes against real isolated Redis. Verify no group keys survive stop. Check flag-off parity, old /g, trusted notices, Android and iOS fragment handoff, browser refresh, denied permissions and offline save. No production change is implied by this evaluation.

## One link, demand-driven sync (24 December follow-up)

Reserve the group at share time. Delay its network traffic until a second rider joins. This spends storage and a roster-length check up front, but avoids asking a sleeping or offline host to mint keys or reissue a link on first join. Creating a PREPARING lobby and continuously polling it would still cost a heartbeat every 30 seconds (lib/group/cadence.ts).

1. The host generates the invite and six-character code using the existing group client. One paired create reserves a host-only LIVE roster. The only public URL is /live/<sessionId>#<invite>. No redirect or second URL is necessary. The server binds sessionId ↔ groupId privately. The code entry and invite hash resolve to that same group, using today's wrapped-token flow. A code is optional for a recipient with the link. Code expiry leaves the full link valid until stop or expiry.
2. Watch fetches the host and pings. Existing viewer-based cadence can respond to spectators. It never starts rider sync. An app choosing Join resolves the token hash and must verify the returned group is bound to this session before recording or sending positions. Add a session match check to join, including old /g and manual-code paths for paired groups. Never treat a public session ID as a join credential.
3. The existing atomic join script serializes simultaneous requests and counts the host. The next host location POST returns liveRide {riders, syncRiders} from HLEN in the same transaction. True means begin or continue encrypted sync alongside host sharing. False means host alone, so suspend sync but retain the invite. Null means keep the previous mode. While a rider is present, override spectator-only idle cadence even when activeViewers is zero. Ignore stale responses and hints arriving after stop.
4. First join can wait until the next host upload (potentially a minute in Eco mode, longer offline). Show the last host update time until fresh data arrives. Measure this delay before considering an authenticated wake notification. A disconnected rider may still hold a seat until leave or expiry. Do not equate roster size with online presence.
5. The final guest leaving returns the host to solo sharing. Never reset expiry or change links on transitions. Explicit stop invalidates all join paths. A session already shared without an invite remains watch-only. Do not generate a rider credential from an old public URL.

## Mobile wire format

- Authenticated POST /api/track/start accepts durationMinutes (integer 1–240) and liveRide {activity, tokenHash, joinCode, wrappedToken, meta, roster}. Use existing v1 group envelopes. A disabled pair returns 409 LIVE_RIDE_DISABLED. Read sessionId, groupId, joinCode, shareLink, expiresAt and notifiedWatchersCount. Retry with the same material to resume an active pair without a second notification. Rate limits still apply.
- GET /api/group/resolve?t=<tokenHash> or ?c=<code> returns liveSessionId for a pair. Match it against the link and include it in POST /api/group/join. Omit it for standalone groups.
- GET and POST /api/track/<sessionId>/location use the viewer counts and host hints above. Guests POST /api/group/leave. Hosts prefer POST /api/track/<sessionId>/stop. Retry a 409 LIVE_SESSION_CHANGED after a competing write. Leader leave or ENDED closes the pair too but bypasses optional end notifications.

## Local regression check

Use a fresh dedicated Redis instance with persistence disabled. Substitute its loopback port below. The suite writes synthetic data. Keep production credentials out of the test environment.

```sh
DISPOSABLE_REDIS=yes REDIS_URL=redis://127.0.0.1:<port> POSTHOG_API_KEY='' node_modules/.bin/ts-node --project tests/tsconfig.json tests/paired-redis.test.ts
```

## Relay loss and rollback

A host location POST returning 410 LIVE_GROUP_GONE means the relay is missing, unreadable or no longer bound. Stop uploading and call track stop. Preserve local recording. The authenticated session owner can still close the public link. The fallback compares the session version, marks it stopped and removes viewers without deleting unverified group keys. Residual relay keys expire under their original TTLs. Retry 409 only for competing writes.

With RX_LIVE_RIDE off, legacy ping checks existence alone. A late ping can recreate a viewer set during the stopped summary buffer. It cannot restart the session. Keep this in mind when reading rollback counts.

The mobile apps own §14 live_ride_* events for paired rides. Paired requests bypass the standalone web_live_share_session_started and web_live_share_session_stopped events. Validate mobile instrumentation before interpreting a drop in that standalone funnel.
