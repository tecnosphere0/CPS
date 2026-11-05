terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # TODO: [CPS to confirm] Move from local state to remote S3 + DynamoDB state locking in the CPS account:
  # backend "s3" {
  #   bucket         = "cps-terraform-state-<account-id>"
  #   key            = "cps-intranet/production/terraform.tfstate"
  #   region         = "eu-west-2"
  #   dynamodb_table = "cps-terraform-locks"
  #   encrypt        = true
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

module "network" {
  source = "../../modules/network"

  project_name              = var.project_name
  environment               = var.environment
  vpc_cidr                  = "10.3.0.0/16"
  availability_zones        = ["eu-west-2a", "eu-west-2b"]
  public_subnet_cidrs       = ["10.3.1.0/24", "10.3.2.0/24"]
  private_subnet_cidrs      = ["10.3.10.0/24", "10.3.11.0/24"]
  database_subnet_cidrs     = ["10.3.20.0/24", "10.3.21.0/24"]
  enable_single_nat_gateway = false
}

module "monitoring" {
  source = "../../modules/monitoring"

  project_name                      = var.project_name
  environment                       = var.environment
  failed_logins_metric_name         = "FailedLoginAttempts"
  failed_logins_threshold           = 5
  error_spike_metric_name           = "Http5xxErrorCount"
  error_spike_threshold             = 10
  enable_cloudtrail                 = var.enable_cloudtrail
  enable_guardduty                  = var.enable_guardduty
  enable_kms_encryption             = var.enable_kms_encryption
  enable_field_level_encryption_kms = var.enable_field_level_encryption_kms
}

module "rds_postgres" {
  source = "../../modules/rds_postgres"

  project_name            = var.project_name
  environment             = var.environment
  engine_version          = var.rds_engine_version
  instance_class          = var.db_instance_class
  allocated_storage       = 100
  max_allocated_storage   = 500
  db_name                 = "cps_production"
  db_username             = "cps_admin"
  db_subnet_group_name    = module.network.db_subnet_group_name
  vpc_security_group_ids  = [module.network.db_security_group_id]
  backup_retention_period = 30
  deletion_protection     = true
  multi_az                = true
  kms_key_arn             = module.monitoring.kms_infra_key_arn
}

module "secrets" {
  source = "../../modules/secrets"

  project_name            = var.project_name
  environment             = var.environment
  kms_key_arn             = module.monitoring.kms_infra_key_arn
  recovery_window_in_days = 30
}

module "waf" {
  source = "../../modules/waf"

  project_name     = var.project_name
  environment      = var.environment
  login_rate_limit = var.login_rate_limit
  login_path       = "/api/auth/login"
}

module "acm" {
  source = "../../modules/acm"

  project_name      = var.project_name
  environment       = var.environment
  domain_name       = var.domain_name
  validation_method = "DNS"
}
