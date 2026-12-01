import re

p = 'server/cmd/chatd/api_contract_ws_test.go'
s = open(p).read()

helper = '''// waitUserSessions 条件轮询等待用户层会话数达到 n：替代"睡固定 50-100ms 猜
// acceptor 已把连接注册进会话表"的固定 sleep（CI 慢机器上会 flaky，快机器上
// 纯属浪费）。会话表按 connID 计数，每条 WS 连接对应一条会话。
func waitUserSessions(t *testing.T, s *suite, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		got := s.a.user.Session().Count()
		if got >= n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("user sessions = %d, want >= %d", got, n)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

'''

anchor = '// contractWS exercises the WebSocket frame contract end to end.'
assert anchor in s
s = s.replace(anchor, helper + anchor, 1)

idx = s.index('func contractWS(')
head, body = s[:idx], s[idx:]

# first two waits are explicit (conn 1 and 2)
old1 = "\ttime.Sleep(100 * time.Millisecond) // let acceptor register the session\n"
assert old1 in body
body = body.replace(old1, "\twaitUserSessions(t, s, 1) // 等 acceptor 把连接注册进会话表\n", 1)

old2 = "\tcb, _, _ := dialWS(addr, bob.Token)\n\tdefer cb.Close()\n\ttime.Sleep(50 * time.Millisecond)\n"
assert old2 in body
body = body.replace(old2, "\tcb, _, _ := dialWS(addr, bob.Token)\n\tdefer cb.Close()\n\twaitUserSessions(t, s, 2)\n", 1)

# remaining settles: sequential expected session counts 3,4,5,...
nxt = {'n': 3}
def repl(m):
    indent = m.group(1)
    val = nxt['n']
    nxt['n'] += 1
    return '\n%swaitUserSessions(t, s, %d)\n' % (indent, val)

body = re.sub(r'\n(\t+)time\.Sleep\(50 \* time\.Millisecond\)\n', repl, body)
s = head + body
open(p, 'w').write(s)
print('remaining sleeps:', s.count('time.Sleep(50 * time.Millisecond)'), s.count('time.Sleep(100 * time.Millisecond)'))
