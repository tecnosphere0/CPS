variable "project_name" {
  description = "Project name identifier"
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev, testing, staging, production)"
  type        = string
}

variable "failed_logins_metric_name" {
  description = "CloudWatch metric name for failed logins"
  type        = string
  default     = "FailedLoginAttempts"
}

variable "failed_logins_threshold" {
  description = "Threshold for failed logins alarm (e.g. 5 in evaluation period - AUTH 05)"
  type        = number
  default     = 5
}

variable "error_spike_metric_name" {
  description = "CloudWatch metric name for application HTTP 5xx errors"
  type        = string
  default     = "Http5xxErrorCount"
}

variable "error_spike_threshold" {
  description = "Threshold for application error spikes"
  type        = number
  default     = 10
}

variable "alarm_evaluation_periods" {
  description = "Number of evaluation periods for alarms"
  type        = number
  default     = 1
}

variable "alarm_period_seconds" {
  description = "Period in seconds for metric evaluation (e.g. 900 for 15 minutes)"
  type        = number
  default     = 900
}

variable "enable_cloudtrail" {
  description = "Enable AWS CloudTrail for management audit logging (CPS to confirm - AUTH 09/10)"
  type        = bool
  default     = false
}

variable "enable_guardduty" {
  description = "Enable AWS GuardDuty intelligent threat detection (CPS to confirm - AUTH 16)"
  type        = bool
  default     = false
}

variable "enable_kms_encryption" {
  description = "Enable dedicated customer-managed KMS key for RDS/Secrets encryption (CPS to confirm - AUTH 13)"
  type        = bool
  default     = false
}

variable "enable_field_level_encryption_kms" {
  description = "Enable dedicated customer-managed KMS key for application field-level encryption (CPS to confirm - AUTH 13)"
  type        = bool
  default     = false
}

variable "alarm_sns_topic_arns" {
  description = "List of SNS Topic ARNs to notify when alarms trigger"
  type        = list(string)
  default     = []
}

variable "tags" {
  description = "Resource tags"
  type        = map(string)
  default     = {}
}
