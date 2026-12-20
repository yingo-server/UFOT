#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# UFOT 单机安装 / 升级引导脚本（幂等，可反复执行）
#
#   sudo ./deploy/install.sh                 # embedded 单进程（1.4 起 embedded-only）
#   sudo ./deploy/install.sh --no-start      # 只装文件，不 enable/start（CI/镜像构建）
#
# 做四件事：建用户与目录（按 security-spec §6.2 权限矩阵）→ 生成密钥
# → 安装 systemd unit 与配置 → daemon-reload + enable --now。
#
# 幂等约定：已存在的配置/密钥/环境文件绝不覆盖；目录权限每次强制校正。
# 依赖：bash、coreutils、systemd；密钥优先用 openssl（≥1.1.1），
#       缺 openssl 时回退到仓库内 Go 工具 `go run ./deploy/keygen`（需 Go ≥1.20）。
# ---------------------------------------------------------------------------
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
REPO_DIR=$(cd -- "$SCRIPT_DIR/.." && pwd)

PREFIX="${UFOT_PREFIX:-/opt/ufot}"
ETC="${UFOT_ETC:-/etc/ufot}"
STATE="${UFOT_STATE:-/var/lib/ufot}"

MODE="embedded"
START=1
SKIP_KEYS=0
DOMAIN=""
ADMIN_USER=""
ADMIN_PASS_FILE=""
COLD_DSN=""
TURN_SERVER=""
LANG_FLAG=""

# Shared output helpers (TTY-aware, NO_COLOR-aware). Fallback keeps this
# script runnable even when copied alone without deploy/lib/output.sh.
if [ -f "$SCRIPT_DIR/lib/output.sh" ]; then
  # shellcheck source=lib/output.sh
  . "$SCRIPT_DIR/lib/output.sh"
else
  log()  { printf '==> %s\n' "$*"; }
  ok()   { printf 'ok: %s\n' "$*"; }
  warn() { printf '[warn] %s\n' "$*" >&2; }
  die()  { printf '[error] %s\n' "$*" >&2; exit 1; }
fi

usage() {
  cat <<'EOF'
用法: install.sh [选项]

  --no-start       不执行 systemctl enable --now（仅落盘）
  --skip-keys      跳过密钥生成（密钥由 KMS/配置管理下发时使用）
  --prefix DIR     安装前缀（默认 /opt/ufot）
  --etc DIR        配置目录（默认 /etc/ufot）
  --state DIR      数据目录（默认 /var/lib/ufot）
  --domain URL     公网来源，写进 ufot.toml 的 public_origin 注释头
  --admin-user U   首启管理员用户名（写入 /etc/ufot/env，0600）
  --admin-pass-file PATH
                   管理员密码文件（首启引导，写入 env，0600）。
                   绝不接受命令行明文密码——只收文件，或在 TTY 下用
                   deploy/install-interactive 后置设置。
  --cold-dsn DSN   冷库 Postgres DSN（写入 env 注释/值，可选）
  --turn-server U  TURN 服务器（可选，写入配置注释）
  --lang zh|en     输出语言（默认跟随 LANG/LC_ALL，含 zh → 中文）
  -h, --help       显示本帮助

退出码：0 成功 / 64 用法错误 / 77 权限不足 / 78 配置错误
TODO(i18n): 存量帮助文本本轮不改造成 i18n key，仅新增部分走 i18n。
EOF
}

# t_msg: minimal i18n for new messages (en / zh); key falls back to itself.
t_msg() {
  local lang="${LANG_FLAG:-${LC_ALL:-${LANG:-en}}}"
  case "$lang" in *zh*) ;; *) lang=en ;; esac
  case "$1:$lang" in
    admin_env_written:zh) printf '管理员引导已写入（0600，绝不入库/日志）' ;;
    admin_env_written:en) printf 'admin bootstrap written (0600, never in VCS/logs)' ;;
    domain_set:zh)        printf 'public_origin 已记录' ;;
    domain_set:en)        printf 'public_origin recorded' ;;
    *) printf '%s' "$1" ;;
  esac
}

