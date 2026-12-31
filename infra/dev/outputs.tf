# Read by tools/remote.mjs.
output "id" {
  description = "The machine's number at Linode."
  value       = linode_instance.dev.id
}

output "host" {
  description = "The machine's public address."
  value       = one([for a in linode_instance.dev.ipv4 : a if !startswith(a, "192.168.")])
}

output "key" {
  description = "The private half of the SSH key."
  value       = pathexpand(trimsuffix(var.ssh_public_key_file, ".pub"))
}

output "expires_at" {
  description = "When the cost guard may delete the machine, in seconds since 1970 (UTC)."
  value       = var.expires_at
}

output "type" {
  value = linode_instance.dev.type
}

output "label" {
  value = var.label
}
