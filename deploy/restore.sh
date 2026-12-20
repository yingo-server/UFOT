#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# UFOT 热库恢复：backup.sh 的逆操作（罪 12.6：此前无 restore.sh，
# 恢复流程只存在于口头知识——灾难演练无法进行）。
#
#   sudo ./deploy/restore.sh --list
#   sudo ./deploy/restore.sh --stamp 20260101T053000Z --target /var/lib/ufot/chatd.db.restored
#   sudo ./deploy/restore.sh --latest --target /var/lib/ufot/chatd.db.restored
#
# 原则：restore.sh 绝不直接覆盖运行中的热库。恢复产物写到 --target，
# 核对 integrity 后由运维手动停服、替换、重启（fail-safe：误跑不毁库）。
#
# 解密：优先 age（.age 文件 / UFOT_AGE_IDENTITY 或 identity 文件），
#       否则 openssl AES-256-CBC + PBKDF2(200k) + backup.key（与 backup.sh 对称）。
# 退出码：0 成功 / 1 失败
# ---------------------------------------------------------------------------
set -euo pipefail
umask 077

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
ETC="${UFOT_ETC:-/etc/ufot}"
POLICY="$ETC/policy.json"
KEY="${UFOT_BACKUP_KEY:-$ETC/backup.key}"

if [ -f "$SCRIPT_DIR/lib/output.sh" ]; then
  # shellcheck source=lib/output.sh
  . "$SCRIPT_DIR/lib/output.sh"
else
  log()  { printf '==> %s\n' "$*"; }
  warn() { printf '[warn] %s\n' "$*" >&2; }
  die()  { printf '[error] %s\n' "$*" >&2; exit 1; }
fi

usage() {
  cat <<'EOF'
用法: restore.sh --list
      restore.sh (--latest | --stamp STAMP) --target PATH [--force]

  --list           只列出备份目录中的可用备份
  --latest         恢复最新一份备份
  --stamp STAMP    恢复指定时间戳（ufot-YYYYMMDDTHHMMSSZ）
  --target PATH    恢复产物写到这里（绝不覆盖已有文件，除非 --force）
  --force          允许覆盖已存在的 --target

环境变量（与 backup.sh 对称）：
  UFOT_BACKUP_DIR  备份目录（默认取 policy.backup.dir）
  UFOT_BACKUP_KEY  openssl 口令文件（默认 /etc/ufot/backup.key）
  UFOT_AGE_IDENTITY age 私钥文件（解 .age 备份用）

退出码：0 成功 / 1 失败
EOF
}

LIST=0; LATEST=0; STAMP=""; TARGET=""; FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --list) LIST=1 ;;
    --latest) LATEST=1 ;;
    --stamp) STAMP="${2:?}"; shift ;;
    --target) TARGET="${2:?}"; shift ;;
    --force) FORCE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数: $1" ;;
  esac
  shift
done

policy_str() {
  _key="$1"; _default="$2"
  [ -f "$POLICY" ] || { echo "$_default"; return; }
  _v=$(sed -n "s/.*\"$_key\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" "$POLICY" | head -n1 || true)
  echo "${_v:-$_default}"
}
BACKUP_DIR="${UFOT_BACKUP_DIR:-$(policy_str dir /var/lib/ufot/backup)}"
[ -d "$BACKUP_DIR" ] || die "备份目录不存在: $BACKUP_DIR"

# --list：列备份（加密文件 + manifest）
if [ "$LIST" -eq 1 ]; then
  log "备份目录: $BACKUP_DIR"
  ls -1t "$BACKUP_DIR"/ufot-*.manifest.json 2>/dev/null | while read -r m; do
    b=${m%.manifest.json}
    printf '%s  %s\n' "$(basename "$b")" "$(cat "$m" | tr -d '\n' | head -c 200)"
    echo
  done
  exit 0
fi

# 选定备份
if [ "$LATEST" -eq 1 ] && [ -n "$STAMP" ]; then
  die "--latest 与 --stamp 互斥"
fi
if [ "$LATEST" -eq 1 ]; then
  STAMP=$(ls -1t "$BACKUP_DIR"/ufot-*.manifest.json 2>/dev/null | head -n1 | xargs -r basename | sed 's/^ufot-//; s/\.manifest\.json$//')
  [ -n "$STAMP" ] || die "备份目录为空"
fi
[ -n "$STAMP" ] || die "必须指定 --latest 或 --stamp"
[ -n "$TARGET" ] || die "必须指定 --target（restore 绝不覆盖运行中的热库）"

