#!/usr/bin/env bash
# Prepare a fresh checkout or git worktree: Node version, .env, dependencies.
# T3 Code runs this when it creates a worktree; it is safe to run again.
cd "$(dirname "$0")/.." || exit 1

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  . "$NVM_DIR/nvm.sh"
  nvm install || exit 1
fi

set -e

# .env is gitignored, so copy it from the main checkout.
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
if [ ! -f .env ]; then
  if [ -f "$main/.env" ]; then
    cp "$main/.env" .env
  else
    echo "No .env in $main; copy .env.example to .env there and fill it in."
  fi
fi

npm ci
