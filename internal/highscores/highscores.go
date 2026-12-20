// Package highscores keeps the BrickBreaker high-score tables.
//
// There is one table per (variant, difficulty) pair plus an overall table.
// Each table keeps the best Max entries. Tables are persisted as JSON with
// an atomic write (temporary file, fsync, rename, directory fsync) after
// every change.
package highscores

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// All selects every variant or difficulty in a query.
const All = "all"

// FileName is the name of the score file inside the data directory.
const FileName = "highscores.json"

// Known enumerations (mirror web/src/game/types.ts).
var (
	Variants     = []string{"arkanoid", "classic", "progressive", "cavity", "double", "timeAttack", "zen", "survival"}
	Difficulties = []string{"superEasy", "easy", "normal", "hard", "superHard", "insane"}
)

// Limits used by validation and the plausibility check. They are generous
// on purpose: they only stop obviously forged submissions, the client is
// not trusted anyway.
const (
	MaxNameRunes = 16
	MaxLevel     = 999
	// CampaignLevels is the last level of every variant except survival.
	CampaignLevels = 40
	// MaxScorePerLevel bounds the score by the level reached (bosses,
	// multipliers up to x3 and combo bonuses included).
	MaxScorePerLevel = 250_000
	// MaxScorePerSecond bounds the score by the playing time.
	MaxScorePerSecond = 25_000
	// ScoreSlack is added to both bounds (bonuses on a very short game).
	ScoreSlack = 100_000
	// MinMsPerLevel is the minimum playing time per level left behind.
	MinMsPerLevel = 1_500
	// MaxDurationMs is one week of continuous play.
	MaxDurationMs = 7 * 24 * 3600 * 1000
	// MaxBricksPerLevel bounds the bricks destroyed per level reached.
	MaxBricksPerLevel = 600
)

// Entry is one high-score table row (the JSON shape is part of the API).
type Entry struct {
	Name       string    `json:"name"`
	Score      int64     `json:"score"`
	Level      int       `json:"level"`
	Variant    string    `json:"variant"`
	Difficulty string    `json:"difficulty"`
	Hero       string    `json:"hero"`
	Date       time.Time `json:"date"`
	DurationMs int64     `json:"durationMs"`
}

// Submission is a finished game as posted by the client.
type Submission struct {
	Name       string `json:"name"`
	Score      int64  `json:"score"`
	Level      int    `json:"level"`
	Variant    string `json:"variant"`
	Difficulty string `json:"difficulty"`
	Hero       string `json:"hero"`
	DurationMs int64  `json:"durationMs"`
	Bricks     int64  `json:"bricks"`
}

// ValidationError is returned for submissions that are malformed or
// implausible. Its message is safe to show to clients.
type ValidationError struct{ Msg string }

func (e *ValidationError) Error() string { return e.Msg }

func invalid(format string, a ...any) error {
	return &ValidationError{Msg: fmt.Sprintf(format, a...)}
}

// Validate checks a submission and returns the entry to store.
func (s Submission) Validate(now time.Time) (Entry, error) {
	name := CleanName(s.Name)
	if name == "" {
		return Entry{}, invalid("name must contain 1-%d letters, digits, spaces, '-' or '_'", MaxNameRunes)
	}
	if !slices.Contains(Variants, s.Variant) {
		return Entry{}, invalid("unknown variant %q", truncate(s.Variant, 24))
	}
	if !slices.Contains(Difficulties, s.Difficulty) {
		return Entry{}, invalid("unknown difficulty %q", truncate(s.Difficulty, 24))
	}
	if s.Level < 1 || s.Level > MaxLevel {
		return Entry{}, invalid("level must be between 1 and %d", MaxLevel)
	}
	if s.Variant != "survival" && s.Level > CampaignLevels {
		return Entry{}, invalid("level must be between 1 and %d for %s", CampaignLevels, s.Variant)
	}
	if !validHero(s.Hero) {
		return Entry{}, invalid("invalid hero")
	}
	if s.Score < 0 {
		return Entry{}, invalid("score must not be negative")
	}
	if s.DurationMs < 0 || s.DurationMs > MaxDurationMs {
		return Entry{}, invalid("durationMs out of range")
	}
	if s.Bricks < 0 || s.Bricks > int64(s.Level)*MaxBricksPerLevel {
		return Entry{}, invalid("implausible number of bricks")
	}
	if s.DurationMs < int64(s.Level-1)*MinMsPerLevel {
		return Entry{}, invalid("implausible: level %d reached in %d ms", s.Level, s.DurationMs)
	}
	if s.Score > int64(s.Level)*MaxScorePerLevel+ScoreSlack {
		return Entry{}, invalid("implausible score for level %d", s.Level)
	}
	if s.Score > s.DurationMs/1000*MaxScorePerSecond+ScoreSlack {
		return Entry{}, invalid("implausible score for a %d s game", s.DurationMs/1000)
	}
	return Entry{
		Name: name, Score: s.Score, Level: s.Level, Variant: s.Variant, Difficulty: s.Difficulty,
		Hero: s.Hero, Date: now.UTC().Truncate(time.Second), DurationMs: s.DurationMs,
	}, nil
}

