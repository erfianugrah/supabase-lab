/**
 * The images this experiment runs, pinned by manifest-list digest.
 *
 * PostgREST: public Docker Hub `postgrest/postgrest`, digests resolved on
 * 2026-12-03 with `docker buildx imagetools inspect postgrest/postgrest:<tag>`
 * (manifest list: linux/amd64 and linux/arm64), then pulled by digest. Each
 * image reports its own version with `postgrest --version`, which the modules
 * record next to the digest.
 *
 * Postgres: the `supabase/postgres` 17.11.0.004 build. The local reference is
 * the public.ecr.aws copy because that is the one already on the lab's Docker
 * host; its manifest-list digest equals the one Docker Hub serves for the
 * `supabase/postgres:17.11.0.004` tag on 2026-12-03 (read with `docker buildx
 * imagetools inspect`), so it is the same build. Pulling it again from Docker
 * Hub would cost 1.3 GB on a shared Docker VM.
 *
 * `retriesOn40001` is what the PostgREST source says, not a measurement: the
 * modules measure it and report a deviation. v16.0 is the first release that
 * calls `transactionNoRetry` for the request transaction (release notes of
 * v16.0, PostgREST pull request 4222); every earlier release in this list
 * calls the retrying `transaction` from hasql-transaction.
 *
 * `hasqlTransaction` is the library version embedded in each image's
 * binary (RS00 reads it from the binary: `docker cp` of /bin/postgrest, then
 * the string `hasql-transaction-<version>`). 12.2.12, 13.0.8 and 14.18 carry
 * 1.0.1.4, whose `handleTransactionError` retries SQLSTATE 40001 only; the
 * retry on 40P01 arrived in hasql-transaction 1.1 (its changelog). 16.0 and
 * 16.6 carry 1.2.1. Where the nix overlay of the 14.18 source tree names
 * 1.1.0.1, the shipped binary does not carry it.
 */
export interface VersionSpec {
  /** What `postgrest --version` prints after "PostgREST ". */
  v: string;
  /** Image reference, by manifest-list digest. */
  ref: string;
  /** Source-derived expectation: does the request transaction retry on SQLSTATE 40001? */
  retriesOn40001: boolean;
  /** hasql-transaction version in the image's binary (read in this run by RS00; a deviation is a RS00 failure). */
  hasqlTransaction: string;
}

export const PG_IMAGE =
  "public.ecr.aws/supabase/postgres:17.11.0.004@sha256:b15d862126dd2dac02da524696ccfde2dcce2ceaee0a58973b2727befe492706";
export const PG_TAG = "17.11.0.004";

export const VERSIONS: VersionSpec[] = [
  { v: "12.2.12", ref: "postgrest/postgrest@sha256:5f4ce744539bbba786b4e24dbbd95bdb2a956dcf568c5374995a0ff4a68f5bd2", retriesOn40001: true, hasqlTransaction: "1.0.1.4" },
  { v: "13.0.8", ref: "postgrest/postgrest@sha256:d09618df2b7b9547c80a076c2f4045b326be8d7ac06060d263caefec1334e3c9", retriesOn40001: true, hasqlTransaction: "1.0.1.4" },
  { v: "14.18", ref: "postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf", retriesOn40001: true, hasqlTransaction: "1.0.1.4" },
  { v: "16.0", ref: "postgrest/postgrest@sha256:45674266ef004bc6676f98b12132f1da042de8b5237eff4e7af3c7bf6c510bfb", retriesOn40001: false, hasqlTransaction: "1.2.1" },
  { v: "16.6", ref: "postgrest/postgrest@sha256:5ce030c153500fe90ba157da4da8ba99ab51d3bc7b95e071bd0b544b67a632f7", retriesOn40001: false, hasqlTransaction: "1.2.1" },
];

/** Version the managed platform's API was measured on (data-api-capacity, 2026-10-26). */
export const PLATFORM_VERSION = "14.18";

/** RS_VERSIONS=14.18,16.6 restricts a run; default is every pinned version. */
export function selectVersions(env: string | undefined = process.env.RS_VERSIONS, all: VersionSpec[] = VERSIONS): VersionSpec[] {
  if (!env) return all;
  const want = env.split(",").map((s) => s.trim()).filter(Boolean);
  return all.filter((x) => want.includes(x.v));
}
