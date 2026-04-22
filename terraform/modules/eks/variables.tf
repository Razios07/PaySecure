variable "project" {
  type = string
}

variable "kubernetes_version" {
  type    = string
  default = "1.30"
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "eks_nodes_sg_id" {
  type = string
}

variable "cluster_public_access_cidrs" {
  type    = list(string)
  default = ["0.0.0.0/0"]
}

variable "node_instance_types" {
  type    = list(string)
  default = ["m5.xlarge"]
}

variable "node_desired_size" {
  type    = number
  default = 3
}

variable "node_max_size" {
  type    = number
  default = 10
}

variable "node_min_size" {
  type    = number
  default = 2
}

variable "db_secret_arn" {
  type = string
}

variable "rds_kms_key_arn" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}
