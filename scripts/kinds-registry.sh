#!/bin/sh
# kinds-registry.sh — 协议 kind 单一真源门禁（后端仓库版）。
#
# 历史：T-CL-3 曾校验 Go 常量表与前端 TypeScript 镜像逐项一致（双端真源）。
# 前端已从本仓库剔除，TS 镜像不复存在；kind 的唯一权威现在是
# server/internal/proto/kinds/kinds.go 一个文件。本脚本守住它的完整性：
#
#   1. 每个非别名 Kind* 常量都必须注册了 DISPLAY 名称（register(KindX, "NAME")）；
#      数值别名常量（KindX = KindY，或表达式常量）豁免注册，因为别名本身
#      不应注册显示名（B-17：别名注册会覆盖真名，KindName(401) 曾被污染）。
#   2. 同一个数值不得被两个不同常量占用（号段冲突会让路由/能力表语义漂移）；
#   3. 同一数值最多只允许一个 DISPLAY 名（同 value 双注册 = 别名覆盖回归）；
#   4. v3 号段 15/16/17 必须存在且唯一（v3-bus-design §4.1 前置锁定）。
#
# 用法：sh scripts/kinds-registry.sh
set -u

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd) || script_dir=""
if [ -n "$script_dir" ] && [ -f "$script_dir/../server/internal/proto/kinds/kinds.go" ]; then
  cd "$script_dir/.." || exit 1
fi

GO=server/internal/proto/kinds/kinds.go
TMP=".kinds-registry.$$"
cleanup() { rm -f "$TMP" "$TMP.consts" "$TMP.map" "$TMP.pairs" "$TMP.dupnames" "$TMP.aliases"; }
trap cleanup EXIT INT TERM

[ -f "$GO" ] || { echo "kinds-registry: missing $GO" >&2; exit 1; }

# 常量名 → 数值（仅字面量赋值 Kind = <digits>；表达式赋值是别名，单独收集）
awk '
  /^[[:space:]]*Kind[A-Za-z0-9_]+[[:space:]]+Kind[[:space:]]*=[[:space:]]*[0-9]+/ {
    name=$1; val=$4; gsub(/^Kind/, "", name);
    print name, val
  }' "$GO" | sort -u > "$TMP.consts"

# 别名常量：KindX Kind = KindY（表达式赋值，无字面数值）→ 收集为 name → 真常量名
awk '
  /^[[:space:]]*Kind[A-Za-z0-9_]+[[:space:]]+Kind[[:space:]]*=[[:space:]]*Kind[A-Za-z0-9_]+/ {
    name=$1; target=$4; gsub(/^Kind/, "", name); gsub(/^Kind/, "", target);
    print name, target
  }' "$GO" | sort -u > "$TMP.aliases"

# 数值 → 注册名（register(KindX, "NAME")）
awk '
  /register\(Kind[A-Za-z0-9_]+, "[A-Z0-9_]+"\)/ {
    n=$0; sub(/.*register\(Kind/, "", n); sub(/, ".*/, "", n);
    s=$0; sub(/.*, "/, "", s); sub(/"\).*/, "", s);
    print n, s
  }' "$GO" | sort -u > "$TMP.map"

# 按数值解析后的 (value, displayName) 对：用于 #3 同 value 多 name 检查。
# 别名常量指向的真常量数值通过 aliases 表解析——若别名被误注册，
# 同一 value 就会出现两个 display name，立即被 #3 抓到。
awk '
  NR==FNR {val[$1]=$2; next}
  FILENAME==ARGV[2] {alias[$1]=$2; next}
  ($1 in val) {print val[$1], $2; next}
  ($1 in alias) && (alias[$1] in val) {print val[alias[$1]], $2}
' "$TMP.consts" "$TMP.aliases" "$TMP.map" | sort -u > "$TMP.pairs"

fail=0

# 1. 非别名常量必须有注册名（同数值别名常量豁免）
echo "== kinds without a registered name (aliases exempt) =="
missing=0
while read -r cname cval; do
  [ -n "$cname" ] || continue
  if awk -v n="$cname" '$1==n {found=1} END {exit !found}' "$TMP.aliases"; then
    continue # 别名常量：允许不注册
  fi
  if ! awk -v n="$cname" '$1==n {found=1} END {exit !found}' "$TMP.map"; then
    echo "  $cname ($cval)"
    missing=1
  fi
done < "$TMP.consts"
[ "$missing" -eq 0 ] && echo "  (none)" || fail=1

# 2. 同一数值不得被两个非别名常量占用（号段冲突会让路由/能力表语义漂移）。
#    别名常量（KindX = KindY）与真常量同数值是合法的标识符兼容层，不视为冲突。
echo "== duplicate kind values (non-alias constants) =="
dup=0
while read -r cname cval; do
  [ -n "$cval" ] || continue
  others=$(awk -v v="$cval" -v n="$cname" '
    NR==FNR {a[$1]=1; next}
    $2==v && $1!=n && !($1 in a) {print $1}
  ' "$TMP.aliases" "$TMP.consts" | tr '\n' ' ')
  if [ -n "$others" ]; then
    echo "  value $cval: $cname <-> $others"
    dup=1
  fi
done < "$TMP.consts"
[ "$dup" -eq 0 ] && echo "  (none)" || fail=1

# 3. 同一数值不得对应多个 DISPLAY 名（同 value 双注册 = 别名污染回归）
echo "== duplicate display names for same kind value =="
dupname=0
awk '{c[$1]++; names[$1]=names[$1] " " $2} END {for (v in c) if (c[v]>1) print v, names[v]}' \
  "$TMP.pairs" > "$TMP.dupnames"
if [ -s "$TMP.dupnames" ]; then
  while read -r val names; do
    echo "  value $val has multiple display names:$names"
  done < "$TMP.dupnames"
  dupname=1
else
  echo "  (none)"
fi
[ "$dupname" -eq 0 ] || fail=1

# 4. v3 号段锁定（按 DISPLAY 名 + 数值匹配）
echo "== v3 mailbox kinds =="
for kv in "15 MAILBOX_ACK" "16 MAILBOX_PAUSE" "17 MAILBOX_RESUME"; do
  v=${kv%% *}; n=${kv##* }
  cnt=$(awk -v v="$v" -v n="$n" '$1==v && $2==n' "$TMP.pairs" | wc -l)
  if [ "$cnt" -ne 1 ]; then
    echo "  missing or ambiguous: $v $n"
    fail=1
  fi
done

[ "$fail" -eq 0 ] && echo "kinds registry: OK" || exit 1
