variable "aws_region" {
  description = "AWS Region (CPS account London region)"
  type        = string
  default     = "eu-west-2"
}

variable "project_name" {
  description = "Project name identifier"
  type        = string
  default     = "cps-intranet"
}

variable "environment" {
  description = "Deployment environment"
  type        = string
  default     = "dev"
}

variable "domain_name" {
  description = "Domain name for the environment (e.g. dev.intranet.coreprescribing.co.uk)"
  type        = string
  default     = "dev.intranet.coreprescribing.co.uk"
}

variable "db_instance_class" {
  description = "RDS instance class"
  type        = string
  default     = "db.t4g.micro"
}

variable "rds_engine_version" {
  description = "PostgreSQL engine version supported by RDS (e.g. 16.4; Note: local machine runs 18.6 preview)"
  type        = string
  default     = "16.4"
}

variable "login_rate_limit" {
  description = "WAF rate limit per 5 minutes per IP on login endpoint"
  type        = number
  default     = 100
}

# ─── Security & Compliance Variables (Default FALSE - CPS to confirm) ─────────
variable "enable_cloudtrail" {
  description = "Enable AWS CloudTrail for management event audit logging"
  type        = bool
  default     = false
}

variable "enable_guardduty" {
  description = "Enable AWS GuardDuty threat detection"
  type        = bool
  default     = false
}

variable "enable_kms_encryption" {
  description = "Enable customer-managed KMS key for RDS and Secrets Manager encryption"
  type        = bool
  default     = false
}

variable "enable_field_level_encryption_kms" {
  description = "Enable customer-managed KMS key for application-level field encryption"
  type        = bool
  default     = false
}

# ─── NOT IN CPS SPEC: COMMENTED TODO VARIABLES ───────────────────────────────
# TODO: [CPS to confirm] App Hosting Service choice:
# variable "app_hosting_type" {
#   description = "Application hosting platform (e.g., 'ecs_fargate', 'app_runner', 'elastic_beanstalk')"
#   type        = string
#   default     = "ecs_fargate"
# }

# TODO: [CPS to confirm] S3 Document Storage configuration:
# variable "s3_uploads_bucket_name" {
#   description = "Dedicated S3 bucket for uploads instead of local disk storageService"
#   type        = string
#   default     = "cps-intranet-dev-uploads"
# }

# TODO: [CPS to confirm] Redis / ElastiCache configuration:
# variable "enable_elasticache_redis" {
#   description = "Enable Amazon ElastiCache Redis for distributed session/rate limit store"
#   type        = bool
#   default     = false
# }
