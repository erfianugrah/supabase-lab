/**
 * T19's verdict: did the AWS account come off the project only after the last
 * consumer attachment was detached?
 *
 * Pure so the ordering logic is tested without AWS (t19-ordering.test.ts). The
 * module (tests/t19-assoc-delete.ts) samples; this reads the samples.
 *
 * Run 9 (RUNLOG 2026-08-07) found that the platform refuses to remove the AWS
 * account while a VPC endpoint or a Lattice resource association still
 * references the resource configuration, and removes it at once after both are
 * gone. A failed AWS read (`null`) is neither a revocation nor a detach: it is
 * skipped, so a throttled or unauthorised call cannot fake an ordering.
 */
import type { Status } from "../../../harness/src/types";

export interface Sample {
  /** Seconds since the window opened. */
  t: number;
  /** RAM share status as AWS prints it (ACTIVE, DELETED, None, ...); null when the call failed. */
  share: string | null;
  /** States of the lab VPC's Resource endpoints that still exist (see liveAttachments); null when the call failed. */
  endpoints: string[] | null;
  /** Statuses of Lattice service-network resource associations; null when not read. */
  associations: string[] | null;
}

export interface Verdict {
  status: Status;
  detail: string;
  measurements: Record<string, number | string>;
}

/** An endpoint in `deleting` still exists and may still count as an attachment; only `deleted` is gone. */
export function liveAttachments(states: string[]): string[] {
  return states.filter((x) => !/^deleted$/i.test(x));
}

const isActive = (share: string | null): boolean => share !== null && /^active$/i.test(share);

/** true / false when the endpoint read worked, null when it did not. */
function attachedAt(x: Sample): boolean | null {
  if (x.endpoints === null) return null;
  return x.endpoints.length > 0 || (x.associations?.length ?? 0) > 0;
}

const attachmentList = (x: Sample): string => [...(x.endpoints ?? []), ...(x.associations ?? []).map((a) => `assoc:${a}`)].join(",") || "none";

export function orderT19(samples: Sample[]): Verdict {
  const known = samples.filter((x) => x.share !== null);
  const first = known[0];
  if (!first || !isActive(first.share)) {
    return { status: "skip", detail: "no ACTIVE RAM share at the start of the window: nothing to remove", measurements: { samples: known.length } };
  }
  const assocNote = known.some((x) => x.associations === null) ? " (Lattice associations were not read)" : "";

  let revoked: Sample | null = null;
  let sawAttached = false;
  let firstAttachedT = 0;
  let lastAttachedT = 0;
  let detachedT: number | null = null;
  for (const x of known) {
    const a = attachedAt(x);
    if (!isActive(x.share)) {
      revoked = x;
    }
    if (a === true && !revoked) {
      if (!sawAttached) firstAttachedT = x.t;
      sawAttached = true;
      lastAttachedT = x.t;
      detachedT = null;
    } else if (a === false && sawAttached && detachedT === null) {
      detachedT = x.t;
    }
    if (revoked) break;
  }

  const measurements: Record<string, number | string> = {
    samples: known.length,
    share_active_with_attachment_s: sawAttached ? lastAttachedT - firstAttachedT : 0,
    attachments_gone_after_s: detachedT ?? "not observed",
    share_revoked_after_s: revoked ? revoked.t : "not observed",
  };

  if (!revoked) {
    const last = known[known.length - 1]!;
    return detachedT !== null
      ? { status: "info", detail: `attachments gone at ${detachedT}s, but the account was not removed within the window (last sample ${last.t}s)${assocNote}`, measurements }
      : { status: "info", detail: `no removal observed within the window - association left in place${assocNote}`, measurements };
  }

  const at = attachedAt(revoked);
  if (at === null) {
    return { status: "info", detail: `RAM share left ACTIVE at ${revoked.t}s but the attachments could not be read at that sample, so the ordering is not determined`, measurements };
  }
  if (at) {
    return {
      status: "fail",
      detail: `RAM share left ACTIVE at ${revoked.t}s while an attachment was still present (${attachmentList(revoked)}): the detach-before-remove constraint did NOT hold${assocNote}`,
      measurements: { ...measurements, attachments_at_revoke: attachmentList(revoked) },
    };
  }
  if (!sawAttached) {
    return { status: "info", detail: `RAM share left ACTIVE at ${revoked.t}s but no sample with an attachment came before it, so the ordering is not tested${assocNote}`, measurements };
  }
  return {
    status: "pass",
    detail: `RAM share stayed ACTIVE for ${lastAttachedT - firstAttachedT}s with an attachment present; attachments gone at ${detachedT}s; share revoked at ${revoked.t}s - the account came off only after the last attachment was detached${assocNote}`,
    measurements,
  };
}