while [ $# -gt 0 ]; do
  case "$1" in
    --split)     die "--split 已移除：split 多进程部署未实现，UFOT 为 embedded-only（lts-1.4-plan §5 #4）" ;;
    --no-start)  START=0 ;;
    --skip-keys) SKIP_KEYS=1 ;;
    --domain)    DOMAIN="${2:?--domain 需要参数}"; shift ;;
    --admin-user) ADMIN_USER="${2:?--admin-user 需要参数}"; shift ;;
    --admin-pass-file) ADMIN_PASS_FILE="${2:?--admin-pass-file 需要参数}"; shift ;;
    --cold-dsn)  COLD_DSN="${2:-}"; shift ;;
    --turn-server) TURN_SERVER="${2:-}"; shift ;;
    --lang)      LANG_FLAG="${2:?--lang 需要参数}"; shift ;;
    --prefix)    PREFIX="${2:?--prefix 需要参数}"; shift ;;
    --etc)       ETC="${2:?--etc 需要参数}"; shift ;;
    --state)     STATE="${2:?--state 需要参数}"; shift ;;
    -h|--help)   usage; exit 0 ;;
    *)           warn "未知参数: $1"; usage; exit 64 ;;
  esac
  shift
done

[ "$(id -u)" -eq 0 ] || die "需要 root 权限（退出码 77）"

# 命令可用性
need() { command -v "$1" >/dev/null 2>&1 || die "缺少命令: $1"; }
need install
need useradd
need groupadd
need getent

# ---------------------------------------------------------------------------
# 1. 用户与组
# ---------------------------------------------------------------------------
log "创建系统用户与组（embedded-only）"

if ! getent group ufot >/dev/null 2>&1; then
  groupadd --system ufot
  log "  创建组 ufot"
fi

make_user() {
  _u="$1"
  if getent passwd "$_u" >/dev/null 2>&1; then
    log "  用户 $_u 已存在"
  else
    useradd --system --gid ufot --home-dir "$STATE" \
      --shell "$(command -v nologin || echo /usr/sbin/nologin)" \
      --comment "UFOT service ($_u)" "$_u"
    log "  创建用户 $_u"
  fi
}

make_user ufot

# ---------------------------------------------------------------------------
# 2. 目录与权限（security-spec §6.2）
# ---------------------------------------------------------------------------
log "创建目录并校正权限"

# /etc/ufot 0750 root:ufot —— 配置根
install -d -m 0750 -o root -g ufot "$ETC"
# 密钥目录 0750，密钥文件 0640（单密钥单文件）
install -d -m 0750 -o ufot -g ufot "$ETC/keys"
# 兼容当前 chatd 骨架（从工作目录读 config/chatd.toml）
install -d -m 0750 -o root -g ufot "$ETC/config"

# 运行数据 0700；媒体 0750（经 LUKS 卷）；备份 0700
install -d -m 0700 -o ufot -g ufot "$STATE"
install -d -m 0750 -o ufot -g ufot "$STATE/media"
install -d -m 0700 -o ufot -g ufot "$STATE/backup"

# 二进制目录：/opt/ufot 0755 root:root，运行用户不可写
install -d -m 0755 -o root -g root "$PREFIX"
install -d -m 0755 -o root -g root "$PREFIX/releases"
install -d -m 0755 -o root -g root "$PREFIX/releases/bootstrap"
install -d -m 0755 -o root -g root "$PREFIX/releases/bootstrap/bin"

# ---------------------------------------------------------------------------
# 3. 环境变量文件（0600 root:ufot，systemd 以 root 读取后再降权）
# ---------------------------------------------------------------------------
log "写入环境变量文件"

write_env() {
  _path="$1"; _extra="$2"
  if [ -f "$_path" ]; then
    # 已存在时不能整份丢弃新参数：按 KEY=VALUE 逐行 upsert（--admin-user /
    # --admin-pass-file / --cold-dsn 在重跑安装补管理员时必须写入），其余保持。
    if [ -n "$_extra" ]; then
      _tmp=$(umask 077; mktemp)
      chmod 0600 "$_tmp"
      trap 'rm -f "${_tmp:-}" "${_tmp:-}.n"' EXIT
      cp "$_path" "$_tmp"
      printf '%s\n' "$_extra" | while IFS= read -r _line; do
        case "$_line" in
          '') continue ;;
          '#'*) grep -qxF "$_line" "$_tmp" 2>/dev/null || printf '%s\n' "$_line" >> "$_tmp"; continue ;;
        esac
        _key=${_line%%=*}
        if grep -q "^${_key}=" "$_tmp"; then
          grep -v "^${_key}=" "$_tmp" > "$_tmp.n" || true
          printf '%s\n' "$_line" >> "$_tmp.n"
          mv -f "$_tmp.n" "$_tmp"
        else
          printf '%s\n' "$_line" >> "$_tmp"
        fi
      done
      cat "$_tmp" > "$_path"
      rm -f "$_tmp" "$_tmp.n"
      trap - EXIT
      log "  $_path 已更新缺失/变更的管理员与冷库变量"
    else
      log "  $_path 已存在，保持不变"
    fi
  else
    cat > "$_path" <<EOF
