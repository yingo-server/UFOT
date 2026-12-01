package main

// testtimeout_test.go —— 测试等待上限的统一入口（8.19：硬编码 5-8s 会在
// CI 慢机器上 flaky）。
//
// 过去各测试把 5s/6s/8s 写死在调用点：CI 机器稍慢就被判失败，而快机器上
// 这些上限又毫无意义。现在统一走 testTimeout()：默认 30s，可用环境变量
// UFOT_TEST_TIMEOUT（秒）覆盖——需要复现"慢机器超时"时把它调小即可。

import (
	"os"
	"strconv"
	"time"
)

// testTimeout 返回单次等待/握手/读帧的默认上限。
func testTimeout() time.Duration {
	if v := os.Getenv("UFOT_TEST_TIMEOUT"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return time.Duration(n) * time.Second
		}
	}
	return 30 * time.Second
}
