package config

import (
	"errors"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func writeFile(t *testing.T, name, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDefaultsAreValid(t *testing.T) {
	c := Defaults()
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	cfg, act, err := Load(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 8080 || cfg.Addr != "127.0.0.1" || act.ConfigFile != "" {
		t.Fatalf("unexpected defaults %+v", cfg)
	}
}

func TestPrecedence(t *testing.T) {
	file := writeFile(t, "c.yaml", `
port: 9001
addr: 0.0.0.0
game:
  defaultLanguage: sv
  defaultVariant: zen
scores:
  max: 20
`)
	// file only
	cfg, act, err := Load([]string{"-config", file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if act.ConfigFile != file || cfg.Port != 9001 || cfg.Addr != "0.0.0.0" || cfg.Game.DefaultLanguage != "sv" || cfg.Scores.Max != 20 {
		t.Fatalf("file not applied: %+v", cfg)
	}
	if cfg.Game.DefaultDifficulty != "normal" {
		t.Fatal("keys missing from the file must keep their defaults")
	}
	// env overrides file
	e := env(map[string]string{"BRICKBREAKER_PORT": "9002", "BRICKBREAKER_DEFAULT_VARIANT": "classic"})
	cfg, _, err = Load([]string{"-config", file}, e)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 9002 || cfg.Game.DefaultVariant != "classic" || cfg.Game.DefaultLanguage != "sv" {
		t.Fatalf("env not applied over file: %+v", cfg.Game)
	}
	// flags override env and file
	cfg, _, err = Load([]string{"-config", file, "-port", "9003", "-default-variant=survival"}, e)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 9003 || cfg.Game.DefaultVariant != "survival" {
		t.Fatalf("flags not applied over env: port=%d variant=%s", cfg.Port, cfg.Game.DefaultVariant)
	}
	// config file from the environment
	cfg, act, err = Load(nil, env(map[string]string{"BRICKBREAKER_CONFIG": file}))
	if err != nil || cfg.Port != 9001 || act.ConfigFile != file {
		t.Fatalf("BRICKBREAKER_CONFIG not honoured: %v %+v", err, cfg)
	}
}

func TestJSONFile(t *testing.T) {
	file := writeFile(t, "c.json", `{"port": 7000, "proxy": {"trust": true, "trustedProxies": ["10.0.0.0/8", "192.168.1.1"]}, "http": {"frameAncestors": ["'self'", "https://arcade.example.com"]}}`)
	cfg, _, err := Load([]string{"-config", file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 7000 || !cfg.Proxy.Trust || len(cfg.Proxy.TrustedProxies) != 2 || len(cfg.HTTP.FrameAncestors) != 2 {
		t.Fatalf("%+v", cfg)
	}
	p, err := cfg.TrustedPrefixes()
	if err != nil || p[1].String() != "192.168.1.1/32" {
		t.Fatalf("prefixes %v %v", p, err)
	}
}

func TestListsAndBools(t *testing.T) {
	cfg, _, err := Load([]string{"-trusted-proxies", " 10.0.0.1 , ::1/128 ,", "-trust-proxy", "-landlock=false", "-start-level-unlock"},
		env(map[string]string{"BRICKBREAKER_SECCOMP": "0"}))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(cfg.Proxy.TrustedProxies, "|"); got != "10.0.0.1|::1/128" {
		t.Fatalf("list %q", got)
	}
	if !cfg.Proxy.Trust || cfg.Hardening.Landlock || cfg.Hardening.Seccomp || !cfg.Game.UnlockAllLevels {
		t.Fatalf("bools %+v %+v", cfg.Proxy, cfg.Hardening)
	}
	// scalar list in YAML
	file := writeFile(t, "c.yaml", "proxy:\n  trustedProxies: 10.0.0.0/8, 172.16.0.0/12\n")
	cfg, _, err = Load([]string{"-config", file}, nil)
	if err != nil || len(cfg.Proxy.TrustedProxies) != 2 {
		t.Fatalf("%v %v", err, cfg.Proxy.TrustedProxies)
	}
}

func TestAliases(t *testing.T) {
	cfg, _, err := Load([]string{"-data", "/tmp/x", "-base-url", "https://arcade.example.com/", "-unlock-all-levels", "-tls-redirect-port", "0"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DataDir != "/tmp/x" || cfg.Game.LauncherURL != "https://arcade.example.com/" || !cfg.Game.UnlockAllLevels {
		t.Fatalf("%+v", cfg)
	}
}

func TestValidationErrors(t *testing.T) {
	cases := map[string][]string{
		"port":                    {"-port", "70000"},
		"game.defaultLanguage":    {"-default-language", "de"},
		"game.defaultDifficulty":  {"-default-difficulty", "medium"},
		"game.defaultVariant":     {"-default-variant", "pong"},
		"game.defaultView":        {"-default-view", "4d"},
		"game.demoIdleSeconds":    {"-demo-idle-seconds", "-1"},
		"game.launcherUrl":        {"-launcher-url", "javascript:alert(1)"},
		"scores.max":              {"-max-scores", "0"},
		"scores.ratePerMinute":    {"-score-rate-limit", "-5"},
		"log.level":               {"-log-level", "verbose"},
		"log.format":              {"-log-format", "xml"},
		"hardening.seccompAction": {"-seccomp-action", "ignore"},
		"tls":                     {"-tls-cert", "a.pem"},
		"tls.redirectHttpPort":    {"-redirect-http-port", "80"},
		"proxy.trustedProxies":    {"-trusted-proxies", "not-an-ip"},
		"http.frameAncestors":     {"-frame-ancestors", "'self'; script-src *"},
		"addr":                    {"-addr", "bad host!"},
		"static":                  {"-static", "/nonexistent/dir"},
	}
	for key, args := range cases {
		_, _, err := Load(args, nil)
		if err == nil || !strings.Contains(err.Error(), key) {
			t.Errorf("%v: want error mentioning %q, got %v", args, key, err)
		}
	}
	// several problems are reported together
	_, _, err := Load([]string{"-port", "-1", "-max-scores", "1000"}, nil)
	if err == nil || !strings.Contains(err.Error(), "port") || !strings.Contains(err.Error(), "scores.max") {
		t.Fatalf("want both errors, got %v", err)
	}
}

func TestParseErrors(t *testing.T) {
	if _, _, err := Load([]string{"-port", "abc"}, nil); err == nil {
		t.Fatal("non-numeric port accepted")
	}
	if _, _, err := Load(nil, env(map[string]string{"BRICKBREAKER_PORT": "x"})); err == nil || !strings.Contains(err.Error(), "BRICKBREAKER_PORT") {
		t.Fatalf("bad env not reported: %v", err)
	}
	if _, _, err := Load([]string{"-landlock=maybe"}, nil); err == nil {
		t.Fatal("bad bool accepted")
	}
	if _, _, err := Load([]string{"stray"}, nil); err == nil {
		t.Fatal("positional argument accepted")
	}
	if _, _, err := Load([]string{"-help"}, nil); !errors.Is(err, flag.ErrHelp) {
		t.Fatalf("-help: %v", err)
	}
	unknown := writeFile(t, "u.yaml", "prot: 80\n")
	if _, _, err := Load([]string{"-config", unknown}, nil); err == nil || !strings.Contains(err.Error(), "prot") {
		t.Fatalf("unknown key not reported: %v", err)
	}
	if _, _, err := Load([]string{"-config", "/nonexistent.yaml"}, nil); err == nil {
		t.Fatal("missing config file accepted")
	}
	empty := writeFile(t, "e.yaml", "")
	if _, _, err := Load([]string{"-config", empty}, nil); err != nil {
		t.Fatalf("empty file: %v", err)
	}
}

func TestValidCSPAndLauncherURL(t *testing.T) {
	for _, s := range []string{"'self'", "'none'", "https:", "https://arcade.example.com", "https://*.example.com:8443", "*.example.com", "http://localhost:8080"} {
		if !validCSPSource(s) {
			t.Errorf("%q should be valid", s)
		}
	}
	for _, s := range []string{"self", "'unsafe-inline'", "a b", "https://x;y", "https://x,y", ""} {
		if validCSPSource(s) {
			t.Errorf("%q should be invalid", s)
		}
	}
	for _, s := range []string{"/", "/arcade/", "https://arcade.example.com/?x=1", "http://localhost:8080"} {
		if !validLauncherURL(s) {
			t.Errorf("%q should be valid", s)
		}
	}
	for _, s := range []string{"//evil.example", "javascript:alert(1)", "ftp://x", "https://user:pw@x", "https://", "/a b"} {
		if validLauncherURL(s) {
			t.Errorf("%q should be invalid", s)
		}
	}
}

func TestYAMLRoundTrip(t *testing.T) {
	cfg, _, err := Load([]string{"-port", "9999", "-frame-ancestors", "'self',https://a.example", "-default-language", "sv"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	y, err := cfg.YAML()
	if err != nil {
		t.Fatal(err)
	}
	file := writeFile(t, "rt.yaml", string(y))
	again, _, err := Load([]string{"-config", file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	y2, _ := again.YAML()
	if string(y) != string(y2) {
		t.Fatalf("round trip differs:\n%s\n---\n%s", y, y2)
	}
}

func TestOptionsTableConsistent(t *testing.T) {
	seenFlag, seenKey := map[string]bool{}, map[string]bool{}
	for _, o := range Options() {
		if seenFlag[o.Flag] || seenKey[o.Key] {
			t.Errorf("duplicate option %s / %s", o.Flag, o.Key)
		}
		seenFlag[o.Flag], seenKey[o.Key] = true, true
		if !strings.HasPrefix(o.Env, EnvPrefix) || o.Usage == "" {
			t.Errorf("option %s incomplete", o.Flag)
		}
	}
	// every option must be settable through its key in a file
	for _, o := range options {
		var c Config
		if err := o.set(&c, o.get(&Config{})); err != nil && o.get(&Config{}) != "" {
			t.Errorf("%s: %v", o.Flag, err)
		}
	}
}

func TestExampleConfigIsValid(t *testing.T) {
	p := filepath.Join("..", "..", "configs", "brickbreaker.example.yaml")
	if _, err := os.Stat(p); err != nil {
		t.Skip("example configuration not found")
	}
	cfg, _, err := Load([]string{"-config", p}, nil)
	if err != nil {
		t.Fatalf("example configuration invalid: %v", err)
	}
	d := Defaults()
	got, _ := cfg.YAML()
	want, _ := d.YAML()
	if string(got) != string(want) {
		t.Fatalf("the example configuration should show exactly the defaults:\n%s\n---\n%s", got, want)
	}
}

// docs/CONFIGURATION.md must document every flag and environment variable.
func TestDocumentationCoversAllOptions(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "docs", "CONFIGURATION.md"))
	if err != nil {
		t.Skip("docs/CONFIGURATION.md not found")
	}
	doc := string(b)
	for _, o := range Options() {
		for _, s := range []string{"`-" + o.Flag + "`", "`" + o.Env + "`", "`" + o.Key + "`"} {
			if !strings.Contains(doc, s) {
				t.Errorf("docs/CONFIGURATION.md does not mention %s", s)
			}
		}
	}
}
