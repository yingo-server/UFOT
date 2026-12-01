package authn

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
)

// newJTI 生成 128bit 随机 jti（security-spec §2.1 claims 最小集）。
//
// crypto/rand 失败属于不可恢复环境错误：返回时间无关的零值会让所有 token
// 撞 jti——但库代码不应 panic（进程崩溃 ≠ 可观测的失败），改为返回 error，
// 由签发方转成 500。
func newJTI() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("authn: crypto/rand unavailable: %w", err)
	}
	return hex.EncodeToString(b[:]), nil
}
