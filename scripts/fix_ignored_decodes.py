import re, sys

def sub_file(path, pairs):
    s = open(path).read()
    for old, new in pairs:
        if old not in s:
            print('MISS', path, old[:40])
            continue
        s = s.replace(old, new)
    open(path, 'w').write(s)
    print('ok', path)

sub_file('server/internal/user/core/router/router_test.go', [
("""	var pong chatpb.Pong
	_ = pong.Unmarshal(env.Payload)
""",
"""	var pong chatpb.Pong
	if err := pong.Unmarshal(env.Payload); err != nil {
		t.Fatalf("pong decode: %v", err)
	}
"""),
("""	var res chatpb.AuthResult
	_ = res.Unmarshal(env.Payload)
""",
"""	var res chatpb.AuthResult
	if err := res.Unmarshal(env.Payload); err != nil {
		t.Fatalf("auth result decode: %v", err)
	}
"""),
])

call_old = """	_ = wire.Unmarshal(e.Payload, &er)
"""
call_new = """	if err := wire.Unmarshal(e.Payload, &er); err != nil {
		t.Fatalf("error frame decode: %v (%s)", err, e.Payload)
	}
"""
sub_file('server/internal/data/pipe/call_test.go', [(call_old, call_new)])

pong_old = """	_ = pong.Unmarshal(env.Payload)
"""
pong_new = """	if err := pong.Unmarshal(env.Payload); err != nil {
		t.Fatalf("pong decode: %v", err)
	}
"""
sub_file('server/internal/user/app/hooks_test.go', [(pong_old, pong_new)])
sub_file('server/internal/user/app/e2e_test.go', [(pong_old, pong_new)])
