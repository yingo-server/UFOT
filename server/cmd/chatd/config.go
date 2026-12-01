package main

// config.go: the chatd configuration (config/chatd.toml, a deliberately tiny
// TOML subset: comments, [sections], key = value with strings/bools/ints).
// No third-party TOML dependency: the file is small, owned by this binary, and
// unknown keys fail startup (typo detection): the loader errors on unrecognized keys instead of silently ignoring them.

import (
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
)

// config is the effective chatd configuration (file + defaults).
type config struct {
	Mode            string // embedded (default) | split (not built here)
	Listen          string // user HTTP+WS listen address
	AdminListen     string // admin HTTP listen address (bridge AdminAPI: /admin/inject)
	AdminRESTListen string // admin REST listen address (/api/v1/*) — loopback only
	PublicOrigin    string // e.g. https://chat.example.com
	// CORSMode: "allow_any"（默认，独立前端）/ "allow_list" / "off"。
	CORSMode string
	// CORSOrigins: allow_list 模式下的额外 Origin（逗号分隔）。
	CORSOrigins []string
	// CookieSameSite: "lax"(默认) | "none"（独立托管前端跨站携带 Cookie 时用，
	// 仅 https public_origin 下合法——违例启动即失败）。
	CookieSameSite string
	// 可选 TLS 证书对（listen 直接 https 时用；部署方管理证书与续期）。
	TLSCertFile string
	TLSKeyFile  string
	// AllowAnyOrigin: WS 握手放行任意 Origin（独立前端默认 true）。
	AllowAnyOrigin bool

	HotDB   string // SQLite hot database
	AdminDB string // SQLite admin database (separate file, least privilege)
	ColdDSN string // PostgreSQL DSN (parsed, not connected in this build)
	// RequireAuditStore makes a missing cold store a startup failure. When
	// false (default) a coldDB==nil deployment starts but logs an ERROR: audit
	// events will not persist. When true, startup aborts unless a cold DB with
	// a registered driver is available.
	RequireAuditStore bool
	PolicyPath        string // policy.json
	JWTKeyPath        string // Ed25519 PKCS#8 PEM
	PIIKeyPath        string // phone_lookup_key (hex) — identifier HMAC index key
	MediaDir          string

	LogLevel string

	// ShutdownTimeout bounds the whole SIGTERM drain (usergw → pipe → bridge).
	ShutdownTimeout int // seconds

	AccessTTLSec  int
	RefreshTTLSec int
	DevOTP        bool

	// RateLimitEnabled=false 放大 WS 限流到实际上无限——仅供压测/容量测试
	// 使用（测「带载极限」而非「攻击面」）。生产配置绝不可置 false。
	RateLimitEnabled bool

	// Flags are the boot-time feature-flag defaults written into the hot DB
	// and served to clients (SIGHUP re-publishes them).
	Flags map[string]string

	// TurnURL 是自建 TURN 地址（turn:/turns:），仅管理面 TURN 自检用
	//（OPS-2：admin diagnostics ProbeTURN；空 = 自检返回"未配置"）。
	TurnURL string

	// ProvidersPath 是供应商 webhook 配置文件路径（OPS-2：authsvc 适配器；
	// 空/缺失 = 通道保持 fail-closed，不发送、不 panic）。
	ProvidersPath string

	// MetricsListen 是 Prometheus 抓取监听地址（罪 7.3：此前是幽灵配置，
	// 现由 internal/pkg/metrics 提供 /metrics 文本端点）。空 = 不启动。
	MetricsListen string

	// JWTKid 是 token header 的期望 kid（罪 12.8：此前硬编码 "k1"）。签发与
	// 验签两侧使用同一值；密钥轮换时改配置即切换，旧 kid 的 token 会被验签
	// 端拒绝。空 = 不写入/不校验 kid（兼容存量 token）。
	JWTKid string
}

func defaultConfig() *config {
	return &config{
		Mode:            "embedded",
		Listen:          "127.0.0.1:8080",
		AdminListen:     "127.0.0.1:7780",
		AdminRESTListen: "127.0.0.1:7781",
		PublicOrigin:    "",
		// Backend-only deployment: the UI is a separate program, so the
		// service answers any origin by default. Both knobs exist to tighten
		// the posture back down (allow_list / off).
		CORSMode:        "allow_any",
		AllowAnyOrigin:  true,
		HotDB:           "./data/chatd.db",
		AdminDB:         "./data/admin.db",
		ColdDSN:         "",
		PolicyPath:      "./config/policy.json",
		JWTKeyPath:      "./data/keys/jwt_sign_key.pem",
		PIIKeyPath:      "", // derived: sibling of JWTKeyPath → phone_lookup_key
		MediaDir:        "./data/media",
		LogLevel:        "info",
		ShutdownTimeout: 30,
		AccessTTLSec:    900,
		RefreshTTLSec:   30 * 24 * 3600,
		DevOTP:          false,
		// Rate limiting is ON by default: flipping it off is a capacity-test
		// switch, never a production setting (security-spec §1 红线).
		RateLimitEnabled: true,
		Flags:            map[string]string{},
	}
}

