#!/bin/sh
# Configures host firewall rules for the Work System server-run plugin bridge
# network (P-153, 07 PX-03).
#
# Blocks plugin containers on WORK_SYSTEM_PLUGIN_BRIDGE from reaching:
# - Link-local & cloud metadata addresses (169.254.0.0/16, fe80::/10, fd00:ec2::254/128)
# - Loopback (127.0.0.0/8, ::1/128)
# - Host local interfaces and the bridge gateway (INPUT + addrtype LOCAL)
# - Internal Work System Compose services (WORK_SYSTEM_INTERNAL_SUBNET)
# while preserving general internet and non-host intranet egress (P-150).

set -eu

BRIDGE="${WORK_SYSTEM_PLUGIN_BRIDGE:-br-ws-plugin}"
PLUGIN_SUBNET="${WORK_SYSTEM_PLUGIN_SUBNET:-172.30.240.0/24}"
INTERNAL_SUBNET="${WORK_SYSTEM_INTERNAL_SUBNET:-172.30.241.0/24}"
ALLOW_LOCAL_NETWORK="${WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK:-0}"
READY_FILE="${WORK_SYSTEM_PLUGIN_FIREWALL_READY_FILE:-/state/ready}"

# plugin-proxy creates plugin containers only while this file holds the
# current boot id, so remove it before touching the rules.
rm -f "$READY_FILE"
mark_ready() {
  cat /proc/sys/kernel/random/boot_id > "$READY_FILE"
}

ensure_iptables_tools() {
  if ! command -v iptables >/dev/null 2>&1; then
    if command -v apk >/dev/null 2>&1; then
      apk add --no-cache iptables iptables-legacy ip6tables >/dev/null
    else
      echo "[plugin-firewall] ERROR: iptables is not installed." >&2
      exit 1
    fi
  fi
}

select_iptables() {
  if command -v iptables >/dev/null 2>&1 && iptables -L DOCKER-USER -n >/dev/null 2>&1; then
    echo "iptables"
    return 0
  fi
  if command -v iptables-legacy >/dev/null 2>&1 && iptables-legacy -L DOCKER-USER -n >/dev/null 2>&1; then
    echo "iptables-legacy"
    return 0
  fi
  if command -v iptables >/dev/null 2>&1 && iptables -L INPUT -n >/dev/null 2>&1; then
    echo "iptables"
    return 0
  fi
  return 1
}

select_ip6tables() {
  if command -v ip6tables >/dev/null 2>&1 && ip6tables -L INPUT -n >/dev/null 2>&1; then
    echo "ip6tables"
    return 0
  fi
  return 1
}

remove_jump_rules() {
  tool="$1"
  parent="$2"
  shift 2
  while "$tool" -C "$parent" "$@" >/dev/null 2>&1; do
    "$tool" -D "$parent" "$@" >/dev/null 2>&1 || break
  done
}

clear_ipv4_rules() {
  tool="$1"
  remove_jump_rules "$tool" DOCKER-USER -i "$BRIDGE" -j WS_PLUGIN_FWD
  remove_jump_rules "$tool" DOCKER-USER -s "$PLUGIN_SUBNET" -j WS_PLUGIN_FWD
  remove_jump_rules "$tool" FORWARD -i "$BRIDGE" -j WS_PLUGIN_FWD
  remove_jump_rules "$tool" INPUT -i "$BRIDGE" -j WS_PLUGIN_IN
  "$tool" -F WS_PLUGIN_FWD >/dev/null 2>&1 || true
  "$tool" -X WS_PLUGIN_FWD >/dev/null 2>&1 || true
  "$tool" -F WS_PLUGIN_IN >/dev/null 2>&1 || true
  "$tool" -X WS_PLUGIN_IN >/dev/null 2>&1 || true
}

clear_ipv6_rules() {
  tool="$1"
  remove_jump_rules "$tool" DOCKER-USER -i "$BRIDGE" -j WS_PLUGIN_FWD6
  remove_jump_rules "$tool" FORWARD -i "$BRIDGE" -j WS_PLUGIN_FWD6
  remove_jump_rules "$tool" INPUT -i "$BRIDGE" -j WS_PLUGIN_IN6
  "$tool" -F WS_PLUGIN_FWD6 >/dev/null 2>&1 || true
  "$tool" -X WS_PLUGIN_FWD6 >/dev/null 2>&1 || true
  "$tool" -F WS_PLUGIN_IN6 >/dev/null 2>&1 || true
  "$tool" -X WS_PLUGIN_IN6 >/dev/null 2>&1 || true
}

if [ "$ALLOW_LOCAL_NETWORK" = "1" ]; then
  echo "[plugin-firewall] WARNING: WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=1 (P-153 opt-in)." >&2
  echo "[plugin-firewall] WARNING: Host and link-local (169.254.0.0/16) firewall isolation is DISABLED for server-run plugins." >&2
  echo "[plugin-firewall] WARNING: Server-run plugins may access host services and cloud instance metadata unless blocked externally." >&2
  if IPT="$(select_iptables 2>/dev/null)"; then
    clear_ipv4_rules "$IPT" || true
  fi
  if IP6T="$(select_ip6tables 2>/dev/null)"; then
    clear_ipv6_rules "$IP6T" || true
  fi
  mark_ready
  exit 0
