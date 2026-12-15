# @supabase/storage-js 2.116.0 source excerpts (npm pack, read 2026-12-15; route and signature lines only)

packages/StorageBucketApi.ts:232:          versioning_status: options.versioningStatus,
packages/StorageBucketApi.ts:311:          versioning_status: options.versioningStatus,
packages/StorageBucketApi.ts:414:   * Fails with `NoSuchLifecycleConfiguration` when the bucket has no policy.
packages/StorageBucketApi.ts:418:   * Standard buckets only. Returns `FeatureNotEnabled` if lifecycle is off
packages/StorageBucketApi.ts:470:      return await get(this.fetch, this.bucketLifecycleUrl(id), { headers: this.headers })
packages/StorageBucketApi.ts:486:   * Standard buckets only. Returns `FeatureNotEnabled` if lifecycle is off
packages/StorageBucketApi.ts:534:      return await put(this.fetch, this.bucketLifecycleUrl(id), configuration, {
packages/StorageBucketApi.ts:544:   * Standard buckets only. Returns `FeatureNotEnabled` if lifecycle is off
packages/StorageBucketApi.ts:586:      return await remove(this.fetch, this.bucketLifecycleUrl(id), {}, { headers: this.headers })
packages/StorageBucketApi.ts:657:  private bucketLifecycleUrl(id: string): string {
lib/types.ts:89:  versioning_status?: VersioningStatus
lib/types.ts:278:  sourceVersionId?: string
packages/StorageFileApi.ts:557:        `${this.url}/object/move`,
packages/StorageFileApi.ts:563:          sourceVersionId: options?.sourceVersionId,
packages/StorageFileApi.ts:622:        `${this.url}/object/copy`,
packages/StorageFileApi.ts:628:          sourceVersionId: options?.sourceVersionId,
packages/StorageFileApi.ts:661:   *     "signedUrl": "https://example.supabase.co/storage/v1/object/sign/avatars/folder/avatar1.png?token=<TOKEN>"
packages/StorageFileApi.ts:725:        `${this.url}/object/sign/${_path}`,
packages/StorageFileApi.ts:776:   *       "signedURL": "/object/sign/avatars/folder/avatar1.png?token=<TOKEN>",
packages/StorageFileApi.ts:777:   *       "signedUrl": "https://example.supabase.co/storage/v1/object/sign/avatars/folder/avatar1.png?token=<TOKEN>"
packages/StorageFileApi.ts:782:   *       "signedURL": "/object/sign/avatars/folder/avatar2.png?token=<TOKEN>",
packages/StorageFileApi.ts:783:   *       "signedUrl": "https://example.supabase.co/storage/v1/object/sign/avatars/folder/avatar2.png?token=<TOKEN>"
packages/StorageFileApi.ts:818:        `${this.url}/object/sign/${this.bucketId}`,
packages/StorageFileApi.ts:982:        `${this.url}/object/info/${_path}${queryString ? `?${queryString}` : ''}`,
packages/StorageFileApi.ts:1198:        { prefixes: paths },
packages/StorageFileApi.ts:1517:        `${this.url}/object/list-v2/${this.bucketId}`,
