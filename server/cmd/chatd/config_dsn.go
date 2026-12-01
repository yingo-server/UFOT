package main

// config_dsn.go: validation for the UFOT_COLD_DSN environment override
// (罪 12.19: the injected DSN was trusted verbatim; a typo or an unrelated
// env value silently disabled the cold store at runtime instead of failing
// at startup with a precise message). Deliberately a *format* check only —
// reachability stays with doctor (`ufotctl doctor` probes TCP), and the
// process must not dial the network during assembly.

import (
	"fmt"
	"net/url"
	"strings"
)

// validateColdDSN checks the DSN shape without connecting:
//
//	postgres://user[:pass]@host[:port][/db][?options]   (URL form)
//	postgresql://...
//	host=... port=... user=... dbname=... sslmode=...   (keyword form)
//	host=/run/postgresql dbname=ufot                    (unix socket)
//
// An empty DSN is valid here (the cold store is optional); callers gate on
// non-empty before invoking this.
func validateColdDSN(dsn string) error {
	dsn = strings.TrimSpace(dsn)
	if dsn == "" {
		return nil
	}
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		u, err := url.Parse(dsn)
		if err != nil {
			return fmt.Errorf("malformed DSN URL: %v", err)
		}
		if u.Host == "" || u.Hostname() == "" {
			return fmt.Errorf("URL DSN has no host (got %q)", redactDSN(dsn))
		}
		return nil
	}
	// Keyword form: at least host/hostaddr (or a unix socket path) must be
	// present; everything else is driver territory.
	for _, f := range strings.Fields(dsn) {
		k, v, ok := strings.Cut(f, "=")
		if !ok {
			return fmt.Errorf("keyword DSN: %q is not key=value", f)
		}
		switch k {
		case "host", "hostaddr":
			if v == "" {
				return fmt.Errorf("keyword DSN: %s is empty", k)
			}
			return nil
		}
	}
	return fmt.Errorf("keyword DSN has no host/hostaddr (got %q)", redactDSN(dsn))
}

// redactDSN masks anything that looks like a password before the value is
// embedded into an error message (which may end up in journald).
func redactDSN(dsn string) string {
	if i := strings.Index(dsn, "://"); i >= 0 {
		rest := dsn[i+3:]
		if at := strings.LastIndex(rest, "@"); at >= 0 {
			creds := rest[:at]
			if c := strings.Index(creds, ":"); c >= 0 {
				rest = creds[:c] + ":***@" + rest[at+1:]
				return dsn[:i+3] + rest
			}
		}
	}
	return dsn
}