# UFOT 环境变量（KEY=VALUE）。mode 0600，禁止提交版本库。
# 修改后：systemctl restart ufot（或对应层）
# 只放运行时参数；策略类配置放 /etc/ufot/policy.json
TZ=UTC
RUST_BACKTRACE=0
GOMEMLIMIT=1280MiB
UFOT_CONFIG=$ETC/ufot.toml
${_extra}
EOF
    log "  创建 $_path"
  fi
  chown root:ufot "$_path"
  chmod 0600 "$_path"
}

# 首启管理员引导（--admin-user/--admin-pass-file）：绝不接受命令行明文密码，
# 只收 0600 密码文件；写入 env（0600），由 chatd 首启消费。
admin_env_extra=""
if [ -n "$ADMIN_USER" ]; then
  admin_env_extra+="UFOT_ADMIN_USER=$ADMIN_USER"$'\n'
fi
if [ -n "$ADMIN_PASS_FILE" ]; then
  if [ ! -f "$ADMIN_PASS_FILE" ]; then
    die "admin pass file 不存在: $ADMIN_PASS_FILE（退出码 78）"
  fi
  # 服务以 ufot 运行；mktemp 文件属 root:root 0600 会读不到。复制到 /etc/ufot
  # 并归 ufot 所有（0600），env 指向该副本（源临时文件可再清理）。
  mkdir -p "$ETC"
  if [ "${UFOT_WIZARD_TEMP_PASS:-0}" = "1" ]; then
    # 复制前任何 die 也清理向导临时明文文件。
    trap 'rm -f "${ADMIN_PASS_FILE:-}"' EXIT
  fi
  install -m 0600 -o ufot -g ufot "$ADMIN_PASS_FILE" "$ETC/admin-bootstrap.pass"
  admin_env_extra+="UFOT_ADMIN_PASS_FILE=$ETC/admin-bootstrap.pass"$'\n'
  # 交互向导的临时明文密码文件：复制到 /etc/ufot 后立即删除源文件。
  if [ "${UFOT_WIZARD_TEMP_PASS:-0}" = "1" ]; then
    rm -f "$ADMIN_PASS_FILE"
    trap - EXIT
  fi
fi
if [ -n "$COLD_DSN" ]; then
  admin_env_extra+="UFOT_COLD_DSN=$COLD_DSN"$'\n'
fi
if [ -n "$TURN_SERVER" ]; then
  # TURN 服务器写进配置注释（未配置凭据前不生效）
  admin_env_extra+="# TURN server: $TURN_SERVER (see deploy/coturn)"$'\n'
fi

write_env "$ETC/env" "UFOT_LAYER=embedded"$'\n'"$admin_env_extra"
if [ -n "$ADMIN_PASS_FILE" ]; then
  ok "$(t_msg admin_env_written)"
