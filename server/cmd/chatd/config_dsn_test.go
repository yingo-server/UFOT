package main

import "testing"

func TestValidateColdDSN(t *testing.T) {
	cases := []struct {
		dsn    string
		wantOK bool
	}{
		{"", true},
		{"postgres://ufot@db.internal:5432/ufot?sslmode=require", true},
		{"postgresql://u:p@h/db", true},
		{"host=127.0.0.1 port=5432 user=ufot dbname=ufot", true},
		{"host=/var/run/postgresql dbname=ufot", true},
		// broken shapes
		{"postgres://:5432/ufot", false},                 // no host
		{"postgres://%zz@h/db", false},                   // bad URL escape
		{"port=5432 dbname=ufot", false},                 // no host
		{"host= user=ufot", false},                       // empty host
		{"nonsense string without pairs", false},         // not key=value
	}
	for _, c := range cases {
		err := validateColdDSN(c.dsn)
		if (err == nil) != c.wantOK {
			t.Errorf("validateColdDSN(%q): err=%v, wantOK=%v", c.dsn, err, c.wantOK)
		}
	}
}

func TestRedactDSN(t *testing.T) {
	if got := redactDSN("postgres://bob:sekrit@db:5432/u"); got != "postgres://bob:***@db:5432/u" {
		t.Errorf("redactDSN: %q", got)
	}
	if got := redactDSN("host=db port=5432"); got != "host=db port=5432" {
		t.Errorf("keyword form must be untouched: %q", got)
	}
}
