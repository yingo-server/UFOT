package main

// wire_keys.go: extracted from wire.go (verbatim).

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
	"os"
	"path/filepath"
	"strings"
)

// isProduction reports whether the deployment must NOT auto-generate secrets.
// Production is defined as APP_ENV != "dev" AND an HTTPS public origin: a
// localhost dev run (APP_ENV=dev) or a plain http origin stays in the lenient
// first-boot convenience mode. In production a missing key file is a startup
// error (exit 1), never a silent auto-generation.
func isProduction(cfg *config) bool {
	if cfg == nil {
		return false
	}
	if strings.TrimSpace(os.Getenv("APP_ENV")) == "dev" {
		return false
	}
	return strings.HasPrefix(strings.TrimSpace(cfg.PublicOrigin), "https://")
}

// loadOrCreateSigningKey reads an Ed25519 PKCS#8 PEM private key. When the file
// is absent a fresh key is generated and written 0600 (first boot convenience;
// production provisions it with deploy/keygen and never regenerates it).
// When prod is set, a missing file is a hard error instead of auto-generation.
func loadOrCreateSigningKey(path string, lg *log.Logger, prod bool) (ed25519.PrivateKey, error) {
	body, err := os.ReadFile(path)
	if err == nil {
		key, perr := parsePrivateKey(body)
		if perr != nil {
			return nil, fmt.Errorf("parse signing key %s: %w", path, perr)
		}
		return key, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read signing key %s: %w", path, err)
	}
	if prod {
		return nil, fmt.Errorf("signing key %s is missing in production: provision it with deploy/keygen (refusing to auto-generate a secret in production)", path)
	}
	_, priv, gerr := ed25519.GenerateKey(rand.Reader)
	if gerr != nil {
		return nil, fmt.Errorf("generate signing key: %w", gerr)
	}
	der, merr := x509.MarshalPKCS8PrivateKey(priv)
	if merr != nil {
		return nil, fmt.Errorf("marshal signing key: %w", merr)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, fmt.Errorf("mkdir key dir: %w", err)
	}
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		return nil, fmt.Errorf("write signing key %s: %w", path, err)
	}
	if lg != nil {
		lg.Warn("generated a new Ed25519 signing key (provision one before production)", "path", path)
	}
	return priv, nil
}

func parsePrivateKey(body []byte) (ed25519.PrivateKey, error) {
	if block, _ := pem.Decode(body); block != nil {
		key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, err
		}
		ed, ok := key.(ed25519.PrivateKey)
		if !ok {
			return nil, errors.New("not an Ed25519 private key")
		}
		return ed, nil
	}
	// Raw forms: 32-byte seed or 64-byte private key (optionally hex).
	trimmed := strings.TrimSpace(string(body))
	if raw, err := hex.DecodeString(trimmed); err == nil {
		switch len(raw) {
		case ed25519.SeedSize:
			return ed25519.NewKeyFromSeed(raw), nil
		case ed25519.PrivateKeySize:
			return ed25519.PrivateKey(raw), nil
		}
	}
	switch len(body) {
	case ed25519.SeedSize:
		return ed25519.NewKeyFromSeed(body), nil
	case ed25519.PrivateKeySize:
		return ed25519.PrivateKey(body), nil
	}
	return nil, errors.New("unsupported key format (want PKCS#8 PEM, 32-byte seed or 64-byte key)")
}

// loadOrCreateHMACKey reads the identifier index key (hex or raw). A missing
// file is generated and stored 0600 next to the JWT key. This key is separate
// from the signing key by design (security-spec §5.3: HMAC key != crypto key).
// When prod is set, a missing file is a hard error instead of auto-generation.
func loadOrCreateHMACKey(path string, lg *log.Logger, prod bool) ([]byte, error) {
	body, err := os.ReadFile(path)
	if err == nil {
		key, perr := decodeKeyBytes(body)
		if perr != nil {
			return nil, fmt.Errorf("parse hmac key %s: %w", path, perr)
		}
		return key, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read hmac key %s: %w", path, err)
	}
	if prod {
		return nil, fmt.Errorf("hmac key %s is missing in production: provision it with deploy/keygen (refusing to auto-generate a secret in production)", path)
	}
	key := make([]byte, 32)
	if _, rerr := rand.Read(key); rerr != nil {
		return nil, fmt.Errorf("generate hmac key: %w", rerr)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, fmt.Errorf("mkdir key dir: %w", err)
	}
	if err := os.WriteFile(path, []byte(hex.EncodeToString(key)+"\n"), 0o600); err != nil {
		return nil, fmt.Errorf("write hmac key %s: %w", path, err)
	}
	if lg != nil {
		lg.Warn("generated a new identifier HMAC key (provision one before production)", "path", path)
	}
	return key, nil
}

func decodeKeyBytes(body []byte) ([]byte, error) {
	if raw, err := hex.DecodeString(strings.TrimSpace(string(body))); err == nil && len(raw) >= 16 {
		return raw, nil
	}
	raw := []byte(strings.TrimRight(string(body), "\r\n"))
	if len(raw) < 16 {
		return nil, errors.New("key too short (want >= 16 bytes)")
	}
	// Normalize to 32 bytes so exported key files are interchangeable.
	sum := sha256.Sum256(raw)
	return sum[:], nil
}
