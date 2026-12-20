package highscores

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func sub(name string, score int64, variant, difficulty string) Submission {
	return Submission{Name: name, Score: score, Level: 5, Variant: variant, Difficulty: difficulty,
		Hero: "rocco", DurationMs: 300_000, Bricks: 200}
}

func fixedClock(s *Store) *time.Time {
	t := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	s.SetClock(func() time.Time { t = t.Add(time.Second); return t })
	return &t
}

func TestCleanName(t *testing.T) {
	cases := map[string]string{
		"Ada":                            "Ada",
		"  Åsa   Öberg ":                 "Åsa Öberg",
		"Zoë_the-1st":                    "Zoë_the-1st",
		"evil\u202egnp.exe":              "evilgnpexe",
		"zero\u200bwidth\u200d":          "zerowidth",
		"tab\there\nnew":                 "tab here new",
		"<script>alert(1)</script>":      "scriptalert1scri",
		"0123456789abcdefXYZ":            "0123456789abcdef",
		"\x00\x01\x7f":                   "",
		"   ":                            "",
		"🙂🙂":                             "",
		"Ελένη":                          "Ελένη",
		"a\u0301b":                       "a\u0301b", // combining mark after a letter
		"\u0301x":                        "x",        // ...but not at the start
		"fifteen chars x y":              "fifteen chars x",
		string([]byte{0xff, 'o', 'k'}):   "ok",
		"\u2066isolate\u2069 \u200fmark": "isolate mark",
		"Ünïcödé Nämé Lóng Ëñough Tö Cut": "Ünïcödé Nämé Lón",
	}
	for in, want := range cases {
		if got := CleanName(in); got != want {
			t.Errorf("CleanName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestValidate(t *testing.T) {
	now := time.Now()
	ok := Submission{Name: "Ada", Score: 1000, Level: 3, Variant: "arkanoid", Difficulty: "normal", Hero: "pip", DurationMs: 60_000, Bricks: 50}
	if _, err := ok.Validate(now); err != nil {
		t.Fatal(err)
	}
	bad := map[string]func(*Submission){
		"empty name":        func(s *Submission) { s.Name = " \u200b " },
		"variant":           func(s *Submission) { s.Variant = "pong" },
		"difficulty":        func(s *Submission) { s.Difficulty = "Normal" },
		"level 0":           func(s *Submission) { s.Level = 0 },
		"level 41 campaign": func(s *Submission) { s.Level = 41; s.DurationMs = 3_600_000 },
		"level 1000":        func(s *Submission) { s.Variant = "survival"; s.Level = 1000; s.DurationMs = 7_200_000 },
		"negative score":    func(s *Submission) { s.Score = -1 },
		"hero":              func(s *Submission) { s.Hero = "Rocco<" },
		"duration":          func(s *Submission) { s.DurationMs = -5 },
		"duration huge":     func(s *Submission) { s.DurationMs = MaxDurationMs + 1 },
		"too fast":          func(s *Submission) { s.Level = 30; s.DurationMs = 10_000 },
		"score per level":   func(s *Submission) { s.Score = 3*MaxScorePerLevel + ScoreSlack + 1; s.DurationMs = 3_600_000 },
		"score per second":  func(s *Submission) { s.Score = 400_000; s.DurationMs = 5_000 },
		"bricks":            func(s *Submission) { s.Bricks = 10_000 },
		"negative bricks":   func(s *Submission) { s.Bricks = -1 },
	}
	for name, mut := range bad {
		s := ok
		mut(&s)
		_, err := s.Validate(now)
		var verr *ValidationError
		if !errors.As(err, &verr) {
			t.Errorf("%s: want ValidationError, got %v", name, err)
		}
	}
	// survival may go past level 40
	s := ok
	s.Variant, s.Level, s.DurationMs = "survival", 120, 3_600_000
	if _, err := s.Validate(now); err != nil {
		t.Fatalf("survival level 120: %v", err)
	}
	// empty hero is fine
	s = ok
	s.Hero = ""
	if _, err := s.Validate(now); err != nil {
		t.Fatal(err)
	}
}

func TestOrderingAndTopN(t *testing.T) {
	st, err := Open("", 10)
	if err != nil {
		t.Fatal(err)
	}
	fixedClock(st)
	for i := 1; i <= 15; i++ {
		if _, err := st.Submit(sub(fmt.Sprintf("p%02d", i), int64(i*100), "classic", "hard")); err != nil {
			t.Fatal(err)
		}
	}
	top, _ := st.Top("classic", "hard")
	if len(top) != 10 || top[0].Score != 1500 || top[9].Score != 600 {
		t.Fatalf("top10 wrong: %+v", top)
	}
	for i := 1; i < len(top); i++ {
		if top[i-1].Score < top[i].Score {
			t.Fatal("not sorted descending")
		}
	}
	// too low: not accepted
	res, err := st.Submit(sub("low", 50, "classic", "hard"))
	if err != nil || res.Accepted || res.Rank != 0 || len(res.Entries) != 10 {
		t.Fatalf("low score: %+v %v", res, err)
	}
	// new #3
	res, _ = st.Submit(sub("mid", 1350, "classic", "hard"))
	if !res.Accepted || res.Rank != 3 || res.Entries[2].Name != "mid" {
		t.Fatalf("rank: %+v", res)
	}
	// tie: the earlier entry stays ahead
	res, _ = st.Submit(sub("tie", 1350, "classic", "hard"))
	if res.Rank != 4 {
		t.Fatalf("tie rank %d", res.Rank)
	}
	// zero is never accepted
	if res, _ := st.Submit(sub("zero", 0, "zen", "easy")); res.Accepted {
		t.Fatal("zero score accepted")
	}
}

func TestSeparateTablesAndFilters(t *testing.T) {
	st, _ := Open("", 3)
	fixedClock(st)
	scores := []struct {
		v, d string
		s    int64
	}{
		{"arkanoid", "normal", 500}, {"arkanoid", "normal", 400}, {"arkanoid", "hard", 900},
		{"zen", "normal", 700}, {"zen", "easy", 100}, {"survival", "insane", 300},
		{"arkanoid", "normal", 300}, {"arkanoid", "normal", 200},
	}
	for i, x := range scores {
		if _, err := st.Submit(sub(fmt.Sprintf("n%d", i), x.s, x.v, x.d)); err != nil {
			t.Fatal(err)
		}
	}
	got := func(v, d string) string {
		e, err := st.Top(v, d)
		if err != nil {
			t.Fatal(err)
		}
		var parts []string
		for _, x := range e {
			parts = append(parts, fmt.Sprint(x.Score))
		}
		return strings.Join(parts, ",")
	}
	checks := map[[2]string]string{
		{"arkanoid", "normal"}: "500,400,300",
		{"arkanoid", "hard"}:   "900",
		{"all", "all"}:         "900,700,500",
		{"", ""}:               "900,700,500",
		{"arkanoid", "all"}:    "900,500,400",
		{"arkanoid", ""}:       "900,500,400",
		{"all", "normal"}:      "700,500,400",
		{"classic", "easy"}:    "",
	}
	for k, want := range checks {
		if g := got(k[0], k[1]); g != want {
			t.Errorf("Top(%q,%q) = %s, want %s", k[0], k[1], g, want)
		}
	}
	if _, err := st.Top("bogus", "all"); err == nil {
		t.Fatal("unknown variant accepted")
	}
	if _, err := st.Top("all", "bogus"); err == nil {
		t.Fatal("unknown difficulty accepted")
	}
	// empty result is [] not null (JSON contract)
	e, _ := st.Top("classic", "easy")
	if b, _ := json.Marshal(e); string(b) != "[]" {
		t.Fatalf("empty table marshals to %s", b)
	}
}

func TestPersistence(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := Open(dir, 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, FileName)); err != nil {
		t.Fatal("file not created on open:", err)
	}
	fixedClock(st)
	for i, v := range []string{"arkanoid", "zen", "double"} {
		if _, err := st.Submit(sub("Åsa", int64(1000+i), v, "easy")); err != nil {
			t.Fatal(err)
		}
	}
	before, _ := st.Top(All, All)

	again, err := Open(dir, 10)
	if err != nil {
		t.Fatal(err)
	}
	after, _ := again.Top(All, All)
	if len(after) != 3 || fmt.Sprint(before) != fmt.Sprint(after) {
		t.Fatalf("reloaded tables differ:\n%v\n%v", before, after)
	}
	z, _ := again.Top("zen", "easy")
	if len(z) != 1 || z[0].Name != "Åsa" || z[0].Hero != "rocco" || z[0].DurationMs != 300_000 {
		t.Fatalf("entry not preserved: %+v", z)
	}
	// a smaller max truncates on load
	small, _ := Open(dir, 2)
	if e, _ := small.Top(All, All); len(e) != 2 {
		t.Fatalf("max not applied on load: %d", len(e))
	}
	// no temporary files are left behind
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if e.Name() != FileName {
			t.Errorf("unexpected file %s", e.Name())
		}
	}
	if st, _ := os.Stat(filepath.Join(dir, FileName)); st.Mode().Perm() != 0o600 {
		t.Errorf("score file mode %v", st.Mode().Perm())
	}
}

func TestCorruptAndHandEditedFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, FileName)
	_ = os.WriteFile(p, []byte("{not json"), 0o600)
	if _, err := Open(dir, 10); err == nil {
		t.Fatal("corrupt file accepted")
	}
	// invalid entries are dropped, names are cleaned
	_ = os.WriteFile(p, []byte(`{"version":1,"tables":{"zen/easy":[
		{"name":"ok\u202e","score":5,"level":1,"variant":"zen","difficulty":"easy","date":"2026-01-01T00:00:00Z"},
		{"name":"","score":9,"level":1,"variant":"zen","difficulty":"easy"},
		{"name":"x","score":9,"level":1,"variant":"pong","difficulty":"easy"}]}}`), 0o600)
	st, err := Open(dir, 10)
	if err != nil {
		t.Fatal(err)
	}
	e, _ := st.Top("zen", "easy")
	if len(e) != 1 || e[0].Name != "ok" {
		t.Fatalf("%+v", e)
	}
}

