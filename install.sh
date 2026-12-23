#!/bin/sh
# Starts Duraton's set-up page: https://github.com/anbturki/duraton
# It only runs the npm package @duraton/cli, with Node.js or Bun. It writes nothing
# itself, needs no sudo, and passes on what you give it, such as: add pgchannel

# In braces, so that a download cut short runs nothing.
{
  set -eu
  package="@duraton/cli@next"

  has() { command -v "$1" >/dev/null 2>&1; }

  node_is_new_enough() {
    has npx && node -e '
      const [major, minor] = process.versions.node.split(".").map(Number);
      const isEnough = major > 23 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13);
      process.exit(isEnough ? 0 : 1);
    ' 2>/dev/null
  }

  if node_is_new_enough; then
    set -- npx --yes "$package" "$@"
  elif has bunx; then
    set -- bunx --bun "$package" "$@"
  else
    echo "Install Node.js 24 (https://nodejs.org) or Bun (https://bun.sh), then run this again." >&2
    exit 1
  fi
  if ! docker compose version >/dev/null 2>&1; then
    echo "Docker with Compose was not found. You need it to start the modules: https://docs.docker.com/get-started/get-docker/" >&2
  fi
  # With "curl | sh" the input is this script, so questions are answered at the terminal.
  if [ -t 1 ] && [ ! -t 0 ]; then
    exec "$@" </dev/tty
  fi
  exec "$@"
}