fi
# ---------------------------------------------------------------------------
# 4. 密钥（security-spec §6.4.1 清单）
#    Ed25519 用 openssl genpkey（OpenSSL ≥1.1.1）；
#    无 openssl 时回退 `go run ./deploy/keygen`（等价实现，见该文件注释）。
#    已存在的密钥绝不覆盖 —— 轮换是独立流程，不能由安装脚本隐式触发。
# ---------------------------------------------------------------------------
if [ "$SKIP_KEYS" -eq 0 ]; then
  log "生成密钥到 $ETC/keys（已存在的跳过）"

  if command -v openssl >/dev/null 2>&1; then
    if [ ! -s "$ETC/keys/jwt_sign_key.pem" ]; then
      openssl genpkey -algorithm ED25519 -out "$ETC/keys/jwt_sign_key.pem" 2>/dev/null
      log "  jwt_sign_key.pem (Ed25519)"
    fi
    if [ ! -s "$ETC/keys/admin_jwt_key.pem" ]; then
      openssl genpkey -algorithm ED25519 -out "$ETC/keys/admin_jwt_key.pem" 2>/dev/null
      log "  admin_jwt_key.pem (Ed25519，管理端独立)"
    fi
    for name in ipc_key hmac_key pii_key phone_lookup_key download_key upload_secret audit_chain_key; do
      if [ ! -s "$ETC/keys/$name" ]; then
        openssl rand -hex 32 > "$ETC/keys/$name"
        log "  $name (32B hex)"
      fi
    done
    if [ ! -s "$ETC/keys/backup.key" ]; then
      openssl rand -hex 32 > "$ETC/keys/backup.key"
      log "  backup.key (备份加密口令)"
    fi
  else
    warn "未找到 openssl，回退到 Go keygen（go run ./deploy/keygen）"
    command -v go >/dev/null 2>&1 || die "openssl 与 go 均不可用：请先安装 openssl（退出码 78）"
    ( cd "$REPO_DIR" && go run ./deploy/keygen -dir "$ETC/keys" )
  fi

  # 密钥文件按矩阵：私钥 0640 root:ufot；对称密钥与备份口令 0600
  # 密钥必须由服务账号（ufot）拥有：二进制以 User=ufot 运行，属主为 root
  # 时 0600 文件不可读，chatd 启动即失败（实测：read hmac key permission denied）。
  # 0600 保证只有服务账号可读，root 仍可访问。
  chown ufot:ufot "$ETC"/keys/*.pem 2>/dev/null || true
  chmod 0640 "$ETC"/keys/*.pem 2>/dev/null || true
  chown ufot:ufot "$ETC/keys"/* 2>/dev/null || true
  chmod 0600 "$ETC/keys/ipc_key" "$ETC/keys/hmac_key" "$ETC/keys/pii_key" \
             "$ETC/keys/phone_lookup_key" "$ETC/keys/download_key" \
             "$ETC/keys/upload_secret" "$ETC/keys/audit_chain_key" "$ETC/keys/backup.key" 2>/dev/null || true

  if command -v openssl >/dev/null 2>&1 && [ -s "$ETC/keys/jwt_sign_key.pem" ]; then
    fp=$(openssl pkey -in "$ETC/keys/jwt_sign_key.pem" -pubout 2>/dev/null | openssl dgst -sha256 2>/dev/null | awk '{print $NF}' || true)
    [ -n "${fp:-}" ] && log "  jwt_sign_key 指纹: $fp"
  fi

  # 备份脚本的文档化接口：/etc/ufot/backup.key → keys/backup.key（同一份密钥）
  ln -sfn keys/backup.key "$ETC/backup.key"
  chown -h root:root "$ETC/backup.key"
else
  log "跳过密钥生成（--skip-keys）"
fi

# ---------------------------------------------------------------------------
# 5. 配置（已存在不覆盖）
# ---------------------------------------------------------------------------
log "安装配置文件"

install_cfg() {
  _src="$1"; _dst="$2"; _mode="$3"
  if [ -f "$_dst" ]; then
    log "  $_dst 已存在，保持不变（升级请手工 merge）"
  else
    install -m "$_mode" -o root -g ufot "$_src" "$_dst"
    log "  安装 $_dst"
  fi
}

install_cfg "$SCRIPT_DIR/ufot.toml" "$ETC/ufot.toml" 0640

# --domain actually lands in public_origin: the previous version only printed
# "recorded" and left the config untouched, so a public deployment silently ran
# with an empty public_origin (same-origin checks and SecureCookie decisions
# then take the lenient branch).
if [ -n "$DOMAIN" ]; then
  case "$DOMAIN" in
    https://*) ;;
    http://*) warn "public_origin 使用 http://，生产请用 https://" ;;
    *) die "--domain 需要带 scheme 的 URL（例如 https://chat.example.com）" ;;
  esac
  # 白名单校验：禁止 | & " ` 空格/换行 等 sed 元字符与路径（防止 sed 注入/TOML 破坏）。
  if ! printf '%s' "$DOMAIN" | grep -Eq '^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'; then
    die "--domain 含非法字符或畸形（只允许 http(s)://host[:port]）"
  fi
  if [ -f "$ETC/ufot.toml" ]; then
    if grep -q '^[[:space:]]*public_origin[[:space:]]*=' "$ETC/ufot.toml"; then
      # 用 awk -v 按字面写入（DOMAIN 已过白名单，不进入 sed 表达式）。
      ( umask 077; awk -v v="$DOMAIN" 'BEGIN{FS=OFS=""} /^[[:space:]]*public_origin[[:space:]]*=/{print "public_origin = \"" v "\""; next} {print}' \
        "$ETC/ufot.toml" > "$ETC/ufot.toml.tmp" )
      chmod 0640 "$ETC/ufot.toml.tmp"
      chown root:ufot "$ETC/ufot.toml.tmp" 2>/dev/null || true
      mv -f "$ETC/ufot.toml.tmp" "$ETC/ufot.toml"
      ok "  public_origin = $DOMAIN"
    else
      printf '\npublic_origin = "%s"\n' "$DOMAIN" >> "$ETC/ufot.toml"
      ok "  public_origin = $DOMAIN"
    fi
  fi
fi
install_cfg "$SCRIPT_DIR/policy.json"   "$ETC/policy.json"   0640
install -m 0640 -o root -g ufot "$SCRIPT_DIR/Caddyfile" "$ETC/Caddyfile.reference"

# 当前 chatd 骨架从工作目录读 config/chatd.toml；用相对符号链接指向正式配置。
# WorkingDirectory=/etc/ufot，因此 config/chatd.toml → ../ufot.toml。
ln -sfn ../ufot.toml "$ETC/config/chatd.toml"

# ---------------------------------------------------------------------------
# 6. 后端二进制（release layout: releases/<ver> + current 符号链接）
# ---------------------------------------------------------------------------
log "安装后端二进制"

BOOT="$PREFIX/releases/bootstrap"
installed_bin=0
# 唯一规范布局：发布包与源码构建都把二进制放 bin/（与 release.sh 的
# $1/bin/chatd 与 current/bin 符号链接一致）。历史包根/dist 查找已移除，
# 避免"包根 vs bin/"不一致导致换版后 switch_to 找不到二进制。
for b in chatd chatd-pg; do
  src=""
  [ -f "$REPO_DIR/bin/$b" ] && src="$REPO_DIR/bin/$b"
  [ -z "$src" ] && [ -f "$REPO_DIR/dist/bin/$b" ] && src="$REPO_DIR/dist/bin/$b"
  if [ -n "$src" ]; then
    install -m 0755 -o root -g root "$src" "$BOOT/bin/$b"
    log "  安装 $b"
    [ "$b" = "chatd" ] && installed_bin=1
  fi
done
if [ "$installed_bin" -eq 0 ]; then
  die "未找到 bin/chatd（查找过 $REPO_DIR/bin/chatd 与 $REPO_DIR/dist/bin/chatd）—— 包损坏或未构建"
fi

# 备份/恢复脚本安装到 $PREFIX/deploy（ufot-backup.service 的 ExecStart）。
install -d -m 0755 "$PREFIX/deploy" "$PREFIX/deploy/lib"
for f in backup.sh restore.sh; do
  if [ -f "$SCRIPT_DIR/$f" ]; then install -m 0755 "$SCRIPT_DIR/$f" "$PREFIX/deploy/$f"; fi
done
[ -f "$SCRIPT_DIR/lib/output.sh" ] && install -m 0644 "$SCRIPT_DIR/lib/output.sh" "$PREFIX/deploy/lib/output.sh"
# ufotctl 若随包提供则安装到 bin（audit-verify timer 用）；缺失时不启用对应 timer。
if [ -f "$REPO_DIR/bin/ufotctl" ]; then
  install -m 0755 -o root -g root "$REPO_DIR/bin/ufotctl" "$BOOT/bin/ufotctl"
fi
# current / bin 全部用符号链接，发布只切换 current（原子 rename）
ln -sfn releases/bootstrap "$PREFIX/current"
if [ -e "$PREFIX/bin" ] && [ ! -L "$PREFIX/bin" ]; then
  mv "$PREFIX/bin" "$PREFIX/bin.pre-symlink.$$"
  warn "已把真实目录 $PREFIX/bin 移到 $PREFIX/bin.pre-symlink.$$"
fi
ln -sfn current/bin "$PREFIX/bin"

# ---------------------------------------------------------------------------
# 7. systemd units 与 journald 配额
# ---------------------------------------------------------------------------
log "安装 systemd unit"

UNIT_DIR="${UFOT_UNIT_DIR:-/etc/systemd/system}"
JOURNALD_DIR="${UFOT_JOURNALD_DIR:-/etc/systemd/journald.conf.d}"
install -d -m 0755 -o root -g root "$UNIT_DIR"
install -m 0644 -o root -g root "$SCRIPT_DIR/systemd/ufot.service" "$UNIT_DIR/ufot.service"
log "  ufot.service → $UNIT_DIR"
# 备份与审计链校验调度（罪 12.5/12.7：此前只能手跑或自行加 cron）
for u in ufot-backup.service ufot-backup.timer ufot-audit-verify.service ufot-audit-verify.timer; do
  if [ -f "$SCRIPT_DIR/systemd/$u" ]; then
    install -m 0644 -o root -g root "$SCRIPT_DIR/systemd/$u" "$UNIT_DIR/$u"
    log "  $u → $UNIT_DIR"
  fi
done

install -d -m 0755 -o root -g root "$JOURNALD_DIR"
install -m 0644 -o root -g root "$SCRIPT_DIR/journald/ufot.conf" "$JOURNALD_DIR/ufot.conf"
# ---------------------------------------------------------------------------
# 8. 生效
# ---------------------------------------------------------------------------
if ! command -v systemctl >/dev/null 2>&1; then
  warn "systemctl 不可用：跳过 daemon-reload/启动（容器或非 systemd 环境）"
elif [ "$START" -eq 1 ]; then
  log "daemon-reload + enable --now"
  systemctl daemon-reload
  systemctl try-restart systemd-journald >/dev/null 2>&1 || true
  systemctl enable --now ufot.service
  # 备份 + 审计链校验 timer（timer 单元 enable；service 由 timer 拉起）
  systemctl enable --now ufot-backup.timer 2>/dev/null \
    || warn "ufot-backup.timer 启用失败（检查 unit 是否安装）"
  if [ -x "$PREFIX/current/bin/ufotctl" ] && grep -q '^UFOT_COLD_DSN=.' "$ETC/env" 2>/dev/null; then
    systemctl enable --now ufot-audit-verify.timer 2>/dev/null \
      || warn "ufot-audit-verify.timer 启用失败（检查冷库 DSN 与 unit）"
  else
    warn "未配置 UFOT_COLD_DSN 或未安装 ufotctl：跳过 ufot-audit-verify.timer（审计链校验未启用）"
    systemctl disable --now ufot-audit-verify.timer 2>/dev/null || true
  fi
  if [ ! -x "$PREFIX/deploy/backup.sh" ]; then
    die "备份脚本未安装到 $PREFIX/deploy/backup.sh（ufot-backup.timer 将失败）"
  fi
  sleep 1
  systemctl --no-pager --lines=0 status ufot.service 2>/dev/null | head -5 || true
else
  log "已跳过启动（--no-start）"
  systemctl daemon-reload 2>/dev/null || true
fi

# ---------------------------------------------------------------------------
# 9. 红线自检：other 位不得有 rwx（security-spec §6.2）
# ---------------------------------------------------------------------------
violations=$(find "$ETC" "$STATE" ! -type l -perm /o+rwx 2>/dev/null || true)
if [ -n "$violations" ]; then
  warn "以下路径对 other 开放（违反 security-spec §6.2 红线）："
  printf '%s\n' "$violations"
  exit 1
fi

# ---------------------------------------------------------------------------
# 10. 后续步骤
# ---------------------------------------------------------------------------
cat <<EOF

安装完成（embedded-only）

下一步：
  1. 编辑 $ETC/ufot.toml
       - public_origin = https://你的域名
       - cold_dsn      = postgres://...（冷库）
       - listen/admin_listen 保持仅监听 127.0.0.1
  2. 编辑 $ETC/policy.json（保留天数/归档 cron/备份 cron/限流），改完：
       systemctl reload ufot
  3. 配置 Caddy（参考 $ETC/Caddyfile.reference）：
       UFOT_DOMAIN=chat.example.com
       把 /api/admin/* 的 remote_ip 白名单改成你的运维出口 IP
  4. 防火墙只放行 22 / 80 / 443（security-spec §6.3 红线）
  5. 首次登录管理后台后立即：开启 TOTP、核对 IP 白名单；审计链校验已由
     ufot-audit-verify.timer 每小时自动执行（ufotctl audit-verify）
  6. 自检：ufotctl status && journalctl -u ufot -n 50 --no-pager

升级与回滚：deploy/release.sh（保留 current/last 两个 release 目录）
备份：deploy/backup.sh（ufot-backup.timer 每日自动执行）
恢复：deploy/restore.sh（--list / --latest --target PATH；绝不覆盖运行中热库，
      恢复产物核对 integrity 后手动替换并重启服务）
EOF
