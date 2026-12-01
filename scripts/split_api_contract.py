import re

ORIG = '/tmp/api_contract_test.go.bak'
src = open(ORIG).read().split('\n')

def chunk(a, b):
    return '\n'.join(src[a-1:b]).strip('\n')

CANDIDATES = ['bytes', 'context', 'encoding/base64', 'encoding/json', 'fmt', 'io',
              'mime/multipart', 'net', 'net/http', 'net/http/cookiejar', 'os',
              'strings', 'testing', 'time', 'github.com/gorilla/websocket',
              'github.com/yingo-server/UFOT/server/internal/admin/totp',
              'github.com/yingo-server/UFOT/server/internal/data/pipe/wire',
              'github.com/yingo-server/UFOT/server/internal/pkg/log',
              'github.com/yingo-server/UFOT/server/internal/proto/gen/chatpb',
              'github.com/yingo-server/UFOT/server/internal/proto/kinds',
              'github.com/yingo-server/UFOT/server/internal/user/core/authn',
              'github.com/yingo-server/UFOT/server/internal/user/net/frame']

def pkgname(path):
    if '/' not in path:
        return path
    return path.rsplit('/', 1)[1]

def build_imports(body):
    used = []
    for cand in CANDIDATES:
        name = pkgname(cand)
        if re.search(r'(?<![\w.])' + re.escape(name) + r'\.', body):
            used.append(cand)
    stdset = {'bytes','context','encoding/base64','encoding/json','fmt','io','mime/multipart','net','net/http','net/http/cookiejar','os','strings','testing','time'}
    std = [u for u in used if u in stdset]
    ext = [u for u in used if u not in stdset]
    out = 'import (\n'
    for s in std:
        out += '\t"%s"\n' % s
    if std and ext:
        out += '\n'
    for e in ext:
        out += '\t"%s"\n' % e
    out += ')\n'
    return out

def write(path, doc, body):
    content = 'package main\n\n' + doc + '\n' + build_imports(body) + '\n' + body + '\n'
    open(path, 'w').write(content)
    print('wrote', path, len(content.split('\n')), 'lines')

write('server/cmd/chatd/api_contract_test.go',
      """// api_contract_test.go: end-to-end API contract acceptance suite.
//
// It boots the REAL embedded assembly (real SQLite hot DB, real admin DB, real
// transports, real WS acceptor, real REST listeners on ephemeral ports) and
// drives every documented endpoint of the 1.0 surface:
//
//   - user-plane HTTP   (/api/auth/*, /healthz)
//   - media plane       (/api/media/*)
//   - admin-plane REST  (/api/v1/*)   — loopback listener a.adminREST.Addr()
//   - WebSocket frames  (WS handshake, PING/PONG, MSG_SEND/ACK, SYNC, CONV,
//                        non-member 403, rate limit)
//
// Nothing is mocked. Each probe records {endpoint, got, want, verdict} and the
// whole run emits one PASS/FAIL table via t.Log, plus a final tally and the
// list of failing endpoints with a body snippet.
//
// The suite is split per surface (one file per surface, see
// api_contract_user_test.go / api_contract_admin_test.go /
// api_contract_ws_test.go); this file keeps the assembly boot + suite harness
// + the section driver.""",
      chunk(46, 250))

write('server/cmd/chatd/api_contract_user_test.go',
      """// api_contract_user_test.go — API contract suite: user-plane sections
// (/api/auth/*, /api/media/*).
//
// Split out of api_contract_test.go so each contract surface lives in its own
// reviewable file. The assembly boot and the suite harness stay in
// api_contract_test.go.""",
      chunk(251, 426))

write('server/cmd/chatd/api_contract_admin_test.go',
      """// api_contract_admin_test.go — API contract suite: admin-plane REST section.
//
// Split out of api_contract_test.go so each contract surface lives in its own
// reviewable file. Admin login (password + TOTP), RBAC and the admin REST
// endpoints are covered here.""",
      chunk(427, 653))

write('server/cmd/chatd/api_contract_ws_test.go',
      """// api_contract_ws_test.go — API contract suite: WebSocket frame section.
//
// Split out of api_contract_test.go so each contract surface lives in its own
// reviewable file. Frame-level probes (PING/PONG, MSG_SEND/ACK, SYNC, CONV,
// non-member 403, rate limit) live here.""",
      chunk(654, len(src)))
