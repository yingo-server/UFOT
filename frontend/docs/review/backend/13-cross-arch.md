# 第 13 章 代码架构 / 分级 / 跨架构引用（20 宗罪 + 20 小罪）

### 罪 13.1-13.20（详见前文第 6 章，此处为跨架构引用专章）

| # | 跨层手法 | file:line | 真实依赖 |
|---|---|---|---|
| 1 | `FrameSource` | `pipe.go:89` | wire.go → user/net/frame |
| 2 | `V3Offer` | `v3split.go:47` | v3wire.go → bus/mailbox |
| 3 | `V3DirectEnabled` | `router.go:58` | v3hooks.go → bus flag |
| 4 | `V3AckSink` | `router.go:67` | mailbox.go → Plane.OnAck |
| 5 | `pushNotify` | `flusher.go:50` | assemble.go → pushsvc |
| 6 | `OnNack` | `egress.go:35` | pipeline.go → ack.Tracker |
| 7 | `Sender func(layer,f)` | `bridge/pipeline.go:39` | assemble.go → embedded.Bridge |
| 8 | `AdminAuth` | `pipeline.go:43` | assemble.go → adminapi |
| 9 | `Signals <-chan os.Signal` | `pipeline.go:49` | neverFires() |
| 10 | `MailReader` 接口 | `delivery/plane.go:38` | mailbox.Store |
| 11 | `AckFn` 回调 | `delivery/plane.go:51` | MailboxHub.Ack |
| 12 | `Auditor`/`Dumper` | `adaptive/controller.go:69,74` | pipe.audit |
| 13 | `SessionResolver` | `admin/middleware/authn.go:17` | service.AuthService |
| 14 | `Dispatcher` 别名 | `admin/server.go:80` | service.Dispatcher |
| 15 | `TokenVerifier` | `mediasvc.go:101`、`pushsvc.go:54` | authn.Verifier |
| 16 | `Mailer`/`SMSSender` | `authsvc.go:89,18` | nil（未接） |
| 17 | `CaptchaVerifier` | `authsvc.go:96` | nil（未接） |
| 18 | `Quota store.MediaQuota` | `mediasvc.go:119` | *sqlite.DB |
| 19 | `policy any` | `pipe.go:145` | type switch |
| 20 | `SendFn`/`MailReader` | `delivery/plane.go:47,38` | ws.Conn.Write / mailbox.Store |

**判词**：20 个函数指针/接口把 5 个层的真实依赖藏得严严实实。`importlint.sh` 只看 import 不看函数签名，所以全绿。**这是给检查器看的架构。**

#### 跨架构小罪（20）
1-20 见上表，每条都是一个"依赖隐藏点"。

---

