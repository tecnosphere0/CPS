output "jwt_secret_arn" {
  description = "ARN of the JWT signing secret in AWS Secrets Manager"
  value       = aws_secretsmanager_secret.jwt_secret.arn
}

output "jwt_secret_name" {
  description = "Name of the JWT signing secret"
  value       = aws_secretsmanager_secret.jwt_secret.name
}

output "db_credentials_arn" {
  description = "ARN of the Database credentials secret in AWS Secrets Manager"
  value       = aws_secretsmanager_secret.db_credentials.arn
}

output "db_credentials_name" {
  description = "Name of the Database credentials secret"
  value       = aws_secretsmanager_secret.db_credentials.name
}
