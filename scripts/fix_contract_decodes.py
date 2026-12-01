import re

# ---- admin file: adminSess.do must not panic; carry *testing.T ----
p = 'server/cmd/chatd/api_contract_admin_test.go'
s = open(p).read()

old_struct = """type adminSess struct {
	base  string
	cli   *http.Client
	token string
	csrf  string
}
"""
new_struct = """type adminSess struct {
	t     *testing.T // 断言归属当前测试：失败走 t.Fatalf，不再 panic 崩掉整个测试二进制
	base  string
	cli   *http.Client
	token string
	csrf  string
}
"""
assert old_struct in s
s = s.replace(old_struct, new_struct)

old_do = """func (as *adminSess) do(method, path string, body []byte, ct string) (int, []byte) {
	req, err := http.NewRequest(method, as.base+path, bytes.NewReader(body))
	if err != nil {
		panic(err)
	}
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	req.Header.Set("Authorization", "Bearer "+as.token)
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("X-CSRF-Token", as.csrf)
	}
	resp, err := as.cli.Do(req)
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}
"""
new_do = """func (as *adminSess) do(method, path string, body []byte, ct string) (int, []byte) {
	as.t.Helper()
	req, err := http.NewRequest(method, as.base+path, bytes.NewReader(body))
	if err != nil {
		as.t.Fatalf("admin %s %s: new request: %v", method, path, err)
	}
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	req.Header.Set("Authorization", "Bearer "+as.token)
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("X-CSRF-Token", as.csrf)
	}
	resp, err := as.cli.Do(req)
	if err != nil {
		as.t.Fatalf("admin %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		as.t.Fatalf("admin %s %s: read body: %v", method, path, err)
	}
	return resp.StatusCode, raw
}
"""
assert old_do in s
s = s.replace(old_do, new_do)

old_login = """	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out struct {
		Token string `json:"token"`
		CSRF  string `json:"csrf_token"`
	}
	_ = json.Unmarshal(raw, &out)
"""
new_login = """	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("admin login %s: read body: %v", user, err)
	}
	var out struct {
		Token string `json:"token"`
		CSRF  string `json:"csrf_token"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("admin login %s: decode: %v (body=%s)", user, err, snippet(raw))
	}
"""
assert old_login in s
s = s.replace(old_login, new_login)

old_ret = """	return &adminSess{base: base, cli: cli, token: out.Token, csrf: out.CSRF}
"""
new_ret = """	return &adminSess{t: t, base: base, cli: cli, token: out.Token, csrf: out.CSRF}
"""
assert old_ret in s
s = s.replace(old_ret, new_ret)
open(p, 'w').write(s)
print('admin ok')

# ---- generic: check every remaining "_ = json.Unmarshal(" ----
def fix_unmarshal(path, label_expr):
    s = open(path).read()
    out = []
    changed = 0
    for line in s.split('\n'):
        m = re.match(r'^(\s*)_ = json\.Unmarshal\((.+), (&\w+)\)$', line)
        if m:
            indent, src, dst = m.group(1), m.group(2), m.group(3)
            out.append('%sif err := json.Unmarshal(%s, %s); err != nil {' % (indent, src, dst))
            out.append('%s\tt.Fatalf("%s decode: %%v", err)' % (indent, label_expr))
            out.append('%s}' % indent)
            changed += 1
        else:
            out.append(line)
    open(path, 'w').write('\n'.join(out))
    print(path, 'unmarshal fixed:', changed)

fix_unmarshal('server/cmd/chatd/api_contract_admin_test.go', 'admin login')
fix_unmarshal('server/cmd/chatd/api_contract_user_test.go', 'user section')
fix_unmarshal('server/cmd/chatd/api_contract_ws_test.go', 'ws frame')