// parseBool parses a TOML boolean. The old `v == "true"` comparison silently
// turned "True"/"TRUE"/"1" into false — a typo in a security switch (e.g.
// rate_limit_enabled) then disabled the limiter without any warning.
// strconv.ParseBool accepts 1/t/T/TRUE/true/True/0/f/F/FALSE/false/False.
// An unparseable value is an ERROR (fail closed): a broken boolean must stop
// startup, never silently default to false.
func parseBool(v string) (bool, error) {
	b, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return false, fmt.Errorf("invalid boolean %q (want true/false)", v)
	}
	return b, nil
}

// knownConfigKeys is the set of top-level keys chatd understands. A key that
// is not in this set is almost always a typo; silently ignoring it means the
// operator believes a hardening switch is on while it is not (the 罪 5.10
// class of bug). Unknown keys are therefore a startup error.
//
// reservedConfigKeys are keys that appear in shipped deployment templates
// (deploy/ufot.toml) but are not implemented by this binary yet. They are
// accepted (so an existing deployment file keeps booting) but reported as a
// warning at startup — never silently ignored.
var knownConfigKeys = map[string]bool{
	"mode": true, "listen": true, "admin_listen": true, "admin_rest_listen": true,
	"public_origin": true, "cors_mode": true, "cors_origins": true,
	"cookie_same_site": true, "tls_cert": true, "tls_key": true,
	"allow_any_origin": true, "hot_db": true, "admin_db": true, "cold_dsn": true,
	"require_audit_store": true, "policy_path": true, "jwt_key_path": true,
	"pii_hmac_key_path": true, "phone_lookup_key_path": true, "media_dir": true,
	"log_level": true, "rate_limit_enabled": true, "dev_otp": true,
	"shutdown_timeout_sec": true, "access_ttl_sec": true, "refresh_ttl_sec": true,
	"providers_path": true, "turn_url": true, "metrics_listen": true,
	"jwt_kid": true,
}

var reservedConfigKeys = map[string]bool{
	"watchdog_interval_sec": true,
	"max_devices_per_user":  true, "max_upload_bytes": true,
	"daily_upload_bytes_per_user": true,
}

// loadConfig reads path. A missing file is not an error (all defaults), which
// keeps `chatd` runnable from a checkout; a malformed file is (exit 1).
func loadConfig(path string) (*config, error) {
	cfg := defaultConfig()
	body, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return cfg, nil
		}
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	doc, err := parseTOML(string(body))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}

	for k, v := range doc.top {
		if !knownConfigKeys[k] {
			if reservedConfigKeys[k] {
				// Known-but-unimplemented (shipped deployment templates):
				// accepted so the file keeps booting, but reported loudly.
				fmt.Fprintf(os.Stderr, "chatd: config %s: key %q is not implemented by this build (ignored)\n", path, k)
				continue
			}
			// Unknown key = almost certainly a typo. Failing closed here is
			// the whole point: a silently ignored hardening switch (e.g.
			// "rate_limit_enabeld = false") is worse than a failed startup.
			return nil, fmt.Errorf("%s: unknown config key %q (typo? known keys: %s)",
				path, k, strings.Join(sortedBoolKeys(knownConfigKeys), ", "))
		}
		switch k {
		case "mode":
			cfg.Mode = v
		case "listen":
			cfg.Listen = v
		case "admin_listen":
			cfg.AdminListen = v
		case "admin_rest_listen":
			cfg.AdminRESTListen = v
		case "public_origin":
			cfg.PublicOrigin = v
		case "cors_mode":
			cfg.CORSMode = v
		case "cors_origins":
			for _, o := range strings.Split(v, ",") {
				if o = strings.TrimSpace(o); o != "" {
					cfg.CORSOrigins = append(cfg.CORSOrigins, o)
				}
			}
		case "cookie_same_site":
			cfg.CookieSameSite = v
		case "tls_cert":
			cfg.TLSCertFile = v
		case "tls_key":
			cfg.TLSKeyFile = v
		case "allow_any_origin":
			b, err := parseBool(v) // 布尔统一走 parseBool（大小写/别名）
			if err != nil {
				return nil, fmt.Errorf("%s: allow_any_origin: %w", path, err)
			}
			cfg.AllowAnyOrigin = b
		case "hot_db":
			cfg.HotDB = v
		case "admin_db":
			cfg.AdminDB = v
		case "cold_dsn":
			cfg.ColdDSN = v
		case "require_audit_store":
			b, err := parseBool(v)
			if err != nil {
				return nil, fmt.Errorf("%s: require_audit_store: %w", path, err)
			}
			cfg.RequireAuditStore = b
		case "policy_path":
			cfg.PolicyPath = v
		case "jwt_key_path":
			cfg.JWTKeyPath = v
		case "pii_hmac_key_path", "phone_lookup_key_path":
			cfg.PIIKeyPath = v
		case "media_dir":
			cfg.MediaDir = v
		case "log_level":
			cfg.LogLevel = v
		case "rate_limit_enabled":
			b, err := parseBool(v)
			if err != nil {
				return nil, fmt.Errorf("%s: rate_limit_enabled: %w", path, err)
			}
			cfg.RateLimitEnabled = b
		case "dev_otp":
			b, err := parseBool(v)
			if err != nil {
				return nil, fmt.Errorf("%s: dev_otp: %w", path, err)
			}
			cfg.DevOTP = b
		case "shutdown_timeout_sec":
			n, e := strconv.Atoi(v)
			if e != nil || n <= 0 {
				return nil, fmt.Errorf("%s: shutdown_timeout_sec: invalid positive integer %q", path, v)
			}
			cfg.ShutdownTimeout = n
		case "access_ttl_sec":
			n, e := strconv.Atoi(v)
			if e != nil || n <= 0 {
				return nil, fmt.Errorf("%s: access_ttl_sec: invalid positive integer %q", path, v)
			}
			cfg.AccessTTLSec = n
		case "refresh_ttl_sec":
			n, e := strconv.Atoi(v)
			if e != nil || n <= 0 {
				return nil, fmt.Errorf("%s: refresh_ttl_sec: invalid positive integer %q", path, v)
			}
			cfg.RefreshTTLSec = n
		case "providers_path":
			cfg.ProvidersPath = v
		case "metrics_listen":
			cfg.MetricsListen = v
		case "turn_url":
			cfg.TurnURL = v
		case "jwt_kid":
			cfg.JWTKid = v
		}
	}
	// [feature_flags] section overrides the compiled defaults. Values are
	// strings in TOML; numeric flags (v3_bus_percent) must survive as ints,
	// so we keep the raw string and let the flag loader coerce it — a bool
	// conversion here silently turned v3_bus_percent=100 into false.
	if sec, ok := doc.sections["feature_flags"]; ok {
		for k, v := range sec {
			cfg.Flags[k] = v
		}
	}
	if cfg.PIIKeyPath == "" {
		cfg.PIIKeyPath = defaultPIIKeyPath(cfg.JWTKeyPath)
	}
	return cfg, nil
}

