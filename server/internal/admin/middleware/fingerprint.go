package middleware

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
)

var fingerprintKey [32]byte

func init() {
	if _, err := rand.Read(fingerprintKey[:]); err != nil {
		// crypto/rand failure is unrecoverable for security code, but a fixed
		// salt only degrades cross-process unlinkability, not lockout logic.
		copy(fingerprintKey[:], []byte("ufot-admin-fingerprint-key"))
	}
}

// ClientIP extracts the caller address. X-Forwarded-For is honoured only when
// BOTH conditions hold: the deployment explicitly enables TrustProxy AND the
// direct peer (RemoteAddr) is inside a trusted proxy CIDR (default loopback).
// A client that forges XFF from outside the trusted range gets its header
// ignored — the raw peer address is used for lockout/ratelimit fingerprinting.
func ClientIP(r *http.Request, trustProxy bool, trustedCIDRs ...*net.IPNet) string {
	if trustProxy && ipInAny(r.RemoteAddr, trustedCIDRs) {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if first != "" {
				return first
			}
		}
		if xr := strings.TrimSpace(r.Header.Get("X-Real-IP")); xr != "" {
			return xr
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// ipInAny reports whether host:port's IP falls inside one of the CIDRs.
// A nil/empty CIDR list denies proxy trust (fail-closed).
func ipInAny(hostPort string, cidrs []*net.IPNet) bool {
	if len(cidrs) == 0 {
		return false
	}
	host, _, err := net.SplitHostPort(hostPort)
	if err != nil {
		host = hostPort
	}
	ip := net.ParseIP(strings.TrimSpace(host))
	if ip == nil {
		return false
	}
	for _, c := range cidrs {
		if c != nil && c.Contains(ip) {
			return true
		}
	}
	return false
}

// Fingerprint derives a stable, non-reversible source identity from
// IP + normalized User-Agent. It is used as the second lockout dimension
// (A-1: 账号+来源指纹双计数). Raw IPs are never stored in limiter maps.
func Fingerprint(r *http.Request, trustProxy bool, trustedCIDRs ...*net.IPNet) string {
	ip := ClientIP(r, trustProxy, trustedCIDRs...)
	ua := normalizeUA(r.UserAgent())
	mac := hmac.New(sha256.New, fingerprintKey[:])
	mac.Write([]byte(ip))
	mac.Write([]byte{0})
	mac.Write([]byte(ua))
	return hex.EncodeToString(mac.Sum(nil))[:16]
}

func normalizeUA(ua string) string {
	ua = strings.ToLower(ua)
	ua = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, ua)
	ua = strings.Join(strings.Fields(ua), " ")
	if len(ua) > 160 {
		ua = ua[:160]
	}
	return ua
}
