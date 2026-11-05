variable "project_name" {
  description = "Project name identifier"
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev, testing, staging, production)"
  type        = string
}

variable "engine_version" {
  description = "PostgreSQL engine version supported on Amazon RDS (e.g. 16.4). Note: Local dev runs 18.6 preview; RDS supports up to 16.x / 17.x."
  type        = string
  default     = "16.4"
}

variable "instance_class" {
  description = "RDS DB instance class"
  type        = string
  default     = "db.t4g.micro"
}

variable "allocated_storage" {
  description = "Allocated storage in GB"
  type        = number
  default     = 20
}

variable "max_allocated_storage" {
  description = "Max storage threshold for autoscaling in GB"
  type        = number
  default     = 100
}

variable "db_name" {
  description = "Name of the default database"
  type        = string
  default     = "cps"
}

variable "db_username" {
  description = "Master username for PostgreSQL database"
  type        = string
  default     = "cps_admin"
}

variable "db_subnet_group_name" {
  description = "DB subnet group name in private subnets"
  type        = string
}

variable "vpc_security_group_ids" {
  description = "List of VPC security group IDs for RDS"
  type        = list(string)
}

variable "backup_retention_period" {
  description = "Backup retention period in days (automated backups)"
  type        = number
  default     = 7
}

variable "deletion_protection" {
  description = "Enforce deletion protection (must be true for production)"
  type        = bool
  default     = false
}

variable "multi_az" {
  description = "Enable Multi-AZ deployment for high availability"
  type        = bool
  default     = false
}

variable "kms_key_arn" {
  description = "KMS Key ARN for storage encryption if custom KMS is enabled (null for AWS default key)"
  type        = string
  default     = null
}

variable "tags" {
  description = "Resource tags"
  type        = map(string)
  default     = {}
}
