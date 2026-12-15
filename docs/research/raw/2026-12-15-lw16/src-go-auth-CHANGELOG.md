# Changelog

All notable changes to this module will be documented in this file.

This module is one of a number of modules defined in a multi-module repository.
Refer to [GitHub `../DEVELOPMENT.md`](https://github.com/supabase/supabase-go/blob/main/DEVELOPMENT.md#changelogs) for further details on structure and format, and to [GitHub `../CHANGELOG.md`](https://github.com/supabase/supabase-go/blob/main/CHANGELOG.md) for sibling modules.

## `v0.1.0-alpha.8` (2026-12-09)

### Changed

`Client.GetClaims` now verifies a token signed with an ES384 or ES512 key locally, where before it deferred such a token to the Auth server. This follows the [cross-SDK claims verification spec](https://github.com/supabase/sdk/blob/03bcbe8025a80e56dddbd7f6ccfb49444d1e29e5/packages/capability-matrix/specs/auth/session/get_claims.md) for the `auth.session.get_claims` capability, which now covers both algorithms.

### Fixed

Aligns our implementation of `Client.GetClaims` with the [cross-SDK claims verification spec](https://github.com/supabase/sdk/blob/03bcbe8025a80e56dddbd7f6ccfb49444d1e29e5/packages/capability-matrix/specs/auth/session/get_claims.md) for the `auth.session.get_claims` capability, which now has the `nbf` claim checked only on a token verified locally, with 60 seconds allowed for clock skew:

- a locally verified token whose `nbf` claim is up to 60 seconds in the future now passes, where before it failed with `ErrNotYetValidJWT`
- a token deferred to the Auth server whose `nbf` claim is in the future now gets the server's answer, where before it failed with `ErrNotYetValidJWT` before any request was sent
- a token whose `nbf` claim is in the future and whose signature fails local verification now fails with `ErrInvalidSignature`, where before it failed with `ErrNotYetValidJWT`

## `v0.1.0-alpha.7` (2026-12-02)

### Changed

- Upgrades `core` from `v0.1.0-alpha.5` to `v0.1.0-alpha.6`.

## `v0.1.0-alpha.6` (2026-11-27)

### Added

A sentinel for a token that is not valid yet, so that failure can be told apart from the others `Client.GetClaims` now returns `ErrNotYetValidJWT`.

### Changed

Password sign-in now takes a method per identifier, aligning with the sign-up and one-time code sign-in signatures:

- `Client.SignInWithPasswordByEmail` and `Client.SignInWithPasswordByPhone` (were `Client.SignInWithPassword` with `PasswordCredentials`)

### Fixed

Aligns our implementation of `Client.GetClaims` with the [cross-SDK claims verification spec](https://github.com/supabase/sdk/blob/16c8713d21a14625dfeac6c7afa558399a646be4/packages/capability-matrix/specs/auth/session/get_claims.md) for the `auth.session.get_claims` capability:

- a token whose `nbf` claim is in the future now fails with `ErrNotYetValidJWT` before any request is sent, where before one verified locally was accepted
- a token whose header names an algorithm other than its signing key's now fails with `ErrInvalidSignature`, where before the key's algorithm verified it
- a token signed with a key this client cannot verify with, such as an Ed448 key, now defers to the Auth server, where before it failed with `ErrInvalidSignature`
- `Ed25519` and `Ed448` now count as `EdDSA`, in a token's header and in a signing key's `alg`
- a JWK Set response without a `keys` array now fails the call, where before it was taken as a set with no keys
- a refetch of the JWK Set forced by an unknown key id now backs off after failing too, deferring such tokens to the Auth server meanwhile, where before each one retried the download
- a key id missing from a first download of the JWK Set, or one after ten minutes, now forces a refetch before the backoff starts, where before it started the backoff

While a download of the JWK Set is in flight, `Client.GetClaims` now:

- verifies a token whose signing key is cached without waiting for the download, where before it waited for it to finish
- shares that download with every call that needs it, its failure included, where before each call that waited on a failed download repeated it in turn
- returns its context's error once its context ends while it waits for that download, where before its context had no effect on the wait

## `v0.1.0-alpha.5` (2026-11-16)

### Added

Sign-up and one-time code sign-in, by email address or phone number:

- `Client.SignUpByEmail` and `Client.SignUpByPhone`
- `Client.SignInWithOTPByEmail` and `Client.SignInWithOTPByPhone`
- `Client.VerifyOTPByEmail`, `Client.VerifyOTPByPhone` and `Client.VerifyOTPByTokenHash`

Self-service profile updates:

- `Client.UpdateUser` and `Session.UpdateUser`

## `v0.1.0-alpha.4` (2026-11-09)

### Added

Background refresh and session events:

- `Session.AutoRefresh`, a blocking loop that renews the access token ahead of expiry until its context is canceled
- `Session.AddEventListener`, with `SessionEvent` and its `SessionEventName` constants `SessionEventInitialSession`, `SessionEventTokenRefreshed` and `SessionEventSignedOut`
- `SignOutReason`, carried by `SessionEventSignedOut`, with `SignOutReasonUserInitiated` and `SignOutReasonSessionExpired`

Sentinels for a session store that could not save or clear a session, so each failure can be told apart from the others a call returns:

- `ErrSessionNotSaved`
- `ErrSessionNotCleared`

### Fixed

Aligns our implementation of `Session` refresh with the [cross-SDK refresh spec](https://github.com/supabase/sdk/blob/514799681e4303147b7a86fafaba71c67e2ef785/packages/capability-matrix/specs/auth/session/refresh_session.md):

- `Session.Refresh` and `Session.AccessToken` retry a refresh the server did not judge
- a refresh the server rejects ends the session once thirty seconds or less of its access token remain, with `ErrSessionExpired`
- a rejected refresh token is not sent again

A session store that cannot be cleared when the session expires is reported, where before the failure reached no caller:

- `Session.AccessToken`, `Session.Refresh` and `Client.SessionFromStore` return the failed `SessionStore.Delete` wrapped with `ErrSessionNotCleared` and joined with `ErrSessionExpired`

A `SessionStore` whose `Save` can fail:
A `Save` that fails after a refresh is now returned, wrapped with `ErrSessionNotSaved`, by every call that refreshes. Before, only `Session.Refresh` returned it. The other calls carried on as if the save had succeeded, leaving the store holding a refresh token the server had already replaced, so the next run's restore could lose the session. The session keeps working either way, and `Session.Persist` retries the write. Code that treats every error from these calls as fatal will now see this one:

- `Session.AccessToken` returns it with no token
- `Session.SignOut` with `signout.WithOthersScope` returns it with nothing sent, and a bare `Session.SignOut` returns it alongside a failed revocation
- `Client.SessionFromStore` returns it alongside the restored session, which is not nil
- `Session.Refresh` and `Session.Persist` return it where they returned the store's error wrapped

A response body that cannot be closed fails the call as a transport error, as one that cannot be read does, where before the failure was ignored:

- every operation of `Client`, `Admin` and `Session` that sends a request

`Admin`'s `GetCustomProvider`, `UpdateCustomProvider` and `DeleteCustomProvider`:
Passing `.` or `..` as a custom provider identifier now fails with the server's error. Before, path cleaning dropped the identifier from the request, meaning that `Admin.GetCustomProvider(ctx, ".")` fetched the provider list instead and returned an empty provider with no error. Every other case failed with an error about the wrong endpoint. Real identifiers carry the `custom:` prefix and are unaffected.

## `v0.1.0-alpha.3` (2026-11-05)

### Added

A per-user session, `Session`, with password sign-in:

- `Client.SignInWithPassword`
- `Client.SessionFromTokens`
- `Client.SessionFromStore`
- `Session` with `AccessToken`, `RefreshToken`, `User`, `Refresh`, `SignOut` and `Persist`
- `SessionStore`, the interface a program implements to keep a session between runs
- sentinel errors `ErrSignedOut`, `ErrSessionExpired`, `ErrNoStoredSession`, `ErrMissingRefreshToken` and `ErrMissingStore`

### Changed

Call-scoped functional options moved from the package root into per-family packages, each owning its `Option` type and constructors:

- `auth/userinvite` serves `Admin.InviteUser` (was `InviteUserOption` with `WithUserMetadata` and `WithRedirectTo`)
- `auth/signout` serves `Admin.SignOut` (was `SignOutOption` with `WithLocalScope` and `WithOthersScope`)
- `auth/userdelete` serves `Admin.DeleteUser` (was `DeleteUserOption` with `WithSoftDelete`)
- `auth/mfafactor` serves `Admin.UpdateMFAFactor` (was `MFAFactorOption` with `WithFriendlyName` and `WithPhone`)
- `auth/customprovider` serves the custom provider calls: update options as `Option` (was `CustomProviderOption` with its eighteen constructors), listing filters as `ListOption` (was `ListCustomProvidersOption` with `WithOIDCOnly` and `WithOAuth2Only`) and the creation builder as `New`, `Builder`, `OIDCDefinition`, `OAuth2Definition` and `Definition` (were `NewCustomProvider`, `CustomProviderBuilder`, `OIDCProviderDefinition`, `OAuth2ProviderDefinition` and `CustomProviderDefinition`)

Every operation now returns exactly one result value plus `error`, the result type named `<Operation>Result`, so future response data arrives as new accessors rather than as changed signatures:

- `GetClaims` folds its four-value tuple into `*GetClaimsResult`, carrying `Claims()`, `Header()` and `Signature()`
- `Client.GetUser` and `Admin.GetUser` answer `*GetUserResult` (were `*User`)
- `CreateUser`, `UpdateUser` and `InviteUser` answer `*CreateUserResult`, `*UpdateUserResult` and `*InviteUserResult` (were `*User`)
- `UserPage` is renamed `ListUsersResult` and `GeneratedLink` is renamed `GenerateLinkResult`, their accessors unchanged
- `ListMFAFactors` answers `*ListMFAFactorsResult` (was `[]Factor`) and `UpdateMFAFactor` answers `*UpdateMFAFactorResult` (was `*Factor`)
- the custom provider operations answer `*CreateCustomProviderResult`, `*GetCustomProviderResult`, `*ListCustomProvidersResult` and `*UpdateCustomProviderResult` (were `*CustomProvider` and `[]CustomProvider`)
- the bodiless operations `DeleteUser`, `SignOut`, `DeleteMFAFactor` and `DeleteCustomProvider` answer empty results that carry nothing, allowing for future population if the protocol changes to provide result detail (were bare `error`)

Every request states Auth API version `2024-01-01`, placing `Error` under that version's [error contract](https://github.com/supabase/auth/pull/1377):

- a failure raised by a database trigger reports the server's generic message with code `unexpected_failure` (was the trigger's own text as the raw JSON body in `Error.Message`, with `Error.Code` empty)

## `v0.1.0-alpha.2` (2026-10-15)

### Added

Administration surface for the project's users and custom sign-in providers, `Client.Admin`:

- `CreateCustomProvider` (registering a custom OAuth 2.0 or OIDC provider, built with `NewCustomProvider`)
- `CreateUser`
- `DeleteCustomProvider`
- `DeleteMFAFactor`
- `DeleteUser` (including `WithSoftDelete` option)
- `GenerateLink` (minting email action links, built with `NewLinkRequest`)
- `GetCustomProvider`
- `GetUser`
- `InviteUser`
- `ListCustomProviders` (including `WithOIDCOnly` and `WithOAuth2Only` options)
- `ListMFAFactors`
- `ListUsers` (paginated)
- `SignOut` (revoking a user's sessions, including `WithLocalScope` and `WithOthersScope` options)
- `UpdateCustomProvider` (one functional option per changeable field)
- `UpdateMFAFactor` (including `WithFriendlyName` and `WithPhone` options)
- `UpdateUser`

`User` now presents every field the server serves, adding `ConfirmationSentAt`, `EmailChangeSentAt`, `InvitedAt`, `NewEmail`, `NewPhone`, `PhoneChangeSentAt`, `ReauthenticationSentAt` and `RecoverySentAt`, and `Identity` likewise adds `Email`. `User` also carries `Factors`, the enrolled MFA factors, each a wire-complete `Factor`.

## `v0.1.0-alpha.1` (2026-10-01)

Auth client for server-side verification of end-user access tokens. `Client.GetClaims` returns a token's verified claims and `Client.GetUser` fetches the user's current profile from the Auth server. See the [package documentation](https://pkg.go.dev/github.com/supabase/supabase-go/auth).
