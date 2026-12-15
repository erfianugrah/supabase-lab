---
slug: supabase-kt-v4-alpha
published: 2026-12-01
change_type: breaking-change
affected_products:
  - supabase-kt
page: https://supabase.com/changelog/supabase-kt-v4-alpha
---

# Breaking Change: First official release of the Kotlin SDK moves supabase-kt to io.supabase (public alpha)

supabase-kt, the Kotlin Multiplatform client library started and grown by the community, is now an official Supabase SDK maintained by the Supabase SDK team. Thank you to Jan Tennert and every contributor who built it.

v4 is the first release published by Supabase. You can try it today as `4.0.0-alpha-1` on Maven Central. Alpha means we may still adjust details between prereleases. Your feedback shapes the 4.0.0 release: [open an issue on GitHub](https://github.com/supabase/supabase-kt/issues).

## What changed

The Maven group and the package name change. Everything else stays the same.

|                | 3.x                              | 4.0.0 and later |
| -------------- | -------------------------------- | --------------- |
| Maven group ID | `io.github.jan-tennert.supabase` | `io.supabase`   |
| Package name   | `io.github.jan.supabase`         | `io.supabase`   |

- Artifact IDs do not change (`auth-kt`, `postgrest-kt`, `storage-kt`, `realtime-kt`, `functions-kt`, `bom`, and the plugins).
- The public API does not change. Code that compiles against 3.9.0 compiles against 4.0.0 once the imports are updated.
- Sessions and other data stored on users' devices are not affected. Your users stay signed in after you update your app.

## Why we made this change

The new group and package mark supabase-kt as an official Supabase SDK, published from the `supabase` GitHub organization and Maven Central namespace. Moving now, with no API changes, keeps the upgrade to a find-and-replace.

## Who is affected

- Every project on supabase-kt 3.x that upgrades to 4.x.
- Projects that use a plugin or third-party library built on supabase-kt 3.x. Upgrade it to a version built on 4.x at the same time.

## What happens if you take no action

Nothing changes. 3.x stays on Maven Central under the old group, and your build keeps resolving it. Gradle never moves you from `io.github.jan-tennert.supabase` to `io.supabase` on its own. New features and fixes land in 4.x.

## Changes the compiler will not catch

Most of the upgrade shows up as compile errors. These places still use the old name without an error:

- ProGuard and R8 rules, such as `-keep class io.github.jan.supabase.** { *; }`. Release builds can crash when they stop matching.
- `AndroidManifest.xml` overrides of the SDK initializers.
- Opt-in compiler arguments in Gradle files.
- Strings and reflection that use full class names.

## Migration steps

1. Change the Maven group to `io.supabase` in your build files, and move **all** supabase-kt modules **and** plugins to `4.0.0-alpha-1` at the same time:
   `implementation(platform("io.supabase:bom:4.0.0-alpha-1"))`
2. Replace `io.github.jan-tennert.supabase` and `io.github.jan.supabase` with `io.supabase` across your project. The [migration guide](https://github.com/supabase/supabase-kt/blob/master/MIGRATION.md) has a command that does this.
3. Search for `io.github.jan` again and fix the places the compiler does not check (see above).
4. If Gradle reports "Cannot select module because of conflict", a dependency still pulls in a 3.x module. Upgrade that dependency.

## Rollout timeline

| Date | Milestone | User action |
| --- | --- | --- |
| Now | v4 available as `4.0.0-alpha-1` | Optional: try v4 and [send feedback](https://github.com/supabase/supabase-kt/issues) |
| Next weeks | More prereleases if needed | Upgrade to the latest prerelease |
| After the alpha period | 4.0.0 release | Upgrade by following the migration steps |

## Comms timeline

| Date | Channel | Audience |
| --- | --- | --- |
| On merge | Changelog, GitHub Discussions, RSS, #general-changelog | All supabase-kt users |
| December 11, 2026 | Launch Week 16 SDK announcement | All Supabase developers |

Questions or problems with the upgrade? [Open an issue](https://github.com/supabase/supabase-kt/issues) on supabase-kt or contact [Supabase support](https://supabase.com/support).
