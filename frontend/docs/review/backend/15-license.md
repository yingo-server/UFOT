# 第 15 章 版权风险 / LICENSE / 使用协议（20 宗罪 + 20 小罪）

### 罪 15.1：🚨 git remote 硬编码 GitHub PAT（同罪 5.1，版权章节单列）
### 罪 15.2：LICENSE 是 Apache-2.0 但无 NOTICE 文件
### 罪 15.3：`release-all` tar.gz 只含 README+LICENSE，无第三方许可证
### 罪 15.4：5 个 Go 依赖 + 29 个前端包无许可证清单
### 罪 15.5：0 个文件有版权头/SPDX
### 罪 15.6：Apache-2.0 §4(b) 修改说明缺失
### 罪 15.7：SQLite amalgamation public-domain 声明未随二进制分发
### 罪 15.8：无 CONTRIBUTING 意味着无 CLA/DCO 机制
### 罪 15.9：bot 提交无法追溯真人作者
### 罪 15.10：`README.md:200` Apache-2.0 声明与实际 NOTICE 分发不符
### 罪 15.11：CHANGELOG 无版本号对应
### 罪 15.12：git 历史可能被 PAT 污染需 filter-repo
### 罪 15.13：无 SECURITY.md 意味着漏洞披露无流程
### 罪 15.14：无 CODE_OF_CONDUCT 影响开源社区治理
### 罪 15.15：`deploy/release.sh` 打包未校验许可证
### 罪 15.16：`go.mod` module path `github.com/yingo-server/UFOT` 与组织真实性需核实
### 罪 15.17：前端 `package-lock.json` 可能含 GPL 传递依赖
### 罪 15.18：无 SBOM 无法审计供应链
### 罪 15.19：`install.sh` 生成的密钥文件权限正确但无审计日志
### 罪 15.20：Apache-2.0 §3 专利授权无对应声明

#### 版权小罪（20）
1. PAT 泄露。
2. 无 NOTICE。
3. release 无第三方许可。
4. 无许可证清单。
5. 无版权头。
6. 无修改说明。
7. SQLite 声明缺失。
8. 无 CLA/DCO。
9. bot 提交。
10. README 声明不符。
11. CHANGELOG 无版本。
12. 历史需清理。
13. 无 SECURITY.md。
14. 无 CoC。
15. release 无校验。
16. module path。
17. 前端传递依赖。
18. 无 SBOM。
19. 密钥无审计。
20. 专利声明无。

---

