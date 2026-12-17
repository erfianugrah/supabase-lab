# TP04: the terraform-edge-functions 24-function shape on provider 1.12.1.
# `make fn-files` writes functions/<slug>/index.ts next to this file in the
# leg's work dir; the slugs come from the variable. Nothing here names a project.

variable "project_ref" {
  type = string
}

variable "slugs" {
  type    = list(string)
  default = []
}

resource "supabase_edge_function" "fn" {
  for_each    = toset(var.slugs)
  project_ref = var.project_ref
  slug        = each.value
  name        = each.value
  entrypoint  = "${path.module}/functions/${each.value}/index.ts"
}
