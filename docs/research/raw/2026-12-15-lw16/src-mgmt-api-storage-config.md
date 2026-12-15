# Management API: storage config schema (fetched 2026-12-15 from https://api.supabase.com/api/v1-json via curl, jq excerpts)

## paths matching storage|realtime
/v1/projects/{ref}/config/realtime
/v1/projects/{ref}/config/realtime/shutdown
/v1/projects/{ref}/config/storage
/v1/projects/{ref}/storage/buckets

## StorageConfigResponse_Output.properties.capabilities.properties
{
  "list_v2": {
    "type": "boolean"
  },
  "iceberg_catalog": {
    "type": "boolean"
  },
  "object_versioning": {
    "type": "boolean"
  }
}

## UpdateStorageConfigBody.properties.features.properties keys
["icebergCatalog","imageTransformation","purgeCache","s3Protocol","vectorBuckets"]

## UpdateRealtimeConfigBody.properties keys
["connection_pool","max_bytes_per_second","max_channels_per_client","max_concurrent_users","max_events_per_second","max_joins_per_second","max_payload_size_in_kb","max_presence_events_per_second","postgres_changes_pool","presence_enabled","private_only","suspend"]
