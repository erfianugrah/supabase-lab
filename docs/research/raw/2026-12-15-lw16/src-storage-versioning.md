Supabase Storage: Versioning

Skip to content

- 
- 
- 
- 
- 
- 

- 

- 

- 

Sign inStart your project

Dashboard

Blog / product

# Supabase Storage: Versioning

7 Dec 2026
·
6 minute read

Evan CummackCore Product Lead

Tyler HilleryStorage Engineer

Supabase Storage now has an undo.

When a file in your bucket is deleted or overwritten by mistake, you want it back. The mistake can come from you, from a script, or from an agent working for you.

Until now, a delete or an overwrite in Supabase Storage was final. Database backups hold the list of your files but not the files themselves, so they can't restore one. To guard against that, some teams downloaded copies of their files. Others built their own version tracking, with renamed paths and a mapping table in Postgres. You shouldn't have to do either.

Supabase Storage: Versioning is that undo. You turn it on for a bucket, and Storage keeps the earlier version of a file that gets deleted or overwritten. You see every version of a file in the dashboard and restore one yourself, or do the same with `supabase-js`. Your upload, download, and delete calls stay the same.

## What versioning does

Versioning is a setting on a bucket. With the setting on:

- Overwrite a file: Storage keeps the earlier version, and your app reads the new one.

- Delete a file: Storage hides the file. Your app gets "not found," and you restore the file from the dashboard or with supabase-js.

## How it works

The four steps below follow one mistake. With versioning on, a migration script overwrites a user's profile photo, and you restore the earlier photo. See the versioning docs.

### 1. Turn on versioning for a bucket

In the dashboard, open Storage, edit a bucket, and turn on Object versioning.

With supabase-js, set `versioningStatus` on the bucket:

`

_10
// Turn on versioning for a bucket
_10
await supabase.storage
_10
  .updateBucket('avatars', {
_10
    public: false,
_10
    versioningStatus: 'ENABLED',
_10
  })
`

`updateBucket` requires `public`, so pass the bucket's current value.

### 2. Upload and delete as you do today

When you upload to an existing path with `upsert: true`, Storage keeps the earlier version. When you call `remove`, Storage hides the file and keeps every version.

`

_13
// overwrite
_13
await supabase.storage
_13
  .from('avatars')
_13
  .upload(
_13
    'sidney/profile.png',
_13
    newFile,
_13
    { upsert: true }
_13
  )
_13

_13
// remove
_13
await supabase.storage
_13
  .from('avatars')
_13
  .remove(['sidney/profile.png'])
`

### 3. List the versions of a file

`

_10
const { data, error } =
_10
  await supabase.storage
_10
  .from('avatars')
_10
  .listV2({
_10
    prefix: 'sidney/profile.png',
_10
    exactMatch: true,
_10
    noncurrentVersions: 'include',
_10
    deleteMarkers: 'include',
_10
  })
`

Each entry has a `version` field, which holds the version ID. `noncurrentVersions` returns earlier versions, and `deleteMarkers` returns the marker a delete leaves behind. In the dashboard, the file preview panel shows the same history under Versions.

### 4. Restore the earlier version

To restore a version, move the file onto the same path and pass the version ID as `sourceVersionId`:

`

_13
// restore a specific version
_13
// works the same for
_13
// a deleted file
_13
await supabase.storage
_13
  .from('avatars')
_13
  .move(
_13
    'sidney/profile.png',
_13
    'sidney/profile.png',
_13
    {
_13
      sourceVersionId:
_13
        'eaa8bdb5-2e00-4767-b5a9-d2502efe2196',
_13
    }
_13
  )
`

The restored file becomes the current version and gets a new version ID. Storage deletes the version you restored from, so list the versions again for the new ID. The same call brings back a deleted file. In the dashboard, open the menu on a version and choose "Restore as current."

## How long earlier versions stay

Versioning has no price of its own. Earlier versions count toward your storage size, so a bucket with versioning on can use more storage and raise your bill. Without a rule, every earlier version stays in the bucket.

A lifecycle policy holds the rules for how long earlier versions stay. A rule sets a number of days, and a rule can also keep a set number of the most recent earlier versions whatever their age. Set a rule in the bucket's settings or with supabase-js:

`

_15
const { data, error } =
_15
  await supabase.storage
_15
  .updateBucketLifecycle('avatars', {
_15
    rules: [
_15
      {
_15
        id: 'expire-history',
_15
        status: 'Enabled',
_15
        filter: {},
_15
        noncurrentVersionExpiration: {
_15
          noncurrentDays: 30,
_15
          newerNoncurrentVersions: 2,
_15
        },
_15
      },
_15
    ],
_15
  })
`

This rule keeps the two most recent earlier versions of each file. Storage deletes the others for good 30 days after they stop being the current version.

Read the lifecycle policy docs for every rule option.

## Limits

- Versioning is in public alpha. While versioning is in alpha, keep your own copy of any file you can't afford to lose.

- You can pause versioning on a bucket, but you can never turn versioning off.

- Emptying a bucket deletes every version for good.

- A user who can read a file can also read its earlier versions. The object versioning docs show how to limit reads to the current version.

- On self-hosted Supabase, versioning is off by default, and the dashboard doesn't support versioning there yet.

The object versioning docs list the other limits.

## Getting started

- Pick one bucket and turn on Object versioning in the bucket's settings. Then overwrite a test file and restore the earlier version from the file preview panel.

- Check out the complete docs.

- To follow along in code, update supabase-js to 2.116.0 or later.

Dec 7 — 11
- 
Day 1Mon 7 Dec
- Supabase Storage: Versioning(this post)
- 
Day 2Tue 8 Dec
- Scoped access for Supabase MCP
- 
Day 3Wed 9 Dec
- Secure database access for Trusted Partners
- 
Day 4Thu 10 Dec
- Supabase CLI v3 with agentic debugging
- Connected Logs
- 
Day 5Fri 11 Dec
- Official Supabase SDKs for Flutter, Swift, Python, Kotlin, Go, and Terraform
- Realtime Replay is now generally available

Get your own Launch Week 16 card.Make your card

## AI tools
Ask ChatGPTAsk ClaudeCopy as MarkdownPrefer on Google

Previous post

#### Scoped access for Supabase MCP
8 December 2026

Next post

#### Post-quantum cryptography and your Supabase project: what to do, and what not to do
4 December 2026

storage

On this page

What versioning doesHow it worksHow long earlier versions stayLimitsGetting started

## AI tools
Ask ChatGPTAsk ClaudeCopy as MarkdownPrefer on Google

## Build in a weekend, scale to millions
Start your projectRequest a demo

## 

- 
- 
- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

