#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if ! command -v ansible-playbook >/dev/null 2>&1; then
	echo "ansible-playbook is required (for example: brew install ansible or pipx install ansible)" >&2
	exit 1
fi

exec ansible-playbook -i ansible/inventory.yml ansible/deploy.yml "$@"