fi

ensure_iptables_tools

if ! IPT="$(select_iptables)"; then
  echo "[plugin-firewall] ERROR: Unable to access host iptables (requires NET_ADMIN on host network)." >&2
  exit 1
fi

# Determine forwarding hook chain (Docker always creates DOCKER-USER).
if "$IPT" -L DOCKER-USER -n >/dev/null 2>&1; then
  FWD_HOOK="DOCKER-USER"
else
  FWD_HOOK="FORWARD"
fi

# Create or reset custom chains idempotently.
"$IPT" -N WS_PLUGIN_FWD 2>/dev/null || "$IPT" -F WS_PLUGIN_FWD
"$IPT" -N WS_PLUGIN_IN 2>/dev/null || "$IPT" -F WS_PLUGIN_IN

# Forwarded traffic from plugin containers:
# Allow established return traffic, drop link-local/metadata, loopback, host local IPs,
# and internal Work System services, then return to allow internet/intranet egress.
"$IPT" -A WS_PLUGIN_FWD -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
"$IPT" -A WS_PLUGIN_FWD -d 169.254.0.0/16 -j DROP
"$IPT" -A WS_PLUGIN_FWD -d 127.0.0.0/8 -j DROP
"$IPT" -A WS_PLUGIN_FWD -m addrtype --dst-type LOCAL -j DROP
"$IPT" -A WS_PLUGIN_FWD -d "$INTERNAL_SUBNET" -j DROP
"$IPT" -A WS_PLUGIN_FWD -j RETURN

# Traffic from plugin bridge destined directly to the host (gateway, host ports):
"$IPT" -A WS_PLUGIN_IN -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
"$IPT" -A WS_PLUGIN_IN -j DROP

# Attach jumps cleanly at position 1 without duplicates.
remove_jump_rules "$IPT" "$FWD_HOOK" -i "$BRIDGE" -j WS_PLUGIN_FWD
remove_jump_rules "$IPT" "$FWD_HOOK" -s "$PLUGIN_SUBNET" -j WS_PLUGIN_FWD
remove_jump_rules "$IPT" INPUT -i "$BRIDGE" -j WS_PLUGIN_IN

"$IPT" -I "$FWD_HOOK" 1 -i "$BRIDGE" -j WS_PLUGIN_FWD
"$IPT" -I "$FWD_HOOK" 2 -s "$PLUGIN_SUBNET" -j WS_PLUGIN_FWD
"$IPT" -I INPUT 1 -i "$BRIDGE" -j WS_PLUGIN_IN

# Verify required IPv4 rules are active.
"$IPT" -C WS_PLUGIN_FWD -d 169.254.0.0/16 -j DROP
"$IPT" -C WS_PLUGIN_IN -j DROP

# Apply matching IPv6 isolation rules when ip6tables is available on the host.
if IP6T="$(select_ip6tables)"; then
  if "$IP6T" -L DOCKER-USER -n >/dev/null 2>&1; then
    FWD6_HOOK="DOCKER-USER"
  else
    FWD6_HOOK="FORWARD"
  fi
  "$IP6T" -N WS_PLUGIN_FWD6 2>/dev/null || "$IP6T" -F WS_PLUGIN_FWD6
  "$IP6T" -N WS_PLUGIN_IN6 2>/dev/null || "$IP6T" -F WS_PLUGIN_IN6

  "$IP6T" -A WS_PLUGIN_FWD6 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  "$IP6T" -A WS_PLUGIN_FWD6 -d fe80::/10 -j DROP
  "$IP6T" -A WS_PLUGIN_FWD6 -d fd00:ec2::254/128 -j DROP
  "$IP6T" -A WS_PLUGIN_FWD6 -d ::1/128 -j DROP
  "$IP6T" -A WS_PLUGIN_FWD6 -m addrtype --dst-type LOCAL -j DROP
  "$IP6T" -A WS_PLUGIN_FWD6 -j RETURN

  "$IP6T" -A WS_PLUGIN_IN6 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  "$IP6T" -A WS_PLUGIN_IN6 -j DROP

  remove_jump_rules "$IP6T" "$FWD6_HOOK" -i "$BRIDGE" -j WS_PLUGIN_FWD6
  remove_jump_rules "$IP6T" INPUT -i "$BRIDGE" -j WS_PLUGIN_IN6
  "$IP6T" -I "$FWD6_HOOK" 1 -i "$BRIDGE" -j WS_PLUGIN_FWD6
  "$IP6T" -I INPUT 1 -i "$BRIDGE" -j WS_PLUGIN_IN6
fi

mark_ready
echo "[plugin-firewall] Installed host and link-local (169.254.0.0/16) isolation rules on ${BRIDGE} (${PLUGIN_SUBNET}) using ${IPT}."
