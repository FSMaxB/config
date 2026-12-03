#!/bin/sh
# Runs a command outside pi's sandbox under a tracing Seatbelt profile (macOS) and lists what pi's sandbox would
# deny: reads under /Users and /Volumes, writes anywhere, unix socket connections and trustd lookups. Accesses inside
# the repository, $TMPDIR and /dev are left out, because the sandbox allows them anyway.
#
# Usage: sh trace.sh '<command>'
# Run it from the repository the command normally runs in, with bash's unsandboxed: true.
set -eu

if [ "$#" -ne 1 ]; then
	echo "usage: sh trace.sh '<command>'" >&2
	exit 2
fi
if [ "$(uname -s)" != Darwin ]; then
	echo "trace.sh needs macOS (sandbox-exec and log stream)." >&2
	exit 2
fi

command_text=$1
tag="PITRACE_$(uuidgen | tr -d - | tr '[:upper:]' '[:lower:]')_END"
repository=$(jj root 2>/dev/null || git rev-parse --show-toplevel 2>/dev/null || pwd)
repository=$(cd "$repository" && pwd -P)
scratch=$(cd "${TMPDIR:-/tmp}" && pwd -P)
output="$scratch/trace-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$output"

sbpl_string() {
	printf '"%s"' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')"
}

report="(with report) (with message $(sbpl_string "$tag"))"
silent="(subpath $(sbpl_string "$repository")) (subpath $(sbpl_string "$scratch"))"
profile=$(cat <<EOF
(version 1)
(allow default)
(allow file-read* $report (subpath "/Users") (subpath "/Volumes"))
(allow file-read* $silent)
(allow file-write* $report)
(allow file-write* $silent (subpath "/dev"))
(allow network-outbound $report (remote unix-socket))
(allow mach-lookup $report (global-name "com.apple.trustd.agent"))
EOF
)

log stream --predicate "eventMessage CONTAINS \"$tag\"" --style compact >"$output/log.txt" 2>/dev/null &
stream=$!
trap 'kill "$stream" 2>/dev/null || true' EXIT INT TERM
# log stream drops events that arrive before it is attached.
sleep 2

status=0
/usr/bin/sandbox-exec -p "$profile" /bin/bash -c "$command_text" || status=$?

# The kernel delivers the last reports with a delay.
sleep 2
kill "$stream" 2>/dev/null || true
wait "$stream" 2>/dev/null || true
trap - EXIT INT TERM

# A report is the kernel line "Sandbox: <process>(<pid>) allow <operation> <path>" followed by the tag line.
sed -nE 's/.*Sandbox: [^ ]+\([0-9]+\) allow ((file-(read|write)|network-outbound|mach-lookup)[a-z-]*) (.+)$/\1 \4/p' "$output/log.txt" |
	sort -u >"$output/accesses.txt"

{
	echo
	echo "== trace: exit status $status, $(wc -l <"$output/accesses.txt" | tr -d ' ') distinct accesses outside the sandbox policy"
	echo "== full list: $output/accesses.txt"
	echo "== directories (the parent of each path; a path that is a directory itself is listed as is):"
	while read -r operation path; do
		case $operation in
		file-read*) mode="read" ;;
		file-write*) mode="write" ;;
		network-outbound) mode=unix-socket ;;
		mach-lookup) mode=mach-lookup ;;
		*) continue ;;
		esac
		case $mode in
		read | write) [ -d "$path" ] || path=$(dirname "$path") ;;
		esac
		printf '%s %s\n' "$mode" "$path"
	done <"$output/accesses.txt" | sort -u
} >&2

exit "$status"
