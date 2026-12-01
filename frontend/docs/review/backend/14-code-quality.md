# 第 14 章 代码质量 / 语法规范 / 开源习惯（21 宗罪 + 20 小罪）

### 罪 14.1：gofmt = 0 个文件（唯一及格项）
### 罪 14.2：go vet = 0 输出（仅语法层）
### 罪 14.3：639 个导出符号大量缺文档注释
### 罪 14.4：中英注释混用无规范
### 罪 14.5：`uid`/`UID`/`UserID`/`UserId` 五种写法
### 罪 14.6：魔法数散布
### 罪 14.7：`var _ =` 锚点 3 处
### 罪 14.8：双构造器 3 对
### 罪 14.9：上帝文件 TOP5
### 罪 14.10：无 CONTRIBUTING.md
### 罪 14.11：无 CODE_OF_CONDUCT.md
### 罪 14.12：无 SECURITY.md
### 罪 14.13：0 个文件有版权头/SPDX
### 罪 14.14：无 NOTICE/THIRD_PARTY_LICENSES
### 罪 14.15：所有 commit 来自 OGL Bot
### 罪 14.16：CHANGELOG 与版本无对应
### 罪 14.17：protoc 生成代码入库
### 罪 14.18：`pol any` 放弃类型安全
### 罪 14.19：`p.mc` 重复赋值
### 罪 14.20：`apiError.Error()` 可能泄露内部信息
### 罪 14.21：TUI 混进 server 二进制

#### 代码质量小罪（20）
1. `uid` 命名混乱。
2. `cid` 命名混乱。
3. 中英注释混用。
4. `var _ = base64.StdEncoding`。
5. `var _ = lg.Info`。
6. `_ = kinds.KindJobTrigger`。
7. `_ = pol`/`_ = lg`。
8. `New`+`NewStores`。
9. `admin.New`+`NewAdminServer`。
10. 魔法数 1024/4096/512。
11. `api_contract_test.go` 983 行。
12. `fanout.go` 926 行。
13. `assemble.go` 876 行。
14. `wire.go` 821 行。
15. `mediasvc.go` 851 行。
16. 无 CONTRIBUTING。
17. 无 SECURITY。
18. 无版权头。
19. bot 提交。
20. TUI 在 server 里。

---