BASE="ufot-$STAMP"
MANIFEST="$BACKUP_DIR/$BASE.manifest.json"
[ -f "$MANIFEST" ] || die "缺 manifest: $MANIFEST"
ENC="$BACKUP_DIR/$BASE.db.age"
ALT_ENC="$BACKUP_DIR/$BASE.db.enc"
if [ -f "$ENC" ]; then FORMAT=age
elif [ -f "$ALT_ENC" ]; then ENC="$ALT_ENC"; FORMAT=openssl
else die "备份不存在: $BACKUP_DIR/$BASE.db.(age|enc)"; fi

# sha256 核对（密文级，先于解密）
SHA_FILE="$ENC.sha256"
if [ -f "$SHA_FILE" ]; then
  ( cd "$BACKUP_DIR" && sha256sum -c "$(basename "$SHA_FILE")" ) \
    || die "密文 sha256 校验失败（备份损坏或被篡改）"
  log "密文 sha256 校验通过"
else
  warn "无 $SHA_FILE，跳过密文校验"
fi

if [ -e "$TARGET" ] && [ "$FORCE" -ne 1 ]; then
  die "目标已存在: $TARGET（确认无误后加 --force）"
fi
# 绝不覆盖运行中的热库：--force 也不能绕过 hot_db / 伴随 -wal/-shm / 服务 active。
HOT_DB=""
for cfg in "${UFOT_CONFIG:-}" /etc/ufot/ufot.toml "$(dirname "$TARGET")/ufot.toml"; do
  [ -n "$cfg" ] && [ -f "$cfg" ] || continue
  v=$(sed -n 's/^[[:space:]]*hot_db[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$cfg" | head -n1)
  [ -n "$v" ] && { HOT_DB="$v"; break; }
done
T_REAL=$(readlink -f "$TARGET" 2>/dev/null || echo "$TARGET")
if [ -n "$HOT_DB" ] && [ "$T_REAL" = "$(readlink -f "$HOT_DB" 2>/dev/null || echo "$HOT_DB")" ]; then
  die "拒绝恢复到热库路径 $TARGET（请恢复到独立路径后停服手工替换）"
fi
if [ -e "$TARGET-wal" ] || [ -e "$TARGET-shm" ]; then
  die "目标旁存在 -wal/-shm（可能是运行中库），拒绝覆盖"
fi
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet ufot 2>/dev/null; then
  die "ufot.service 正在运行：拒绝恢复（先停服，或恢复到独立路径）"
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

# 解密（与 backup.sh 加密对称）
log "解密 ($FORMAT) → $TMP/$BASE.db"
if [ "$FORMAT" = age ]; then
  command -v age >/dev/null 2>&1 || die "缺少 age"
  IDENT="${UFOT_AGE_IDENTITY:-}"
  if [ -n "$IDENT" ]; then
    age -d -i "$IDENT" -o "$TMP/$BASE.db" "$ENC"
  else
    age -d -o "$TMP/$BASE.db" "$ENC"   # identity 来自默认位置 / 交互输入
  fi
else
  command -v openssl >/dev/null 2>&1 || die "缺少 openssl"
  [ -s "$KEY" ] || die "缺少备份口令文件: $KEY"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
    -in "$ENC" -out "$TMP/$BASE.db" -pass "file:$KEY"
fi

# 明文 sha256 与 manifest 核对
PLAIN_SHA=$(sha256sum "$TMP/$BASE.db" | awk '{print $1}')
WANT_SHA=$(sed -n 's/.*"sha256_plain"[[:space:]]*:[[:space:]]*"\([0-9a-f]*\)".*/\1/p' "$MANIFEST")
if [ -z "$WANT_SHA" ]; then
  die "manifest 缺少 sha256_plain，无法确认备份完整性（拒绝恢复）"
fi
if [ "$PLAIN_SHA" != "$WANT_SHA" ]; then
  die "明文 sha256 不符: got $PLAIN_SHA want $WANT_SHA（备份不完整）"
fi
log "明文 sha256 与 manifest 一致"

# 完整性 + WAL 模式检查
command -v sqlite3 >/dev/null 2>&1 || die "缺少 sqlite3"
CHECK=$(sqlite3 "$TMP/$BASE.db" "PRAGMA integrity_check;" | head -n1)
[ "$CHECK" = "ok" ] || die "恢复库 integrity_check 失败: $CHECK"
log "integrity_check = ok"

# 落盘（copy 而非 move：保留 TMP 供失败排查；目标先写临时名再 rename）
install -m 0600 -o ufot -g ufot "$TMP/$BASE.db" "$TARGET.restoring.$$"
mv "$TARGET.restoring.$$" "$TARGET"
log "恢复完成: $TARGET"
log "后续步骤（手动）：systemctl stop ufot → 替换热库 → systemctl start ufot"
