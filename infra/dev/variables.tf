variable "ssh_public_key_file" {
  description = "The public half of the SSH key that may log in to the dev machine."
  type        = string
  validation {
    condition     = endswith(var.ssh_public_key_file, ".pub") && fileexists(pathexpand(var.ssh_public_key_file))
    error_message = "There is no such public key. Name a file that ends in .pub in infra/dev/terraform.tfvars, or make a key with: ssh-keygen -t ed25519"
  }
}

variable "type" {
  description = "The plan. Dedicated cores, since builds and tests use all of them. All plans and prices: https://api.linode.com/v4/linode/types"
  type        = string
  default     = "g6-dedicated-32"
}

variable "region" {
  description = "Where the machine stands. eu-central is Frankfurt; all: https://api.linode.com/v4/regions"
  type        = string
  default     = "eu-central"
}

variable "ssh_from" {
  description = "Networks that may reach SSH. tools/remote.sh passes the address it is run from. The default lets nobody in: it is an address kept for documentation."
  type        = list(string)
  default     = ["192.0.2.1/32"]
  validation {
    condition     = length(var.ssh_from) > 0 && alltrue([for a in var.ssh_from : can(cidrhost(a, 0))])
    error_message = "Give networks with their size, for example 203.0.113.7/32 for one address."
  }
}

variable "expires_at" {
  description = "When the cost guard may delete the machine, in seconds since 1970 (UTC). tools/remote.sh passes it. 0 is in the past: such a machine is deleted at the guard's next run."
  type        = number
  default     = 0
  validation {
    condition     = var.expires_at >= 0 && floor(var.expires_at) == var.expires_at
    error_message = "Give a whole number of seconds since 1970, for example the output of: date -u -v+8H +%s"
  }
}

variable "label" {
  description = "The name of the firewall, and the first part of the machine's name, in Cloud Manager. The cost guard finds the machine by it."
  type        = string
  default     = "terrain-factory-dev"
  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]{1,30}[a-z0-9])$", var.label)) && !strcontains(var.label, "--")
    error_message = "Use 3 to 32 small letters, digits and single hyphens, beginning and ending with a letter or a digit."
  }
}

# The machine's SSH host key. tools/remote.mjs makes a new pair for every machine and passes it in the environment
# (TF_VAR_host_key_private, TF_VAR_host_key_public), so that this computer knows whom it talks to from the first
# connection on and never has to take a key on trust. Left empty, the machine makes its own keys.
# The private half then stands in terraform.tfstate, inside the first-start data: one more reason git leaves that file out.
variable "host_key_private" {
  description = "The private half of the machine's ed25519 SSH host key, in OpenSSH format."
  type        = string
  default     = ""
  sensitive   = true
}

variable "host_key_public" {
  description = "The public half: one line beginning with ssh-ed25519."
  type        = string
  default     = ""
  validation {
    condition     = var.host_key_public == "" || startswith(var.host_key_public, "ssh-ed25519 ")
    error_message = "Give the one line of an ed25519 public key, as ssh-keygen -t ed25519 writes it to the .pub file."
  }
}
