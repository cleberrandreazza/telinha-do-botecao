# POC — Discord → Telinha Migration Bridge

Status: experimental / isolated branch  
Branch: `experiment/discord-migration-poc`  
Base: `main` (stable)  
Goal: validate what can be imported through supported Discord APIs and prove that the resulting Telinha identity/community/chat flows use Telinha's own core.

## Safety boundaries

- This POC must not modify `main`, release branches, production deployments, or existing user data.
- Never commit Discord client secrets, bot tokens, access tokens, refresh tokens, or real user exports.
- Use a dedicated Discord test application and test server.
- OAuth tokens remain server-side. Do not expose tokens to React, Tauri IPC, logs, diagnostics, or the browser.
- Use OAuth `state` and PKCE where supported; validate redirect URI and state on callback.
- Do not scrape Discord clients, private endpoints, local databases, or user data exports.
- Import only data made available by documented APIs and explicit user/admin consent.
- Do not bulk-copy Discord messages or DMs. The public API does not provide a general-purpose export of a user's full chat history.

## What this POC will prove

| Capability | Supported approach | POC expectation |
|---|---|---|
| Account identity | OAuth2 `identify` | Read the Discord user ID, username and avatar; map it to an internal Telinha identity |
| User's servers | OAuth2 `guilds` | List guilds the authorizing user belongs to, subject to scope and API response |
| Friends / relationships | Discord Social SDK relationship APIs and required access | Investigate access eligibility; do not assume ordinary OAuth grants access |
| Guild channels and roles | Bot installed in a test guild with explicit permissions | Read only the test guild resources the bot is permitted to access |
| Members | Bot + supported guild/member endpoints and permissions | Validate a small test-guild sample; no platform-wide scraping |
| Message history | Bot access in channels where it is installed and permitted | Test only messages visible to the bot; no DMs or complete user-wide history migration |
| New Telinha chat | Existing Telinha signaling/core protocol | Send and receive messages between Telinha clients without Discord in the message path |
| Voice / screen sharing | Existing Telinha Rust/WebRTC core | Must remain independent of Discord |

## Architecture

1. **React UI** starts a Discord authorization flow and displays the import preview.
2. **Node signaling/API service** owns the OAuth callback, validates state, exchanges the code, and calls Discord APIs.
3. **Migration adapter** normalizes permitted Discord metadata into explicit preview DTOs. It does not silently create or copy data.
4. **User/admin confirmation** selects which permitted guild metadata to use and confirms creation of a corresponding Telinha community.
5. **Telinha identity adapter** maps the external Discord subject to an internal Telinha account ID. The external ID is a linked login identity, not the primary key for Telinha entities.
6. **Telinha core** owns communities, membership, channels, messages, presence, voice and streams after migration.

Discord must not be in the runtime path for Telinha chat, voice, or streaming. Removing Discord credentials after the import must not break Telinha-native sessions.

## Suggested implementation sequence

### Phase 0 — credentials and sandbox
- Create a dedicated Discord Developer Application.
- Configure exact local/staging redirect URIs.
- Register only the minimum scopes needed for the first test: `identify` and `guilds`.
- Keep client secret in local environment / deployment secret store.
- Create a disposable test guild and install a test bot only if channel/member/message tests require it.

### Phase 1 — OAuth identity + guild preview
- Add a server-side OAuth start and callback flow.
- Validate state, code exchange, token expiry and error paths.
- Fetch `/users/@me` and `/users/@me/guilds`.
- Return a minimal preview to the frontend; never return the OAuth access token.
- Add disconnect/revoke handling and clear temporary tokens.

### Phase 2 — authorized guild inspection
- Install a bot in a disposable test guild.
- Read guild metadata, channels and a small member sample using documented endpoints and least-privilege permissions.
- Test message visibility only in a designated test channel.
- Record which data is unavailable and why; do not work around permission boundaries.

### Phase 3 — native Telinha creation
- Convert approved guild metadata into a Telinha community preview.
- Require an explicit administrator action before creating the community.
- Create native Telinha channels and membership invitations; do not assume every Discord member has a Telinha account.
- Link Discord identity to the internal Telinha user without using Discord IDs as Telinha primary keys.

### Phase 4 — independence test
- Disconnect Discord and remove OAuth credentials from the running test.
- Verify that Telinha login/session, community, channel, chat, voice and streaming continue using Telinha services.
- Confirm no Discord API call is needed for normal Telinha operation.

## Acceptance criteria

- [ ] OAuth login completes with valid state and rejects a mismatched/expired state.
- [ ] User identity is shown and linked to a separate internal Telinha ID.
- [ ] Guild list is displayed only for the authorizing user and only after consent.
- [ ] A test bot reads only resources in the designated test guild and within its permissions.
- [ ] Unsupported friend/chat-history imports are clearly marked unavailable, not simulated as successful.
- [ ] Admin can preview and explicitly confirm creation of a Telinha-native community.
- [ ] Two Telinha clients can exchange messages through Telinha's own core.
- [ ] Disconnecting Discord does not interrupt Telinha-native chat, voice or streaming.
- [ ] Secrets are absent from Git, frontend bundles, logs and exported diagnostics.
- [ ] Existing main/release branches and production configuration remain unchanged.

## Configuration placeholders

Use a local `.env` (never commit it) or deployment secret store:

```dotenv
DISCORD_CLIENT_ID=
DISCORD_CLIENT_SECRET=
DISCORD_REDIRECT_URI=http://localhost:4000/auth/discord/callback
DISCORD_BOT_TOKEN=
```

`DISCORD_BOT_TOKEN` is optional until the authorized test-guild phase. Add `.env` to ignore rules if it is not already ignored. Do not add real values to this document.

## Important product/API constraints

- OAuth `identify` and `guilds` are not a general export API.
- Access to relationship/friends data is a restricted capability associated with Discord's Social SDK / application eligibility; it must be validated with the actual application before promising import.
- A bot can access only guild resources where it is installed and authorized, with permissions and intents as applicable.
- There is no supported general endpoint to export every DM and every server message belonging to a user.
- Preserve Discord's terms, API rate limits, data minimization, consent and deletion requirements. The POC must not use self-bots or user-account automation.

## Current status

- [x] Experimental branch created from `main`.
- [ ] OAuth application credentials configured by project owner.
- [x] Server-side OAuth identity + guild preview routes implemented (needs Discord app credentials and runtime test).
- [ ] Test bot installed in disposable guild.
- [ ] Native Telinha community/chat integration implemented.
- [ ] Independence test passed.
