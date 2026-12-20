package clientip

import (
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestResolver(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("::1/128")}
	cases := []struct {
		name   string
		trust  bool
		remote string
		xff    []string
		xri    string
		want   string
	}{
		{"no trust", false, "203.0.113.5:1", []string{"1.2.3.4"}, "", "203.0.113.5"},
		{"trusted peer", true, "127.0.0.1:1", []string{"198.51.100.1"}, "", "198.51.100.1"},
		{"untrusted peer", true, "203.0.113.5:1", []string{"1.2.3.4"}, "", "203.0.113.5"},
		{"rightmost untrusted wins", true, "127.0.0.1:1", []string{"6.6.6.6, 198.51.100.1, 10.1.1.1"}, "", "198.51.100.1"},
		{"multiple headers", true, "127.0.0.1:1", []string{"6.6.6.6", "198.51.100.2"}, "", "198.51.100.2"},
		{"all trusted", true, "127.0.0.1:1", []string{"10.0.0.2"}, "", "10.0.0.2"},
		{"garbage stops", true, "127.0.0.1:1", []string{"1.1.1.1, junk"}, "", "127.0.0.1"},
		{"x-real-ip", true, "::1", nil, "198.51.100.3", "198.51.100.3"},
		{"ipv6 peer", true, "[::1]:443", []string{"2001:db8::1"}, "", "2001:db8::1"},
		{"mapped v4", false, "[::ffff:192.0.2.1]:80", nil, "", "192.0.2.1"},
		{"port in xff", true, "127.0.0.1:1", []string{"198.51.100.4:5555"}, "", "198.51.100.4"},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = c.remote
		for _, v := range c.xff {
			r.Header.Add("X-Forwarded-For", v)
		}
		if c.xri != "" {
			r.Header.Set("X-Real-IP", c.xri)
		}
		res := Resolver{Trust: c.trust, Trusted: trusted}
		if got := res.IP(r); got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, got, c.want)
		}
	}
}
