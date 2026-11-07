#!/bin/sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
git -C "$repository_root" config --local core.hooksPath .githooks

echo "Configured Class Dent Git hooks from .githooks"
