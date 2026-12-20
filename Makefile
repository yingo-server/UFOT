# UFOT 构建骨架。目标说明见 docs/architecture.md 实施顺序节与 docs/deploy.md。
SHELL := /bin/bash

PROTO_DIR     := proto
GEN_DIR       := server/internal/proto/gen/chatpb
DIST_DIR      := dist
BIN           := chatd

# 发布包版本号：tag 优先，否则日期。目录名做白名单清洗（release.sh 同规则）。
# 标签优先，其次提交短号。
VERSION ?= $(shell git describe --tags --always 2>/dev/null || date -u +%Y%m%d%H%M%S)
ARCH    ?= $(shell go env GOARCH 2>/dev/null || echo amd64)

.PHONY: proto build test lint kinds release release-all clean importlint

# importlint: enforce docs/bridge-design.md §4.1 import red lines (P0-1).
# Included in lint (therefore CI). Runs standalone too.
importlint:
	@bash scripts/importlint.sh

# proto: 生成 chatpb。无 protoc 时保留仓库内已提交的 wire 兼容实现
# (server/internal/proto/gen/chatpb)，代码照常构建 —— CI 无需预装 protoc。
# 整段必须写在同一个 shell 里：make 的每条 recipe 行是独立 shell，
# `exit 0` 只结束那一行，下一行的 protoc 仍会执行（CI 实测踩到）。
proto:
	@if ! command -v protoc >/dev/null 2>&1 || ! command -v protoc-gen-go >/dev/null 2>&1; then \
		echo "protoc/protoc-gen-go not found: keeping committed chatpb implementation"; \
	else \
		protoc \
			--go_out=server/internal/proto/gen \
			--go_opt=paths=source_relative \
			--go_opt=M$(PROTO_DIR)/chat.proto=github.com/yingo-server/UFOT/$(GEN_DIR) \
			$(PROTO_DIR)/chat.proto; \
	fi

build: proto
	go build ./...

# TEST_P 控制包级并行度（-p）。
#
# 历史：这里写死 -p 1，理由是"每个测试包都会起一个真实 server，并行会抢端口/
# CPU"。但串行化把跨包竞态彻底挡在 CI 之外——-race 在串行测试里几乎测不到
# 跨包数据竞争，等于把 race detector 架空。
#
# 现在：默认按包并行（-p 4，兼顾并发覆盖与小机器的资源占用）。各测试自己
# 用临时端口 / 临时 DB / t.TempDir() 做隔离；sqlite 的并发写测试对
# "database is locked" 做了有界重试（见 store/sqlite 测试）。
# 需要复现串行行为时：make test TEST_P=1。
TEST_P ?= 4

test:
	go test ./... -race -count=1 -p $(TEST_P) -timeout 30m

# test-serial: 串行跑（排查包间干扰时用）。
.PHONY: test-serial
test-serial:
	go test ./... -race -count=1 -p 1 -timeout 30m

lint:
	go vet ./...
	@fmt_out=$$(gofmt -l server/); \
	if [ -n "$$fmt_out" ]; then \
		echo "gofmt 需要格式化的文件:"; echo "$$fmt_out"; exit 1; \
	fi
	@bash scripts/importlint.sh
	@bash scripts/kinds-registry.sh

# kinds: 协议 kind 单一真源门禁（注册表完整性 + 号段冲突 + v3 号段锁定）
kinds:
	@bash scripts/kinds-registry.sh


# ---------------------------------------------------------------------------
# release: 单二进制（trimpath、去符号）
# ---------------------------------------------------------------------------
release:
	mkdir -p $(DIST_DIR)/bin
	go build -trimpath -ldflags "-s -w -X main.version=$(shell git describe --tags --always --dirty 2>/dev/null || echo dev)" -o $(DIST_DIR)/bin/$(BIN) ./server/cmd/chatd
	go build -trimpath -ldflags "-s -w" -o $(DIST_DIR)/ufotctl ./server/cmd/ufotctl

# ---------------------------------------------------------------------------
# release-all: release + 自包含 tar.gz + SHA256SUMS
#
# 包内布局与 install.sh 的假设一致（REPO_DIR 的上一级即包根）：
#   dist/bin/chatd        包内 bin/chatd（install.sh 查找 bin/ 布局）
#   deploy/*              安装脚本 / unit / 配置样例
#   docs/deploy.md        部署手册
# 后端专用包：不含任何前端产物（前端是独立程序，通过 env 指向本服务）。
# ---------------------------------------------------------------------------
release-all: release
	@set -e; ver="$$(printf '%s' '$(VERSION)' | tr -c 'A-Za-z0-9._-' '-')"; \
	stage="$(DIST_DIR)/pkg-$$ver"; \
	rm -rf "$$stage"; \
	mkdir -p "$$stage/bin" "$$stage/deploy" "$$stage/docs"; \
	install -m 0755 "$(DIST_DIR)/bin/$(BIN)" "$$stage/bin/$(BIN)"; \
	[ -f "$(DIST_DIR)/ufotctl" ] && install -m 0755 "$(DIST_DIR)/ufotctl" "$$stage/bin/ufotctl"; \
	[ -f "$(DIST_DIR)/chatd-pg" ] && install -m 0755 "$(DIST_DIR)/chatd-pg" "$$stage/bin/chatd-pg"; \
	cp -R deploy/systemd deploy/journald deploy/keygen deploy/lib "$$stage/deploy/"; \
	for f in install.sh install-interactive release.sh backup.sh restore.sh ufot.toml policy.json Caddyfile logrotate.conf; do \
		cp "deploy/$$f" "$$stage/deploy/$$f"; \
	done; \
	chmod 0755 "$$stage/deploy/install.sh" "$$stage/deploy/release.sh" "$$stage/deploy/backup.sh" "$$stage/deploy/restore.sh" "$$stage/deploy/install-interactive"; \
	cp docs/deploy.md "$$stage/docs/deploy.md"; \
	cp README.md LICENSE NOTICE THIRD_PARTY_LICENSES "$$stage/"; \
	tar -czf "$(DIST_DIR)/ufot-$$ver-linux-$(ARCH).tar.gz" -C "$$stage" .; \
	( cd "$(DIST_DIR)" && sha256sum "ufot-$$ver-linux-$(ARCH).tar.gz" > SHA256SUMS ); \
	echo "release artifact: $(DIST_DIR)/ufot-$$ver-linux-$(ARCH).tar.gz"; \
	cat "$(DIST_DIR)/SHA256SUMS"

clean:
	rm -rf $(DIST_DIR)
	@echo "clean: removed $(DIST_DIR); generated proto sources under $(GEN_DIR) are tracked and kept"

# build-pg: chatd-pg 冷库构建变体（OPS-1，1.4 §5 #1）。位于主仓
# server/cmd/chatd-pg，根 go.mod 统一管理 pgx 依赖，CI 的 go build ./...
# 会编译验证它；不影响上面任何现有 target。
.PHONY: build-pg
build-pg:
	go build -o $(DIST_DIR)/chatd-pg ./server/cmd/chatd-pg
	@fmt_out=$$(gofmt -l server/cmd/chatd-pg/); \
	if [ -n "$$fmt_out" ]; then \
		echo "gofmt 需要格式化的文件: $$fmt_out"; exit 1; \
	fi; \
	echo "built $(DIST_DIR)/chatd-pg (pgx/v5/stdlib embedded)"
