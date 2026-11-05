locals {
  common_tags = merge(
    {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "terraform"
    },
    var.tags
  )
}

# ─── Secret: JWT Signing Secret ──────────────────────────────────────────────
# Created with NO value. To be populated securely by CPS admin / deployment pipeline.
resource "aws_secretsmanager_secret" "jwt_secret" {
  name                    = "${var.project_name}/${var.environment}/jwt_secret"
  description             = "JWT signing secret for ${var.project_name} (${var.environment}) - AUTH 01/04"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.recovery_window_in_days

  tags = local.common_tags
}

# ─── Secret: Application Database Credentials ────────────────────────────────
# Created with NO value. To be populated securely by CPS admin / deployment pipeline.
resource "aws_secretsmanager_secret" "db_credentials" {
  name                    = "${var.project_name}/${var.environment}/db_credentials"
  description             = "PostgreSQL connection string and credentials for ${var.project_name} (${var.environment}) - AUTH 15"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.recovery_window_in_days

  tags = local.common_tags
}
