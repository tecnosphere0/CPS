variable "project_name" {
  description = "Project name identifier"
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev, testing, staging, production)"
  type        = string
}

variable "login_rate_limit" {
  description = "Maximum allowed requests per 5-minute evaluation window per IP on login endpoint"
  type        = number
  default     = 100
}

variable "login_path" {
  description = "URL path for the login endpoint subjected to strict rate limiting"
  type        = string
  default     = "/api/auth/login"
}

variable "tags" {
  description = "Resource tags"
  type        = map(string)
  default     = {}
}
