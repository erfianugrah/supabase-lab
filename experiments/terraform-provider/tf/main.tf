# TP01-TP03, TP07: project + settings + apikeys + optional branch on provider
# 1.12.1. The Makefile copies this directory to work/<leg>/ (its own state) and
# writes terraform.tfvars there; nothing in this file names an org or a project.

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

# true: database_password_wo (+ _wo_version); false: inline database_password
variable "use_wo" {
  type    = bool
  default = true
}

variable "wo_version" {
  type    = number
  default = 1
}

variable "enable_branch" {
  type    = bool
  default = false
}

# null = the network category is not managed; a list is jsonencoded as
# {restrictions = [...]}.
variable "restrictions" {
  type    = list(string)
  default = null
}

# supabase_branch create timeout; the provider schema says "Defaults to 5m".
variable "branch_timeout" {
  type    = string
  default = "20m"
}

variable "max_rows" {
  type    = number
  default = 1000
}

resource "supabase_project" "p" {
  organization_id              = var.org_slug
  name                         = var.name
  region                       = var.region
  instance_size                = "micro"
  database_password            = var.use_wo ? null : var.db_password
  database_password_wo         = var.use_wo ? var.db_password : null
  database_password_wo_version = var.use_wo ? var.wo_version : null
}

resource "supabase_settings" "s" {
  project_ref = supabase_project.p.id

  api = jsonencode({
    db_schema            = "public,storage,graphql_public"
    db_extra_search_path = "public,extensions"
    max_rows             = var.max_rows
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
  description = "tp-lw16 secret key"
}

resource "supabase_apikey" "browser" {
  project_ref = supabase_project.p.id
  name        = "tp_browser"
  type        = "publishable"
}

resource "supabase_branch" "b" {
  count              = var.enable_branch ? 1 : 0
  parent_project_ref = supabase_project.p.id
  git_branch         = "tp-lw16-br"

  timeouts {
    create = var.branch_timeout
  }
}

data "supabase_pooler" "p" {
  project_ref = supabase_project.p.id
  depends_on  = [supabase_settings.s]
}

data "supabase_apikeys" "all" {
  project_ref = supabase_project.p.id
  depends_on  = [supabase_apikey.backend, supabase_apikey.browser]
}

output "project_ref" {
  value = supabase_project.p.id
}

output "branch_ref" {
  value = var.enable_branch ? supabase_branch.b[0].database.id : null
}
