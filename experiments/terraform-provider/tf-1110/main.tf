# TP01 comparison leg on the version terraform-edge-functions locks (1.11.0):
# the same project + settings + secret key, inline password (1.11.0 has no
# write-only password and no apikey `type`). No branch (cost rule).

variable "org_slug" {
  type = string
}

variable "name" {
  type = string
}

variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "db_password" {
  type      = string
  sensitive = true
}

# 1.11.0 fails the apikey apply ("inconsistent result", .description null after
# create) when description is set; the second step of leg b sets this to null.
variable "apikey_description" {
  type    = string
  default = "tp-lw16 secret key"
}

variable "restrictions" {
  type    = list(string)
  default = null
}

resource "supabase_project" "p" {
  organization_id   = var.org_slug
  name              = var.name
  region            = var.region
  instance_size     = "micro"
  database_password = var.db_password
}

resource "supabase_settings" "s" {
  project_ref = supabase_project.p.id

  api = jsonencode({
    db_schema            = "public,storage,graphql_public"
    db_extra_search_path = "public,extensions"
    max_rows             = 1000
  })

  auth = jsonencode({
    site_url       = "http://localhost:3000"
    mailer_otp_exp = 3600
  })

  storage = jsonencode({
    fileSizeLimit = 52428800
  })

  database = jsonencode({
    statement_timeout = "10s"
  })

  ssl_enforcement = true

  network = var.restrictions == null ? null : jsonencode({ restrictions = var.restrictions })
}

resource "supabase_apikey" "backend" {
  project_ref = supabase_project.p.id
  name        = "tp_backend"
  description = var.apikey_description
}

data "supabase_pooler" "p" {
  project_ref = supabase_project.p.id
  depends_on  = [supabase_settings.s]
}

output "project_ref" {
  value = supabase_project.p.id
}