func validHero(h string) bool {
	if h == "" {
		return true
	}
	if len(h) > 24 {
		return false
	}
	for i, r := range h {
		ok := r >= 'a' && r <= 'z' || i > 0 && (r >= '0' && r <= '9' || r == '-' || r == '_')
		if !ok {
			return false
		}
	}
	return true
}

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n]) + "…"
}

// CleanName removes everything but letters (any script), combining marks,
// digits, spaces, '-' and '_' (control, format and bidi characters
// included), collapses runs of spaces, trims and truncates to MaxNameRunes
// runes. It returns "" if nothing usable is left.
func CleanName(s string) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "")
	}
	var b strings.Builder
	space := false
	n := 0
	for _, r := range s {
		if n >= MaxNameRunes {
			break
		}
		switch {
		case unicode.IsSpace(r):
			space = b.Len() > 0
			continue
		case unicode.IsLetter(r), unicode.IsDigit(r), r == '-', r == '_':
		case unicode.Is(unicode.Mn, r) && b.Len() > 0: // e.g. decomposed å
		default:
			continue
		}
		if space {
			if n+2 > MaxNameRunes {
				break
			}
			b.WriteByte(' ')
			n++
			space = false
		}
		b.WriteRune(r)
		n++
	}
	return b.String()
}

// compare orders entries: higher score first, then the earlier date (who got
// there first), then the shorter game, then by name.
func compare(a, b Entry) int {
	if c := cmp.Compare(b.Score, a.Score); c != 0 {
		return c
	}
	if c := a.Date.Compare(b.Date); c != 0 {
		return c
	}
	if c := cmp.Compare(a.DurationMs, b.DurationMs); c != 0 {
		return c
	}
	return strings.Compare(a.Name, b.Name)
}

func tableKey(variant, difficulty string) string { return variant + "/" + difficulty }

// overallKey names the overall table.
var overallKey = tableKey(All, All)

// Store holds the tables. It is safe for concurrent use.
type Store struct {
	mu     sync.RWMutex
	max    int
	path   string // "" = memory only
	tables map[string][]Entry
	now    func() time.Time
}

type fileFormat struct {
	Version int                `json:"version"`
	Tables  map[string][]Entry `json:"tables"`
}

// Open loads (or creates) the store in dataDir. An empty dataDir keeps the
// scores in memory. max is the number of entries per table.
func Open(dataDir string, max int) (*Store, error) {
	if max < 1 {
		max = 10
	}
	s := &Store{max: max, tables: map[string][]Entry{}, now: time.Now}
	if dataDir == "" {
		return s, nil
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("creating data directory: %w", err)
	}
	s.path = filepath.Join(dataDir, FileName)
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return s, s.saveLocked() // prove early that the directory is writable
	}
	if err != nil {
		return nil, err
	}
	var f fileFormat
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("%s is corrupt (%v); move it away to start with empty tables", s.path, err)
	}
	// Re-validate and rebuild, so a hand-edited file or a changed max
	// cannot break the invariants.
	for _, entries := range f.Tables {
		for _, e := range entries {
			if e.Name = CleanName(e.Name); e.Name == "" || !slices.Contains(Variants, e.Variant) || !slices.Contains(Difficulties, e.Difficulty) {
				continue
			}
			s.insertLocked(tableKey(e.Variant, e.Difficulty), e)
		}
	}
	for _, e := range f.Tables[overallKey] {
		if e.Name = CleanName(e.Name); e.Name != "" && slices.Contains(Variants, e.Variant) && slices.Contains(Difficulties, e.Difficulty) {
			s.insertLocked(overallKey, e)
		}
	}
	return s, nil
}

