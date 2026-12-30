# rmm:reboot-cancel
[ -e /run/systemd/shutdown/scheduled ] || exit 91
PATH="$PATH:/usr/sbin:/sbin"
exec shutdown -c
