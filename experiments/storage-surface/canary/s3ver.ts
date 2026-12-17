/**
 * One S3 versioning-related call per invocation, on the AWS SDK for JavaScript
 * v3 (SS21). Reads `{cfg, op}` from stdin, prints one JSON document.
 *
 *   echo '{"cfg":{...},"op":{"cmd":"GetBucketVersioning","bucket":"b"}}' | bun canary/s3ver.ts
 *
 * Same session-token credentials as s3op.ts (access key id = project ref,
 * secret = anon key, session token = service JWT). The module lives outside
 * the registry so the AWS SDK stays a dependency of this experiment only.
 */
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  GetBucketVersioningCommand,
  PutBucketVersioningCommand,
} from "@aws-sdk/client-s3";

interface Cfg {
  endpoint: string;
  ref: string;
  anon: string;
  token: string;
  region: string;
}
interface Op {
  cmd: string;
  bucket: string;
  key?: string;
  versionId?: string;
  body?: string;
  prefix?: string;
  /** CopyObject source `bucket/key` with an optional `?versionId=`. */
  copySource?: string;
  status?: "Enabled" | "Suspended";
  /** DeleteObjects entries. */
  objects?: Array<{ Key: string; VersionId?: string }>;
  /** multipart: one part of this body, then complete. */
  multipartBody?: string;
}

const { cfg, op } = JSON.parse(await Bun.stdin.text()) as { cfg: Cfg; op: Op };
const c = new S3Client({
  forcePathStyle: true,
  region: cfg.region,
  endpoint: cfg.endpoint,
  credentials: { accessKeyId: cfg.ref, secretAccessKey: cfg.anon, sessionToken: cfg.token },
  maxAttempts: 1,
});

const t0 = performance.now();
try {
  let r: any;
  const extra: Record<string, unknown> = {};
  switch (op.cmd) {
    case "PutObject":
      r = await c.send(new PutObjectCommand({ Bucket: op.bucket, Key: op.key!, Body: op.body ?? "", ContentType: "application/octet-stream" }));
      break;
    case "GetObject": {
      r = await c.send(new GetObjectCommand({ Bucket: op.bucket, Key: op.key!, VersionId: op.versionId }));
      const b = new Uint8Array(await r.Body.transformToByteArray());
      extra.bytes = b.length;
      extra.first = String.fromCharCode(b[0] ?? 32);
      break;
    }
    case "HeadObject":
      r = await c.send(new HeadObjectCommand({ Bucket: op.bucket, Key: op.key!, VersionId: op.versionId }));
      extra.contentLength = r.ContentLength;
      break;
    case "DeleteObject":
      r = await c.send(new DeleteObjectCommand({ Bucket: op.bucket, Key: op.key!, VersionId: op.versionId }));
      break;
    case "DeleteObjects":
      r = await c.send(new DeleteObjectsCommand({ Bucket: op.bucket, Delete: { Objects: op.objects ?? [], Quiet: false } }));
      extra.deleted = (r.Deleted ?? []).map((d: any) => ({ Key: d.Key, VersionId: d.VersionId, DeleteMarker: d.DeleteMarker, DeleteMarkerVersionId: d.DeleteMarkerVersionId }));
      extra.errors = (r.Errors ?? []).map((e: any) => ({ Key: e.Key, Code: e.Code, Message: e.Message }));
      break;
    case "ListObjectsV2":
      r = await c.send(new ListObjectsV2Command({ Bucket: op.bucket, Prefix: op.prefix }));
      extra.keys = (r.Contents ?? []).map((o: any) => o.Key);
      break;
    case "ListObjectVersions":
      r = await c.send(new ListObjectVersionsCommand({ Bucket: op.bucket, Prefix: op.prefix }));
      extra.versions = (r.Versions ?? []).map((v: any) => ({ Key: v.Key, VersionId: v.VersionId, IsLatest: v.IsLatest, Size: v.Size }));
      extra.deleteMarkers = (r.DeleteMarkers ?? []).map((v: any) => ({ Key: v.Key, VersionId: v.VersionId, IsLatest: v.IsLatest }));
      break;
    case "GetBucketVersioning":
      r = await c.send(new GetBucketVersioningCommand({ Bucket: op.bucket }));
      extra.Status = r.Status ?? null;
      extra.MFADelete = r.MFADelete ?? null;
      break;
    case "PutBucketVersioning":
      r = await c.send(new PutBucketVersioningCommand({ Bucket: op.bucket, VersioningConfiguration: { Status: op.status ?? "Enabled" } }));
      break;
    case "CopyObject":
      r = await c.send(new CopyObjectCommand({ Bucket: op.bucket, Key: op.key!, CopySource: op.copySource! }));
      extra.copySourceVersionId = r.CopySourceVersionId;
      break;
    case "Multipart": {
      const cr = await c.send(new CreateMultipartUploadCommand({ Bucket: op.bucket, Key: op.key!, ContentType: "application/octet-stream" }));
      const up = await c.send(new UploadPartCommand({ Bucket: op.bucket, Key: op.key!, UploadId: cr.UploadId!, PartNumber: 1, Body: op.multipartBody ?? "" }));
      r = await c.send(new CompleteMultipartUploadCommand({ Bucket: op.bucket, Key: op.key!, UploadId: cr.UploadId!, MultipartUpload: { Parts: [{ ETag: up.ETag, PartNumber: 1 }] } }));
      break;
    }
    default:
      throw new Error(`unknown cmd ${op.cmd}`);
  }
  console.log(
    JSON.stringify({
      cmd: op.cmd,
      ok: true,
      status: r.$metadata?.httpStatusCode ?? 0,
      versionId: r.VersionId ?? null,
      deleteMarker: r.DeleteMarker ?? null,
      etag: r.ETag ?? null,
      ms: Math.round(performance.now() - t0),
      ...extra,
    }),
  );
} catch (e: any) {
  console.log(
    JSON.stringify({
      cmd: op.cmd,
      ok: false,
      status: e?.$metadata?.httpStatusCode ?? 0,
      code: e?.Code ?? e?.name ?? "",
      message: String(e?.message ?? e).slice(0, 300),
      ms: Math.round(performance.now() - t0),
    }),
  );
}
