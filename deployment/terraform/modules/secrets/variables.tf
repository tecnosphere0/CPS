variable "project_name" {
  description = "Project name identifier"
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev, testing, staging, production)"
  type        = string
}

variable "kms_key_arn" {
  description = "Custom KMS key ARN for Secrets Manager encryption (null for default AWS managed key)"
  type        = string
  default     = null
}

variable "recovery_window_in_days" {
  description = "Number of days that AWS Secrets Manager waits before deleting a secret (0 for non-prod force delete, 7-30 for prod)"
  type        = number
  default     = 0
}

variable "tags" {
  description = "Resource tags"
  type        = map(string)
  default     = {}
}
