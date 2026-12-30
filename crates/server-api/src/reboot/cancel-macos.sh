# rmm:reboot-cancel
pgrep -x shutdown >/dev/null 2>&1 || exit 91
exec pkill -x shutdown
