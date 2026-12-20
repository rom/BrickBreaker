// Package clientip determines the address of the client behind an optional
// chain of trusted reverse proxies.
package clientip

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// Resolver finds the client address of a request.
//
// Without Trust the TCP peer address is used. With Trust, and only when the
// TCP peer is one of Trusted, X-Forwarded-For is walked from the right
// (the entry appended by the nearest proxy) to the left, skipping trusted
// proxies; the first untrusted address is the client. X-Real-IP is used when
// X-Forwarded-For is missing. Everything left of the first untrusted entry
// is client controlled and ignored.
type Resolver struct {
	Trust   bool
	Trusted []netip.Prefix
}

// IP returns the client address of r as a string ("" only if RemoteAddr is
// unparsable, which does not happen with net/http).
func (res Resolver) IP(r *http.Request) string {
	peer := parse(r.RemoteAddr)
	if !peer.IsValid() {
		return r.RemoteAddr
	}
	if !res.Trust || !res.trusted(peer) {
		return peer.String()
	}
	if xff := r.Header.Values("X-Forwarded-For"); len(xff) > 0 {
		var hops []string
		for _, h := range xff {
			hops = append(hops, strings.Split(h, ",")...)
		}
		for i := len(hops) - 1; i >= 0; i-- {
			a := parse(hops[i])
			if !a.IsValid() {
				break // garbage: stop at the last address we could vouch for
			}
			if !res.trusted(a) {
				return a.String()
			}
			peer = a
		}
		return peer.String()
	}
	if a := parse(r.Header.Get("X-Real-IP")); a.IsValid() {
		return a.String()
	}
	return peer.String()
}

func (res Resolver) trusted(a netip.Addr) bool {
	for _, p := range res.Trusted {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// parse accepts "1.2.3.4", "1.2.3.4:5", "[::1]:5", "::1" and returns the
// unmapped address (zero Addr if invalid).
func parse(s string) netip.Addr {
	s = strings.TrimSpace(s)
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	s = strings.Trim(s, "[]")
	if i := strings.IndexByte(s, '%'); i >= 0 {
		s = s[:i]
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Addr{}
	}
	return a.Unmap()
}

// FromTrustedProxy reports whether proxy headers of r may be believed: Trust
// is on and the TCP peer is a trusted proxy.
func (res Resolver) FromTrustedProxy(r *http.Request) bool {
	peer := parse(r.RemoteAddr)
	return res.Trust && peer.IsValid() && res.trusted(peer)
}