// Path returns the score file ("" for memory-only stores).
func (s *Store) Path() string { return s.path }

// SetClock replaces the time source (tests).
func (s *Store) SetClock(now func() time.Time) { s.now = now }

// insertLocked adds e to table key unless already present; it returns the
// 1-based rank or 0 if e did not make the table.
func (s *Store) insertLocked(key string, e Entry) int {
	t := s.tables[key]
	if slices.Contains(t, e) {
		return 0
	}
	i, _ := slices.BinarySearchFunc(t, e, compare)
	if i >= s.max {
		return 0
	}
	t = slices.Insert(t, i, e)
	if len(t) > s.max {
		t = t[:s.max]
	}
	s.tables[key] = t
	return i + 1
}

// Result of a submission.
type Result struct {
	Accepted bool    `json:"accepted"`
	Rank     int     `json:"rank"`
	Entries  []Entry `json:"entries"`
}

// Submit validates sub and records it. Rank and Entries refer to the table
// of the submission's variant and difficulty. Validation problems are
// *ValidationError; other errors are storage failures (the entry is kept in
// memory regardless).
func (s *Store) Submit(sub Submission) (Result, error) {
	e, err := sub.Validate(s.now())
	if err != nil {
		return Result{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key := tableKey(e.Variant, e.Difficulty)
	var rank int
	if e.Score > 0 {
		rank = s.insertLocked(key, e)
		// An entry that misses its own table cannot make the overall one.
		if rank > 0 {
			s.insertLocked(overallKey, e)
		}
	}
	res := Result{Accepted: rank > 0, Rank: rank, Entries: slices.Clone(s.tables[key])}
	if res.Entries == nil {
		res.Entries = []Entry{}
	}
	if rank > 0 {
		if err := s.saveLocked(); err != nil {
			return res, err
		}
	}
	return res, nil
}

// Top returns the best entries for a variant and difficulty, either of
// which may be All or "". Both All (or empty) returns the overall table.
func (s *Store) Top(variant, difficulty string) ([]Entry, error) {
	if variant == "" {
		variant = All
	}
	if difficulty == "" {
		difficulty = All
	}
	if variant != All && !slices.Contains(Variants, variant) {
		return nil, invalid("unknown variant %q", truncate(variant, 24))
	}
	if difficulty != All && !slices.Contains(Difficulties, difficulty) {
		return nil, invalid("unknown difficulty %q", truncate(difficulty, 24))
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if variant == All && difficulty == All {
		return cloneNonNil(s.tables[overallKey]), nil
	}
	if variant != All && difficulty != All {
		return cloneNonNil(s.tables[tableKey(variant, difficulty)]), nil
	}
	// One filter: merge the matching per-pair tables. Every entry of the
	// true top N is in the top N of its own pair, so this is exact.
	var out []Entry
	for key, t := range s.tables {
		if key == overallKey {
			continue
		}
		v, d, _ := strings.Cut(key, "/")
		if (variant == All || v == variant) && (difficulty == All || d == difficulty) {
			out = append(out, t...)
		}
	}
	slices.SortFunc(out, compare)
	if len(out) > s.max {
		out = out[:s.max]
	}
	return cloneNonNil(out), nil
}

func cloneNonNil(e []Entry) []Entry {
	if len(e) == 0 {
		return []Entry{}
	}
	return slices.Clone(e)
}

// saveLocked writes the tables atomically: a temporary file in the same
// directory is written and fsynced, renamed over the old file, and the
// directory is fsynced so the rename survives a crash.
func (s *Store) saveLocked() error {
	if s.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(fileFormat{Version: 1, Tables: s.tables}, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileAtomic(s.path, data, 0o600)
}

// WriteFileAtomic replaces path with data so that readers (and a crash)
// see either the old or the new content, never a mix.
func WriteFileAtomic(path string, data []byte, perm os.FileMode) (err error) {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return fmt.Errorf("saving %s: %w", path, err)
	}
	tmp := f.Name()
	defer func() {
		if err != nil {
			_ = os.Remove(tmp)
		}
	}()
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(perm)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("saving %s: %w", path, err)
	}
	if err = os.Rename(tmp, path); err != nil {
		return fmt.Errorf("saving %s: %w", path, err)
	}
	if d, derr := os.Open(dir); derr == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}
