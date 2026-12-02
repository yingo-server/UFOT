// sampler.go — 同 key 日志采样器（5.19 / 罪 7.18）：前 3 条全记，
// 之后按 2 的幂采样（第 4、8、16…条），每 30s 计数折半衰减。
//
// 直接从 router.go 的 OnDrop 逻辑迁移而来，零依赖、goroutine-safe。
// 调用方只需每来一条同 key 事件调一次 ShouldLog(key)，返回 true 才写日志。
package log

import (
	"sync"
	"time"
)

// Sampler 按 key 聚合的日志采样器。零值可用（lazy 初始化）。
type Sampler struct {
	mu      sync.Mutex
	counts  map[string]int
	lastRun time.Time
	period  time.Duration
}

// NewSampler 构造采样器（period <= 0 时用默认 30s）。
func NewSampler(period time.Duration) *Sampler {
	if period <= 0 {
		period = 30 * time.Second
	}
	return &Sampler{counts: map[string]int{}, lastRun: time.Now(), period: period}
}

// ShouldLog 报告第 n 次同 key 事件是否应记录：前 3 条全记；之后只有
// 2 的幂次（4、8、16…）才记。每次调用同时推进内部计数。
func (s *Sampler) ShouldLog(key string) bool {
	if s.counts == nil {
		s.counts = map[string]int{}
		s.lastRun = time.Now()
		s.period = 30 * time.Second
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.decay()
	n := s.counts[key] + 1
	s.counts[key] = n
	if n <= 3 {
		return true
	}
	return n&(n-1) == 0
}

// Count 返回当前 key 的采样计数（衰减后，诊断用）。
func (s *Sampler) Count(key string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.decay()
	return s.counts[key]
}

// decay 每 period 把所有计数折半；归零的 key 删除。调用方已持 mu。
func (s *Sampler) decay() {
	now := time.Now()
	if s.lastRun.IsZero() {
		s.lastRun = now
	}
	if now.Sub(s.lastRun) < s.period {
		return
	}
	elapsed := now.Sub(s.lastRun)
	s.lastRun = now
	// 跨过 k 个 period 就折半 k 次（长时间空闲不会让一次突发全量灌入）。
	steps := int(elapsed / s.period)
	for k, n := range s.counts {
		for i := 0; i < steps; i++ {
			n /= 2
		}
		if n <= 0 {
			delete(s.counts, k)
		} else {
			s.counts[k] = n
		}
	}
}
