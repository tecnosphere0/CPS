variable "project_name" {
  description = "Project name identifier"
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev, testing, staging, production)"
  type        = string
}

variable "domain_name" {
  description = "Primary domain name for the ACM certificate (e.g. intranet.coreprescribing.co.uk)"
  type        = string
}

variable "subject_alternative_names" {
  description = "Additional subject alternative names (SANs) for the certificate"
  type        = list(string)
  default     = []
}

variable "validation_method" {
  description = "Certificate validation method (DNS or EMAIL)"
  type        = string
  default     = "DNS"
}

variable "tags" {
  description = "Resource tags"
  type        = map(string)
  default     = {}
}
