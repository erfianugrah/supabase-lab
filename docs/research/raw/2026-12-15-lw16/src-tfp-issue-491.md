supabase_settings.network drifts for empty and mixed IPv4/IPv6 restrictions
2026-12-10T13:04:48Z
# supabase_settings.network drifts for empty and mixed IPv4/IPv6 restrictions

## Summary

The `supabase_settings.network` attribute repeatedly reports state drift after apply and refresh in two scenarios:

1. **Empty `restrictions` list (`[]`) becomes `null` in Terraform state.**
2. **Mixed IPv4/IPv6 `restrictions` are reordered during refresh.**

Both cases cause unnecessary Terraform plan updates even when the effective network restrictions have not changed.

## Reproduction

> **Note:** The CIDRs below are illustrative documentation ranges. Replace them with public CIDRs accepted by your Supabase project when testing.

### Case 1: Empty `restrictions` list becomes `null`

**Configuration:**

```hcl
resource "supabase_settings" "example" {
  project_ref = var.project_ref

  network = jsonencode({
    restrictions = []
  })
}
```

**Expected behavior:**

The `network` attribute should retain the empty list:

```json
{
  "restrictions": []
}
```

Subsequent Terraform plans and refreshes should not report any changes.

**Actual behavior:**

During refresh, the provider reads the network configuration and serializes the empty restrictions list as `null`:

```json
{
  "restrictions": null
}
```

This causes repeated `[]` versus `null` drift on subsequent Terraform plans.

### Case 2: Mixed IPv4/IPv6 restrictions are reordered

**Configuration:**

```hcl
resource "supabase_settings" "example" {
  project_ref = var.project_ref

  network = jsonencode({
    restrictions = [
      "2001:db8::/48",
      "203.0.113.1/32",
    ]
  })
}
```

**Expected behavior:**

The provider should not report drift when the configured and remotely applied CIDR restrictions represent the same set of values.

**Actual behavior:**

During refresh, the provider reconstructs the `restrictions` list by appending IPv4 CIDRs first, followed by IPv6 CIDRs:

```json
{
  "restrictions": [
    "203.0.113.1/32",
    "2001:db8::/48"
  ]
}
```

Although the effective set of CIDRs remains unchanged, Terraform detects the array ordering difference and plans an unnecessary update on subsequent runs.

## Root Cause

The issue appears to originate from the network configuration handling in `internal/provider/settings_resource.go`.

### 1. Nil slice serialization in `readNetworkConfig`

The `NetworkConfig` variable is initialized with a nil `Restrictions` slice:

```go
var network NetworkConfig
```

When both `DbAllowedCidrs` and `DbAllowedCidrsV6` are nil or empty, `Restrictions` remains nil.

`pickConfig` assigns this nil slice directly into the target map, bypassing the struct's `omitempty` behavior. Consequently, `json.Marshal` serializes the value as `null` instead of `[]`.

A similar issue may occur during import because `copyConfig` also places the nil slice into the configuration map.

### 2. Loss of ordering across separate API lists

The `updateNetworkConfig` function separates the configured restrictions into two API fields:

- `DbAllowedCidrs` for IPv4 addresses.
- `DbAllowedCidrsV6` for IPv6 addresses.

During refresh, `readNetworkConfig` reconstructs the restrictions by appending IPv4 entries first and IPv6 entries afterward.

This loses the original ordering, including cases where IPv6 entries appear before IPv4 entries or where the API returns entries in a different order within each address family.

As a result, Terraform detects unnecessary changes even when the effective restrictions have not changed.

## Proposed Fix

### 1. Preserve empty restrictions as an empty list

Initialize `Restrictions` as a non-nil empty slice:

```go
network := NetworkConfig{
    Restrictions: []string{},
}
```

This should ensure that empty restrictions are consistently serialized as `[]` rather than `null`.

The same behavior should be maintained across refresh, configuration copying, and import.

### 2. Define consistent ordering semantics

There are two possible approaches to handling restriction ordering:

**Option A: Preserve the previous/configured order**

- Preserve the prior or configured restrictions order when the API returns the same set of CIDRs.
- Fall back to the API response when restrictions change out-of-band.
- Use API ordering when there is no prior state, such as during import.

**Option B: Use canonical ordering**

- Normalize restrictions into a deterministic order during both read and write operations.
- Ensure that the same CIDR set always produces the same serialized representation, regardless of the original ordering.

I would appreciate guidance from maintainers on which approach better aligns with the provider's existing design and Terraform state management conventions.

## Proposed Tests

I would like to add unit tests following the repository's existing testing conventions to cover:

- Empty restrictions (`[]`).
- Mixed IPv4/IPv6 restrictions.
- IPv4-only restrictions.
- IPv6-only restrictions.
- Out-of-band changes to network restrictions.
- Network configuration read/write round trips.
- Import behavior with empty and mixed restrictions.

These tests should verify that repeated refresh and plan operations do not introduce unnecessary state drift.

## Questions for Maintainers

1. Should network restrictions be treated as an unordered set or should their original ordering be preserved?
2. If canonical ordering is preferred, is there an existing convention in the provider that should be followed?
3. Are there any additional edge cases or compatibility considerations I should account for before implementing this fix?

I'd be happy to work on this issue and submit a PR once we align on the preferred ordering semantics.

Thank you!
