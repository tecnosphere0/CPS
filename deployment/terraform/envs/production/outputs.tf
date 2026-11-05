output "vpc_id" {
  description = "VPC ID"
  value       = module.network.vpc_id
}

output "rds_endpoint" {
  description = "RDS PostgreSQL connection endpoint"
  value       = module.rds_postgres.db_endpoint
}

output "rds_master_secret_arn" {
  description = "Secrets Manager ARN for master DB credentials"
  value       = module.rds_postgres.master_user_secret_arn
}

output "jwt_secret_arn" {
  description = "Secrets Manager ARN for JWT signing secret"
  value       = module.secrets.jwt_secret_arn
}

output "db_credentials_arn" {
  description = "Secrets Manager ARN for DB credentials"
  value       = module.secrets.db_credentials_arn
}

output "waf_web_acl_arn" {
  description = "WAF Web ACL ARN"
  value       = module.waf.web_acl_arn
}

output "acm_certificate_arn" {
  description = "ACM Certificate ARN"
  value       = module.acm.certificate_arn
}
