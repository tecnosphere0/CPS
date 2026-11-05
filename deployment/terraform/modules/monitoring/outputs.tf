output "app_log_group_name" {
  description = "Name of the CloudWatch application log group"
  value       = aws_cloudwatch_log_group.app_logs.name
}

output "app_log_group_arn" {
  description = "ARN of the CloudWatch application log group"
  value       = aws_cloudwatch_log_group.app_logs.arn
}

output "repeated_failed_logins_alarm_arn" {
  description = "ARN of the repeated failed logins CloudWatch alarm"
  value       = aws_cloudwatch_metric_alarm.repeated_failed_logins.arn
}

output "error_spikes_alarm_arn" {
  description = "ARN of the error spikes CloudWatch alarm"
  value       = aws_cloudwatch_metric_alarm.error_spikes.arn
}

output "kms_infra_key_arn" {
  description = "ARN of the customer-managed infrastructure KMS key (if enabled)"
  value       = var.enable_kms_encryption ? aws_kms_key.infra_key[0].arn : null
}

output "kms_field_key_arn" {
  description = "ARN of the customer-managed field encryption KMS key (if enabled)"
  value       = var.enable_field_level_encryption_kms ? aws_kms_key.field_encryption_key[0].arn : null
}
