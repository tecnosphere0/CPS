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

# ─── CloudWatch Application Log Group ─────────────────────────────────────────
# TODO: [CPS to confirm] Stream application logs (Pino structured JSON) from ECS/App Runner into this group.
resource "aws_cloudwatch_log_group" "app_logs" {
  name              = "/aws/${var.project_name}/${var.environment}/app"
  retention_in_days = var.environment == "production" ? 365 : 30

  tags = local.common_tags
}

# ─── CloudWatch Metric Filter: Failed Logins ──────────────────────────────────
# TODO: [CPS to confirm] Ensure application logs emit metric pattern matching this filter.
resource "aws_cloudwatch_log_metric_filter" "failed_logins" {
  name           = "${var.project_name}-${var.environment}-failed-logins-filter"
  pattern        = "{ ($.action = \"LOGIN_FAILED\") || ($.code = \"ACCOUNT_TEMPORARILY_BLOCKED\") || ($.msg = \"*login failed*\") }"
  log_group_name = aws_cloudwatch_log_group.app_logs.name

  metric_transformation {
    name          = var.failed_logins_metric_name
    namespace     = "${var.project_name}/${var.environment}/Auth"
    value         = "1"
    default_value = "0"
  }
}

# ─── CloudWatch Alarm: Repeated Failed Logins (AUTH 05, AUTH 10) ──────────────
resource "aws_cloudwatch_metric_alarm" "repeated_failed_logins" {
  alarm_name          = "${var.project_name}-${var.environment}-repeated-failed-logins"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = var.alarm_evaluation_periods
  metric_name         = var.failed_logins_metric_name
  namespace           = "${var.project_name}/${var.environment}/Auth"
  period              = var.alarm_period_seconds
  statistic           = "Sum"
  threshold           = var.failed_logins_threshold
  alarm_description   = "Triggered when failed login attempts exceed ${var.failed_logins_threshold} in ${var.alarm_period_seconds}s window."
  alarm_actions       = var.alarm_sns_topic_arns

  tags = local.common_tags

  depends_on = [aws_cloudwatch_log_metric_filter.failed_logins]
}

# ─── CloudWatch Metric Filter: HTTP 5xx / Error Spikes ─────────────────────────
# TODO: [CPS to confirm] Filter pattern matching application runtime uncaught exceptions.
resource "aws_cloudwatch_log_metric_filter" "error_spikes" {
  name           = "${var.project_name}-${var.environment}-error-spikes-filter"
  pattern        = "{ ($.level >= 50) || ($.status >= 500) || ($.msg = \"*ERROR*\") }"
  log_group_name = aws_cloudwatch_log_group.app_logs.name

  metric_transformation {
    name          = var.error_spike_metric_name
    namespace     = "${var.project_name}/${var.environment}/AppErrors"
    value         = "1"
    default_value = "0"
  }
}

# ─── CloudWatch Alarm: Application Error Spikes (AUTH 16) ─────────────────────
resource "aws_cloudwatch_metric_alarm" "error_spikes" {
  alarm_name          = "${var.project_name}-${var.environment}-error-spikes"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = var.alarm_evaluation_periods
  metric_name         = var.error_spike_metric_name
  namespace           = "${var.project_name}/${var.environment}/AppErrors"
  period              = var.alarm_period_seconds
  statistic           = "Sum"
  threshold           = var.error_spike_threshold
  alarm_description   = "Triggered when 5xx / application runtime errors exceed ${var.error_spike_threshold} in ${var.alarm_period_seconds}s."
  alarm_actions       = var.alarm_sns_topic_arns

  tags = local.common_tags

  depends_on = [aws_cloudwatch_log_metric_filter.error_spikes]
}

# ─── Optional: AWS CloudTrail (Behind variable, default FALSE) ────────────────
# TODO: [CPS to confirm] Enable multi-region CloudTrail audit logging. Requires dedicated S3 bucket.
resource "aws_cloudtrail" "trail" {
  count                         = var.enable_cloudtrail ? 1 : 0
  name                          = "${var.project_name}-${var.environment}-trail"
  s3_bucket_name                = "${var.project_name}-${var.environment}-cloudtrail-logs"
  include_global_service_events = true
  is_multi_region_trail         = true
  enable_logging                = true

  tags = local.common_tags
}

# ─── Optional: AWS GuardDuty (Behind variable, default FALSE) ─────────────────
# TODO: [CPS to confirm] Enable GuardDuty threat detection in AWS London account.
resource "aws_guardduty_detector" "primary" {
  count  = var.enable_guardduty ? 1 : 0
  enable = true

  tags = local.common_tags
}

# ─── Optional: Customer-Managed KMS Key for RDS/Secrets (Default FALSE) ───────
# TODO: [CPS to confirm] Enable customer-managed KMS key for encryption-at-rest.
resource "aws_kms_key" "infra_key" {
  count                   = var.enable_kms_encryption ? 1 : 0
  description             = "KMS Key for ${var.project_name} ${var.environment} infrastructure encryption"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  tags = local.common_tags
}

resource "aws_kms_alias" "infra_key" {
  count         = var.enable_kms_encryption ? 1 : 0
  name          = "alias/${var.project_name}-${var.environment}-infra-key"
  target_key_id = aws_kms_key.infra_key[0].key_id
}

# ─── Optional: Customer-Managed KMS Key for Field-Level DB Encryption ─────────
# TODO: [CPS to confirm] Dedicated KMS key for application-layer field encryption (AUTH 13).
resource "aws_kms_key" "field_encryption_key" {
  count                   = var.enable_field_level_encryption_kms ? 1 : 0
  description             = "KMS Key for ${var.project_name} ${var.environment} field-level PII encryption"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  tags = local.common_tags
}

resource "aws_kms_alias" "field_encryption_key" {
  count         = var.enable_field_level_encryption_kms ? 1 : 0
  name          = "alias/${var.project_name}-${var.environment}-field-key"
  target_key_id = aws_kms_key.field_encryption_key[0].key_id
}
