package ratelimit

import (
	"testing"
	"time"
)

func TestLimiter(t *testing.T) {
	now := time.Unix(0, 0)
	l := New(6, 2) // one token every 10 s
	l.SetClock(func() time.Time { return now })
	if !l.Allow("a") || !l.Allow("a") || l.Allow("a") {
		t.Fatal("burst not enforced")
	}
	if !l.Allow("b") {
		t.Fatal("keys must be independent")
	}
	if d := l.RetryAfter("a"); d <= 0 || d > 10*time.Second {
		t.Fatalf("retry after %v", d)
	}
	now = now.Add(10 * time.Second)
	if !l.Allow("a") || l.Allow("a") {
		t.Fatal("refill wrong")
	}
	now = now.Add(time.Hour)
	if !l.Allow("a") || !l.Allow("a") || l.Allow("a") {
		t.Fatal("refill must cap at burst")
	}
}

func TestNilLimiterAllows(t *testing.T) {
	l := New(0, 5)
	if l != nil || !l.Allow("x") || l.RetryAfter("x") != 0 {
		t.Fatal("disabled limiter must allow everything")
	}
}

func TestMemoryBound(t *testing.T) {
	l := New(60, 1)
	for i := 0; i < maxKeys+10; i++ {
		l.Allow(string(rune(i)))
	}
	if len(l.buckets) > maxKeys {
		t.Fatalf("%d buckets", len(l.buckets))
	}
}