// sortedBoolKeys returns the sorted key list of m (stable error messages).
func sortedBoolKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func defaultPIIKeyPath(jwtPath string) string {
	dir := "."
	if i := strings.LastIndexByte(jwtPath, '/'); i >= 0 {
		dir = jwtPath[:i]
	}
	return dir + "/phone_lookup_key"
}

// tomlDoc is the parsed file: top-level scalars + [section] scalars.
type tomlDoc struct {
	top      map[string]string
	sections map[string]map[string]string
}

func parseTOML(body string) (*tomlDoc, error) {
	doc := &tomlDoc{top: map[string]string{}, sections: map[string]map[string]string{}}
	cur := doc.top
	for i, raw := range strings.Split(body, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			end := strings.IndexByte(line, ']')
			if end < 0 {
				return nil, fmt.Errorf("line %d: unterminated section", i+1)
			}
			name := strings.TrimSpace(line[1:end])
			if name == "" {
				return nil, fmt.Errorf("line %d: empty section name", i+1)
			}
			// 重复 section（罪 7.12）：旧实现静默丢弃前一段的全部键值——
			// 运维把同一节写两次（复制粘贴合并）会丢配置且无任何提示。
			// 改为启动失败（fail-closed），报出冲突行。
			if _, dup := doc.sections[name]; dup {
				return nil, fmt.Errorf("line %d: duplicate section [%s]", i+1, name)
			}
			cur = map[string]string{}
			doc.sections[name] = cur
			continue
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			return nil, fmt.Errorf("line %d: expected key = value", i+1)
		}
		key := strings.TrimSpace(line[:eq])
		val := strings.TrimSpace(line[eq+1:])
		// 注释 strip（罪 7.11）：只在 # 出现在引号外时截断。引号内的
		// "a # b" 是值的一部分，绝不能截。
		val = stripTOMLComment(val)
		val = strings.TrimSpace(val)
		if val == "" {
			return nil, fmt.Errorf("line %d: key %q has no value", i+1, key)
		}
		val = strings.Trim(val, `"'`)
		cur[key] = val
	}
	return doc, nil
}

// stripTOMLComment 截掉引号外的注释。对称扫描双/单引号：引号内 # 不算注释。
func stripTOMLComment(val string) string {
	var inQuote byte
	for i := 0; i < len(val); i++ {
		c := val[i]
		switch {
		case inQuote != 0:
			if c == inQuote {
				inQuote = 0
			}
		case c == '"' || c == '\'':
			inQuote = c
		case c == '#':
			return val[:i]
		}
	}
	return val
}
