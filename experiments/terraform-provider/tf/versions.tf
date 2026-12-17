terraform {
  required_version = ">= 1.11"

  required_providers {
    supabase = {
      source  = "supabase/supabase"
      version = "= 1.12.1"
    }
  }
}

# The access token comes from SUPABASE_ACCESS_TOKEN in the environment.
provider "supabase" {}
