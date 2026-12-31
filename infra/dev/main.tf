# The dev machine: one Linode that builds, tests and runs the simulator, made when work starts and destroyed when it
# ends, and a firewall that lets in SSH from the addresses named and nothing else. Guide: README.md beside this file.
# It is made and destroyed by tools/remote.sh (make remote-up, make remote-down), which passes ssh_from and expires_at.
# The machine holds nothing that is not also in the repository, so nothing here is protected from being destroyed.
terraform {
  required_version = ">= 1.5"
  required_providers {
    linode = {
      source  = "linode/linode"
      version = "~> 4.11"
    }
  }
}

# The token comes from the environment: LINODE_TOKEN. tools/remote.sh takes it from the Keychain.
provider "linode" {}

locals {
  ssh_key = trimspace(file(pathexpand(var.ssh_public_key_file)))
  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    ssh_key          = local.ssh_key
    setup            = base64gzip(file("${path.module}/setup.sh"))
    host_key_private = trimspace(var.host_key_private)
    host_key_public  = trimspace(var.host_key_public)
  })
  ssh_v4 = [for a in var.ssh_from : a if !strcontains(a, ":")]
  ssh_v6 = [for a in var.ssh_from : a if strcontains(a, ":")]
}

resource "linode_firewall" "dev" {
  label           = var.label
  inbound_policy  = "DROP"
  outbound_policy = "ACCEPT"

  # The dev servers listen on the machine's own localhost and come here through SSH, so no other port is opened.
  inbound {
    label    = "ssh"
    action   = "ACCEPT"
    protocol = "TCP"
    ports    = "22"
    ipv4     = length(local.ssh_v4) > 0 ? local.ssh_v4 : null
    ipv6     = length(local.ssh_v6) > 0 ? local.ssh_v6 : null
  }

  # IPv6 does not work well without it.
  inbound {
    label    = "icmp"
    action   = "ACCEPT"
    protocol = "ICMP"
    ipv4     = ["0.0.0.0/0"]
    ipv6     = ["::/0"]
  }
}

resource "linode_instance" "dev" {
  # The time limit is part of the name. The cost guard (tools/reaper.mjs) reads it there and deletes the machine once
  # it has passed; a new limit only renames the machine.
  label                = "${var.label}-${var.expires_at}"
  region               = var.region
  type                 = var.type
  image                = "linode/ubuntu24.04"
  authorized_keys      = [local.ssh_key] # for root; the user dev gets the same key at the first start
  backups_enabled      = false
  firewall_id          = linode_firewall.dev.id # from the first second on
  interface_generation = "legacy_config"        # whatever the account's own default is

  metadata {
    user_data = base64encode(local.user_data)
  }

  lifecycle {
    # These only count on the first start. Without this, a change to the first-start files would build a running machine anew.
    ignore_changes = [metadata, authorized_keys, image]
    precondition {
      condition     = length(local.user_data) < 16384
      error_message = "The files for the first start are larger than the 16 KB Linode takes. Make infra/dev/setup.sh shorter."
    }
  }
}
