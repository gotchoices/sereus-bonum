#!/usr/bin/env bash
# Run the dev server, and start it again whenever it exits (killed, crashed or stopped). Each start rebuilds
# @bonum/core first, a no-op when nothing changed, so killing the server also picks up core edits.
# Ctrl-C in this window ends the loop.
#
#   yarn dev_loop          port 5173 (the usual `yarn dev` port; the test suites use others)
#   yarn dev_loop 5180     another port
#   VITE_BACKEND=quereus-p2p yarn dev_loop    any VITE_* setting passes through
#
# The port is fixed (--strictPort) so a restart comes back where it was; while the old server
# still holds it, the new one fails and is retried a second later.
set -u

port="${1:-5173}"
case "$port" in (*[!0-9]*|'') echo "usage: yarn dev_loop [port]" >&2; exit 2 ;; esac

stop=0
trap 'stop=1' INT TERM

while [ "$stop" -eq 0 ]; do
	echo "dev_loop: starting the dev server on port $port ($(date '+%H:%M:%S'))"
	if (cd ../../packages/core && yarn build); then
		vite dev --port "$port" --strictPort
		status=$?
	else
		status=$?
		echo "dev_loop: @bonum/core failed to build; fix it and the loop retries."
		sleep 2
	fi
	[ "$stop" -ne 0 ] && break
	echo "dev_loop: the server exited ($status); restarting in 1s. Ctrl-C to stop."
	sleep 1
done
echo "dev_loop: stopped."
