package main

// api_contract_user_test.go — API contract suite: user-plane sections
// (/api/auth/*, /api/media/*).
//
// Split out of api_contract_test.go so each contract surface lives in its own
// reviewable file. The assembly boot and the suite harness stay in
// api_contract_test.go.
import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"testing"
	"time"
)

func contractAuth(s *suite) {
	t := s.t
	const devCode = "123456"

	// --- GET /healthz ---
	if code, body := s.do(http.MethodGet, s.base+"/healthz", nil, "", nil); true {
		s.expect(http.MethodGet, "/healthz", code, body, http.StatusOK, "200", `"ok":true`, `"db":"ok"`)
	}

	// --- phone/code (dev fixed OTP) ---
	phone := "+8613800000" + fmt.Sprintf("%03d", time.Now().UnixNano()%1000)
	code, body := s.postJSON("/api/auth/phone/code", fmt.Sprintf(`{"phone":%q}`, phone))
	var challenge struct {
		ChallengeID string `json:"challenge_id"`
		OK          bool   `json:"ok"`
	}
	if err := json.Unmarshal(body, &challenge); err != nil {
		t.Fatalf("contract auth payload decode: %v", err)
	}
	s.expect(http.MethodPost, "/api/auth/phone/code", code, body, http.StatusOK, "200", "challenge_id")

	// --- phone/verify (dev fixed code) ---
	phoneVerify := fmt.Sprintf(`{"phone":%q,"code":%q,"challenge_id":%q}`, phone, devCode, challenge.ChallengeID)
	vcode, vbody := s.postJSON("/api/auth/phone/verify", phoneVerify)
	var phoneSess struct {
		UserID      int64  `json:"user_id"`
		AccessToken string `json:"access_token"`
	}
	if err := json.Unmarshal(vbody, &phoneSess); err != nil {
		t.Fatalf("contract auth payload decode: %v", err)
	}
	s.expect(http.MethodPost, "/api/auth/phone/verify", vcode, vbody, http.StatusOK, "200", "access_token", "user_id")

	// --- email/link (dev returns link) ---
	email := fmt.Sprintf("contract%d@example.com", time.Now().UnixNano())
	ecode, ebody := s.postJSON("/api/auth/email/link", fmt.Sprintf(`{"email":%q}`, email))
	s.expect(http.MethodPost, "/api/auth/email/link", ecode, ebody, http.StatusOK, "200", "challenge_id", "link")

	// --- email/poll (not clicked yet → 409 PENDING) ---
	pcode, pbody := s.postJSON("/api/auth/email/poll", fmt.Sprintf(`{"email":%q}`, email))
	s.expect(http.MethodPost, "/api/auth/email/poll", pcode, pbody, http.StatusConflict, "409 (PENDING)", "PENDING")

	// --- password/set then password login (phone user) ---
	const pw = "contract-strong-pw-123"
	setCode, setBody := s.postJSONAuth("/api/auth/password/set", phoneSess.AccessToken, fmt.Sprintf(`{"password":%q}`, pw))
	s.expect(http.MethodPost, "/api/auth/password/set", setCode, setBody, http.StatusOK, "200", "access_token", "user_id")

	loginCode, loginBody := s.postJSON("/api/auth/password", fmt.Sprintf(`{"account":%q,"password":%q}`, phone, pw))
	s.expect(http.MethodPost, "/api/auth/password (correct)", loginCode, loginBody, http.StatusOK, "200", "access_token")

	wrongCode, wrongBody := s.postJSON("/api/auth/password", fmt.Sprintf(`{"account":%q,"password":"definitely-wrong"}`, phone))
	s.expect(http.MethodPost, "/api/auth/password (wrong)", wrongCode, wrongBody, http.StatusUnauthorized, "401 (INVALID_CREDENTIALS)", "INVALID_CREDENTIALS")

	// --- guest login ---
	gcode, gbody := s.postJSON("/api/auth/guest", `{"nickname":"guest-contract"}`)
	var guest struct {
		UserID       int64  `json:"user_id"`
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		Guest        bool   `json:"guest"`
	}
	if err := json.Unmarshal(gbody, &guest); err != nil {
		t.Fatalf("contract auth payload decode: %v", err)
	}
	s.expect(http.MethodPost, "/api/auth/guest", gcode, gbody, http.StatusOK, "200", "access_token", "refresh_token", `"guest":true`)

	// --- refresh rotation ---
	rcode, rbody := s.postJSON("/api/auth/refresh", fmt.Sprintf(`{"refresh_token":%q}`, guest.RefreshToken))
	var rotated struct {
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.Unmarshal(rbody, &rotated); err != nil {
		t.Fatalf("contract auth payload decode: %v", err)
	}
	s.expect(http.MethodPost, "/api/auth/refresh", rcode, rbody, http.StatusOK, "200", "access_token", "refresh_token")

	// --- refresh replay of the consumed token → 401 REFRESH_REPLAY ---
	repCode, repBody := s.postJSON("/api/auth/refresh", fmt.Sprintf(`{"refresh_token":%q}`, guest.RefreshToken))
	s.expect(http.MethodPost, "/api/auth/refresh (replay)", repCode, repBody, http.StatusUnauthorized, "401 (REFRESH_REPLAY)", "REFRESH_REPLAY")

	// --- logout ---
	lcode, lbody := s.postJSON("/api/auth/logout", fmt.Sprintf(`{"refresh_token":%q}`, rotated.RefreshToken))
	s.expect(http.MethodPost, "/api/auth/logout", lcode, lbody, http.StatusOK, "200", `"ok":true`)
}

// userSess is a minimal authenticated user for later sections.
type userSess struct {
	ID    int64
	Token string
}

type contractUsers struct {
	A, B, Ban userSess
}

// guestUser logs in a fresh guest and returns its id + access token.
func guestUser(t *testing.T, base, nick string) userSess {
	t.Helper()
	g := loginGuest(t, base, nick)
	return userSess{ID: g.UserID, Token: g.AccessToken}
}

// uploadFile posts a multipart file to /api/media/upload.
func (s *suite) uploadFile(token, filename string, content []byte) (int, []byte) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", filename)
	if err != nil {
		s.t.Fatalf("multipart: %v", err)
	}
	_, _ = fw.Write(content)
	_ = mw.Close()

	req, err := http.NewRequest(http.MethodPost, s.base+"/api/media/upload", &buf)
	if err != nil {
		s.t.Fatalf("new upload req: %v", err)
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if token != "" {
		req.Header.Set("Cookie", "access_token="+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		s.t.Fatalf("upload: %v", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		s.t.Fatalf("upload: read body: %v", err)
	}
	return resp.StatusCode, raw
}

// contractMedia exercises /api/media/* and returns the guest users it created
// (reused by the admin section for existing-user operations).
func contractMedia(s *suite) contractUsers {
	t := s.t
	u := contractUsers{
		A:   guestUser(s.t, s.base, "media-a"),
		B:   guestUser(s.t, s.base, "media-b"),
		Ban: guestUser(s.t, s.base, "ban-target"),
	}

	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}

	// --- upload PNG as A → 201 ---
	code, body := s.uploadFile(u.A.Token, "pic.png", png)
	var up struct {
		MediaID string `json:"media_id"`
		Size    int64  `json:"size"`
		Mime    string `json:"mime"`
	}
	if err := json.Unmarshal(body, &up); err != nil {
		t.Fatalf("contract media payload decode: %v", err)
	}
	s.expect(http.MethodPost, "/api/media/upload (png)", code, body, http.StatusCreated, "201", "media_id")

	// --- upload .bin → 415 (unknown/generic extension not whitelisted) ---
	binCode, binBody := s.uploadFile(u.A.Token, "payload.bin", []byte{0xde, 0xad, 0xbe, 0xef, 0x00, 0x01})
	s.expect(http.MethodPost, "/api/media/upload (.bin)", binCode, binBody, http.StatusUnsupportedMediaType, "415", "UNSUPPORTED_TYPE")

	// --- oversized (>20MB) → 413 ---
	big := make([]byte, (20<<20)+1024)
	copy(big, png)
	bigCode, bigBody := s.uploadFile(u.A.Token, "big.png", big)
	s.expect(http.MethodPost, "/api/media/upload (>20MB)", bigCode, bigBody, http.StatusRequestEntityTooLarge, "413", "FILE_TOO_LARGE")

	// --- upload without auth → 401 ---
	naCode, naBody := s.uploadFile("", "pic.png", png)
	s.expect(http.MethodPost, "/api/media/upload (no auth)", naCode, naBody, http.StatusUnauthorized, "401", "UNAUTHORIZED")

	// --- GET by uploader → 200 ---
	if up.MediaID != "" {
		gCode, gBody := s.do(http.MethodGet, s.base+"/api/media/"+up.MediaID, nil, "", s.authHdr(u.A.Token))
		s.expect(http.MethodGet, "/api/media/{id} (uploader)", gCode, gBody, http.StatusOK, "200", "png")
		// --- GET by unrelated user → 404 (existence not disclosed) ---
		oCode, oBody := s.do(http.MethodGet, s.base+"/api/media/"+up.MediaID, nil, "", s.authHdr(u.B.Token))
		s.expect(http.MethodGet, "/api/media/{id} (other user)", oCode, oBody, http.StatusNotFound, "404", "NOT_FOUND")
	} else {
		s.add(http.MethodGet, "/api/media/{id} (uploader)", 0, "200", "SKIP", "upload produced no media_id")
		s.add(http.MethodGet, "/api/media/{id} (other user)", 0, "404", "SKIP", "upload produced no media_id")
	}

	// --- GET nonexistent (valid-format) id → 404 ---
	nonexistent := "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	nCode, nBody := s.do(http.MethodGet, s.base+"/api/media/"+nonexistent, nil, "", s.authHdr(u.A.Token))
	s.expect(http.MethodGet, "/api/media/{nonexistent}", nCode, nBody, http.StatusNotFound, "404", "NOT_FOUND")

	return u
}
