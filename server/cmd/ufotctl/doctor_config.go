package main

// doctor_config.go: the `config` check for `ufotctl doctor` (罪 12.9: doctor
// inspected the DB/disks/logs but never the config file — a typo'd key that
// makes chatd refuse startup was invisible until the next restart).
//
// The key vocabulary mirrors server/cmd/chatd/config.go (knownConfigKeys /
// reservedConfigKeys). It is duplicated here on purpose: ufotctl must run
// against a chatd of a *different* installed version, so it reports what the
// file looks like against the current known vocabulary rather than importing
// chatd internals. Unknown key ⇒ FAIL (chatd fails closed on it); reserved
// key (accepted but unimplemented) ⇒ WARN; file missing ⇒ SKIP.

import (
	"fmt"
	"strings"
)

// knownTomlKeys: keys chatd implements (see chatd config.go).
var knownTomlKeys = map[string]bool{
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

// reservedTomlKeys: shipped in deploy/ufot.toml but not implemented by the
// current build (accepted with a startup warning).
var reservedTomlKeys = map[string]bool{
	"watchdog_interval_sec":       true,
	"max_devices_per_user":        true,
	"max_upload_bytes":            true,
	"daily_upload_bytes_per_user": true,
}

// doctorConfigPath returns the config file path the doctor inspects.
func doctorConfigPath(e *environment) string {
	if p := strings.TrimSpace(e.getenv("UFOT_CONFIG")); p != "" {
		return p
	}
	return "/etc/ufot/ufot.toml"
}

// parseTopLevelTomlKeys extracts top-level key names from the tiny TOML
// subset chatd accepts (comments, [sections], key = value). Section keys are
// skipped — chatd only validates top-level names. Pure.
func parseTopLevelTomlKeys(body string) (keys []string, malformed []string) {
	inSection := false
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			inSection = true // [section] header: following keys are section body
			continue
		}
		if inSection {
			continue // section body — not validated here
		}
		k, _, ok := strings.Cut(line, "=")
		if !ok {
			continue // continuation values / stray text: chatd's parser judges
		}
		keys = append(keys, strings.TrimSpace(k))
	}
	return keys, malformed
}

// checkConfig validates the deployed ufot.toml against the known key
// vocabulary so a typo (which aborts chatd startup) is caught by doctor
// before it takes the service down at the next restart.
func checkConfig(e *environment) check {
	path := doctorConfigPath(e)
	body, err := e.readFile(path)
	if err != nil {
		return check{Name: "config", Status: checkSkip, Detail: path + ": " + err.Error()}
	}
	keys, _ := parseTopLevelTomlKeys(string(body))
	var unknown, reserved []string
	for _, k := range keys {
		switch {
		case knownTomlKeys[k]:
		case reservedTomlKeys[k]:
			reserved = append(reserved, k)
		default:
			unknown = append(unknown, k)
		}
	}
	switch {
	case len(unknown) > 0:
		return check{Name: "config", Status: checkFail,
			Detail: fmt.Sprintf("%s: %d unknown key(s) — chatd will refuse to start: %s",
				path, len(unknown), strings.Join(unknown, ", "))}
	case len(reserved) > 0:
		return check{Name: "config", Status: checkWarn,
			Detail: fmt.Sprintf("%s: %d key(s) not implemented by this build (ignored at startup): %s",
				path, len(reserved), strings.Join(reserved, ", "))}
	default:
		return check{Name: "config", Status: checkOK,
			Detail: fmt.Sprintf("%s: %d keys, all known", path, len(keys))}
	}
}