func TestWriteFileAtomic(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "f.json")
	if err := WriteFileAtomic(p, []byte("one"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteFileAtomic(p, []byte("two"), 0o600); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != "two" {
		t.Fatalf("content %q", b)
	}
	// failure (directory missing) leaves nothing behind and reports
	if err := WriteFileAtomic(filepath.Join(dir, "missing", "f"), []byte("x"), 0o600); err == nil {
		t.Fatal("expected error")
	}
	ents, _ := os.ReadDir(dir)
	if len(ents) != 1 {
		t.Fatalf("leftover files: %v", ents)
	}
}

func TestSaveFailureKeepsEntry(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	dir := t.TempDir()
	st, err := Open(dir, 10)
	if err != nil {
		t.Fatal(err)
	}
	_ = os.Chmod(dir, 0o500)
	defer os.Chmod(dir, 0o700)
	res, err := st.Submit(sub("Ada", 10, "zen", "easy"))
	if err == nil || !res.Accepted {
		t.Fatalf("want accepted entry with storage error, got %+v %v", res, err)
	}
}

func TestConcurrentSubmits(t *testing.T) {
	st, _ := Open(t.TempDir(), 10)
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _ = st.Submit(sub(fmt.Sprintf("p%d", i), int64(100+i), "zen", "normal"))
			_, _ = st.Top(All, All)
		}(i)
	}
	wg.Wait()
	top, _ := st.Top("zen", "normal")
	if len(top) != 10 || top[0].Score != 149 {
		t.Fatalf("%+v", top)
	}
}
