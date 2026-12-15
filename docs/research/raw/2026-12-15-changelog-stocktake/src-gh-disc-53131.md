# #53131 Restoring Supabase Auth users into a new project: what comes back and what doesn't
https://github.com/orgs/supabase/discussions/53131 2026-11-08T18:28:51Z

If you keep your own backups of a Supabase project, sooner or later the question is whether your users can still sign in after a restore. We've spent a while on this while building restores into a fresh project, and the answer is "mostly, with a list of exceptions". Writing the list down here, since I couldn't find it in one place.

## What has to be in the backup

A `pg_dump` of `public` doesn't include your users. They live in two tables in the `auth` schema:

- `auth.users`: one row per user, including the email, phone, metadata and the bcrypt hash of the password
- `auth.identities`: one row per sign-in method (email, Google, GitHub and so on), linked to the user

Copy both and your users exist in the new project. The `postgres` role can usually read them, so something like this works while the old project is still up (Session pooler strings for both projects, passwords typed at hidden prompts):

```bash
read -rs OLD_PW; read -rs NEW_PW
PGPASSWORD="$OLD_PW" pg_dump --data-only --table=auth.users --table=auth.identities \
  "postgresql://postgres.<old-ref>@<old-pooler-host>:5432/postgres" |
  PGPASSWORD="$NEW_PW" psql -v ON_ERROR_STOP=1 \
  "postgresql://postgres.<new-ref>@<new-pooler-host>:5432/postgres"
unset OLD_PW NEW_PW
```

Do this before you restore `public`. If you have a `profiles` table whose `id` references `auth.users(id)`, restoring it into a project with an empty `auth.users` fails on that foreign key.

## What comes back

- **Email and password sign-in.** The password hash is in `auth.users`, so users sign in with their old password.
- **OAuth sign-in**, as long as the new project uses the same OAuth app (same client ID) for each provider. The identity rows link each Google or GitHub account to the same user ID, so a returning user lands on their existing account instead of a new one.
- **User IDs.** They're copied as they are, so every foreign key in your own tables still points at the right user.
- **User metadata**, both `raw_user_meta_data` and `raw_app_meta_data`, including any roles you keep in app metadata.

## What doesn't

- **Sessions.** The new project signs tokens with its own keys, and sessions and refresh tokens aren't in those two tables anyway. Everyone signs in again.
- **Pending links and codes.** Password-reset, email-confirmation and email-change links sent before the backup belong to the old project. Clear the token columns rather than leave half-finished flows lying around.
- **MFA.** Factors live in `auth.mfa_factors`, which the copy above leaves out. Users who had MFA sign in with one factor until they enroll again. Copying that table as well might work, but I haven't checked whether the old factors still verify in a new project, so plan for users enrolling again.
- **Everything configured in the dashboard**: providers and their client secrets, redirect URLs, the site URL, SMTP and email templates, rate limits. None of it is in the database.
- **Triggers on `auth.users`**, such as the usual `handle_new_user` that inserts a `profiles` row on sign-up. They belong to an `auth` table, so a dump of `public` doesn't have them. Recreate them, then sign up a test user in the new project and check that the profile row appears.
- **Vault secrets.** They're encrypted with a key that belongs to the old project.

## A quick check afterwards

After a restore, compare `select count(*) from auth.users` and `from auth.identities` with the old project, sign in once with a password account and once with an OAuth account, and sign up a new user to see the triggers fire. Do this before you point your app at the new project.

I work on BackupDrill, and its open-source CLI ([backupdrill/cli](https://github.com/backupdrill/cli), MIT) backs up `auth.users` and `auth.identities` next to the database dump when the database role can read both tables, and restores them in the same transaction as the rest of the data. Nothing above needs it, though; plain `pg_dump` and `psql` do the job.

Has anyone moved Auth users between projects and hit something that isn't on this list? I'm curious about phone sign-in and SAML users in particular.

