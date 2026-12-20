// Package config holds the BrickBreaker server configuration.
//
// Values are merged in this order, later sources overriding earlier ones:
//
//  1. built-in defaults (Defaults)
//  2. a YAML or JSON configuration file (-config FILE or BRICKBREAKER_CONFIG)
//  3. environment variables (BRICKBREAKER_<FLAG NAME>, e.g. BRICKBREAKER_PORT)
//  4. command-line flags
//
// Every option has exactly one entry in the options table (options.go); the
// flag name, the environment variable and the configuration key are derived
// from it, so the three ways of setting an option can never drift apart.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

// EnvPrefix is the prefix of all environment variables.
const EnvPrefix = "BRICKBREAKER_"

// Enumerations accepted by the game options. They mirror the front-end
// (web/src/game/types.ts).
var (
	Languages    = []string{"en", "sv"}
	Difficulties = []string{"superEasy", "easy", "normal", "hard", "superHard", "insane"}
	Variants     = []string{"arkanoid", "classic", "progressive", "cavity", "double", "timeAttack", "zen", "survival"}
	Views        = []string{"2d", "3d"}
	LogLevels    = []string{"debug", "info", "warn", "error"}
	LogFormats   = []string{"text", "json"}
	// SeccompActions: what happens on a system call outside the allow list.
	SeccompActions = []string{"errno", "kill", "trap", "log"}
)

// Config is the complete server configuration. The YAML keys are the keys of
// the configuration file (configs/brickbreaker.example.yaml).
type Config struct {
	// Addr is the interface address to listen on ("" or "::" = all).
	Addr string `yaml:"addr"`
	// Port is the TCP port of the game (HTTPS when TLS is configured).
	Port int `yaml:"port"`
	// DataDir holds highscores.json ("" = keep scores in memory only).
	DataDir string `yaml:"dataDir"`
	// Static serves the front-end from this directory instead of the
	// embedded build.
	Static string `yaml:"static"`

	TLS       TLS       `yaml:"tls"`
	Proxy     Proxy     `yaml:"proxy"`
	HTTP      HTTP      `yaml:"http"`
	Game      Game      `yaml:"game"`
	Scores    Scores    `yaml:"scores"`
	Log       Log       `yaml:"log"`
	Hardening Hardening `yaml:"hardening"`
}

// TLS configures HTTPS.
type TLS struct {
	Cert string `yaml:"cert"`
	Key  string `yaml:"key"`
	// RedirectHTTPPort > 0 opens a plain HTTP listener on this port that
	// redirects to HTTPS (and answers ACME http-01 challenges from
	// ACMEWebroot).
	RedirectHTTPPort int    `yaml:"redirectHttpPort"`
	HSTSMaxAge       int    `yaml:"hstsMaxAge"`
	ACMEWebroot      string `yaml:"acmeWebroot"`
}

// Proxy configures how the client address is determined behind a reverse
// proxy (used for rate limiting).
type Proxy struct {
	Trust          bool       `yaml:"trust"`
	TrustedProxies StringList `yaml:"trustedProxies"`
}

// HTTP holds HTTP-level settings.
type HTTP struct {
	// FrameAncestors is the CSP frame-ancestors source list.
	FrameAncestors StringList `yaml:"frameAncestors"`
	// Compress enables gzip for compressible static files.
	Compress bool `yaml:"compress"`
}

// Game holds the client defaults served by GET /api/config.
type Game struct {
	DefaultLanguage   string `yaml:"defaultLanguage"`
	DefaultDifficulty string `yaml:"defaultDifficulty"`
	DefaultVariant    string `yaml:"defaultVariant"`
	DefaultView       string `yaml:"defaultView"`
	DemoIdleSeconds   int    `yaml:"demoIdleSeconds"`
	UnlockAllLevels   bool   `yaml:"unlockAllLevels"`
	LauncherURL       string `yaml:"launcherUrl"`
}

// Scores configures the high-score tables.
type Scores struct {
	Max           int `yaml:"max"`
	RatePerMinute int `yaml:"ratePerMinute"`
	RateBurst     int `yaml:"rateBurst"`
}

// Log configures logging.
type Log struct {
	Level  string `yaml:"level"`
	Format string `yaml:"format"`
}

// Hardening selects the Linux self-confinement mechanisms.
type Hardening struct {
	Enabled       bool   `yaml:"enabled"`
	NoNewPrivs    bool   `yaml:"noNewPrivs"`
	Landlock      bool   `yaml:"landlock"`
	Seccomp       bool   `yaml:"seccomp"`
	SeccompAction string `yaml:"seccompAction"`
	AllowRoot     bool   `yaml:"allowRoot"`
	Strict        bool   `yaml:"strict"`
}

// Defaults returns the built-in configuration.
func Defaults() Config {
	return Config{
		Addr:    "127.0.0.1",
		Port:    8080,
		DataDir: "data",
		TLS:     TLS{HSTSMaxAge: 31536000},
		Proxy: Proxy{
			TrustedProxies: StringList{"127.0.0.0/8", "::1/128"},
		},
		HTTP: HTTP{FrameAncestors: StringList{"'self'"}, Compress: true},
		Game: Game{
			DefaultLanguage:   "en",
			DefaultDifficulty: "normal",
			DefaultVariant:    "arkanoid",
			DefaultView:       "2d",
			DemoIdleSeconds:   30,
		},
		Scores:    Scores{Max: 10, RatePerMinute: 6, RateBurst: 3},
		Log:       Log{Level: "info", Format: "text"},
		Hardening: Hardening{Enabled: true, NoNewPrivs: true, Landlock: true, Seccomp: true, SeccompAction: "errno"},
	}
}

// Actions are command-line switches that select what the program does
// instead of configuring the server.
type Actions struct {
	ConfigFile  string // the configuration file that was read ("" = none)
	Healthcheck bool
	Version     bool
	PrintConfig bool
	WriteConfig string
	CheckConfig bool
}

// StringList is a list of strings. In a configuration file it may be a YAML
// sequence or a single comma separated string; in flags and environment
// variables it is always comma separated.
type StringList []string

// UnmarshalYAML accepts a sequence or a comma separated scalar.
func (l *StringList) UnmarshalYAML(n *yaml.Node) error {
	switch n.Kind {
	case yaml.ScalarNode:
		*l = splitList(n.Value)
		return nil
	case yaml.SequenceNode:
		var s []string
		if err := n.Decode(&s); err != nil {
			return err
		}
		out := StringList{}
		for _, v := range s {
			if v = strings.TrimSpace(v); v != "" {
				out = append(out, v)
			}
		}
		*l = out
		return nil
	}
	return fmt.Errorf("line %d: expected a list or a comma separated string", n.Line)
}

func splitList(s string) StringList {
	out := StringList{}
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// Load builds the effective configuration from args (without the program
// name) and the environment (getenv, usually os.Getenv).
func Load(args []string, getenv func(string) string) (*Config, *Actions, error) {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	fs, pending, act := newFlagSet()
	if err := fs.Parse(args); err != nil {
		return nil, nil, err
	}
	if fs.NArg() > 0 {
		return nil, nil, fmt.Errorf("unexpected argument %q (all options are flags, see -help)", fs.Arg(0))
	}

	cfg := Defaults()
	if act.ConfigFile == "" {
		act.ConfigFile = getenv(EnvPrefix + "CONFIG")
	}
	if act.ConfigFile != "" {
		if err := cfg.loadFile(act.ConfigFile); err != nil {
			return nil, nil, err
		}
	}
	for _, o := range options {
		v := getenv(o.envName())
		if v == "" {
			continue
		}
		if err := o.set(&cfg, v); err != nil {
			return nil, nil, fmt.Errorf("environment variable %s: %w", o.envName(), err)
		}
	}
	for _, p := range *pending {
		if err := p.opt.set(&cfg, p.value); err != nil {
			return nil, nil, fmt.Errorf("flag -%s: %w", p.name, err)
		}
	}
	if err := cfg.Validate(); err != nil {
		return nil, nil, err
	}
	return &cfg, act, nil
}

// loadFile merges a YAML (or JSON, which is valid YAML) file into c.
// Unknown keys are errors, so typos do not go unnoticed.
func (c *Config) loadFile(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("reading configuration: %w", err)
	}
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(c); err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("configuration file %s: %w", path, err)
	}
	return nil
}

// YAML returns the configuration as a YAML document.
func (c *Config) YAML() ([]byte, error) {
	var b bytes.Buffer
	b.WriteString("# BrickBreaker effective configuration (see docs/CONFIGURATION.md)\n")
	enc := yaml.NewEncoder(&b)
	enc.SetIndent(2)
	if err := enc.Encode(c); err != nil {
		return nil, err
	}
	if err := enc.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// Validate checks every option and returns all problems at once.
func (c *Config) Validate() error {
	var errs []error
	bad := func(key, format string, a ...any) {
		errs = append(errs, fmt.Errorf("%s: %s", key, fmt.Sprintf(format, a...)))
	}

	if c.Addr != "" && net.ParseIP(c.Addr) == nil && !hostnameRE.MatchString(c.Addr) {
		bad("addr", "%q is neither an IP address nor a host name", c.Addr)
	}
	if c.Port < 0 || c.Port > 65535 {
		bad("port", "%d is out of range (1-65535, or 0 for a random free port)", c.Port)
	}
	for _, p := range []struct{ key, val string }{{"dataDir", c.DataDir}, {"static", c.Static}, {"tls.acmeWebroot", c.TLS.ACMEWebroot}} {
		if strings.ContainsRune(p.val, 0) {
			bad(p.key, "contains a NUL byte")
		}
	}
	if c.Static != "" {
		if st, err := os.Stat(c.Static); err != nil || !st.IsDir() {
			bad("static", "%q is not a directory", c.Static)
		}
	}

	if (c.TLS.Cert == "") != (c.TLS.Key == "") {
		bad("tls", "cert and key must be given together")
	}
	if c.TLS.RedirectHTTPPort != 0 {
		switch {
		case c.TLS.Cert == "":
			bad("tls.redirectHttpPort", "needs TLS (tls.cert and tls.key)")
		case c.TLS.RedirectHTTPPort < 1 || c.TLS.RedirectHTTPPort > 65535:
			bad("tls.redirectHttpPort", "%d is out of range (1-65535)", c.TLS.RedirectHTTPPort)
		case c.TLS.RedirectHTTPPort == c.Port:
			bad("tls.redirectHttpPort", "must differ from port")
		}
	}
	if c.TLS.HSTSMaxAge < 0 {
		bad("tls.hstsMaxAge", "must not be negative")
	}
	if c.TLS.ACMEWebroot != "" {
		if c.TLS.RedirectHTTPPort == 0 {
			bad("tls.acmeWebroot", "is only served on the HTTP redirect listener; set tls.redirectHttpPort too")
		}
		if st, err := os.Stat(c.TLS.ACMEWebroot); err != nil || !st.IsDir() {
			bad("tls.acmeWebroot", "%q is not a directory", c.TLS.ACMEWebroot)
		}
	}

	if _, err := c.TrustedPrefixes(); err != nil {
		bad("proxy.trustedProxies", "%v", err)
	}
	if c.Proxy.Trust && len(c.Proxy.TrustedProxies) == 0 {
		bad("proxy.trustedProxies", "must not be empty when proxy.trust is on")
	}

	if len(c.HTTP.FrameAncestors) == 0 {
		bad("http.frameAncestors", "must not be empty (use 'none' to forbid framing)")
	}
	for _, s := range c.HTTP.FrameAncestors {
		if !validCSPSource(s) {
			bad("http.frameAncestors", "%q is not a valid CSP source ('self', 'none', https://host[:port], *.example.com, ...)", s)
		}
	}
	if slices.Contains(c.HTTP.FrameAncestors, "'none'") && len(c.HTTP.FrameAncestors) > 1 {
		bad("http.frameAncestors", "'none' cannot be combined with other sources")
	}

	oneOf := func(key, v string, allowed []string) {
		if !slices.Contains(allowed, v) {
			bad(key, "%q is not one of %s", v, strings.Join(allowed, ", "))
		}
	}
	oneOf("game.defaultLanguage", c.Game.DefaultLanguage, Languages)
	oneOf("game.defaultDifficulty", c.Game.DefaultDifficulty, Difficulties)
	oneOf("game.defaultVariant", c.Game.DefaultVariant, Variants)
	oneOf("game.defaultView", c.Game.DefaultView, Views)
	if c.Game.DemoIdleSeconds < 0 || c.Game.DemoIdleSeconds > 3600 {
		bad("game.demoIdleSeconds", "%d is out of range (0-3600, 0 disables the demo)", c.Game.DemoIdleSeconds)
	}
	if c.Game.LauncherURL != "" && !validLauncherURL(c.Game.LauncherURL) {
		bad("game.launcherUrl", "%q must be an absolute http(s) URL or a path starting with /", c.Game.LauncherURL)
	}

	if c.Scores.Max < 1 || c.Scores.Max > 100 {
		bad("scores.max", "%d is out of range (1-100)", c.Scores.Max)
	}
	if c.Scores.RatePerMinute < 0 || c.Scores.RatePerMinute > 600 {
		bad("scores.ratePerMinute", "%d is out of range (0-600, 0 disables the limit)", c.Scores.RatePerMinute)
	}
	if c.Scores.RateBurst < 1 || c.Scores.RateBurst > 100 {
		bad("scores.rateBurst", "%d is out of range (1-100)", c.Scores.RateBurst)
	}

	oneOf("log.level", c.Log.Level, LogLevels)
	oneOf("log.format", c.Log.Format, LogFormats)
	oneOf("hardening.seccompAction", c.Hardening.SeccompAction, SeccompActions)
	return errors.Join(errs...)
}

// TrustedPrefixes parses proxy.trustedProxies (CIDRs or single addresses).
func (c *Config) TrustedPrefixes() ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, s := range c.Proxy.TrustedProxies {
		if p, err := netip.ParsePrefix(s); err == nil {
			out = append(out, p.Masked())
			continue
		}
		a, err := netip.ParseAddr(s)
		if err != nil {
			return nil, fmt.Errorf("%q is not an IP address or CIDR prefix", s)
		}
		a = a.Unmap()
		out = append(out, netip.PrefixFrom(a, a.BitLen()))
	}
	return out, nil
}

// TLSEnabled reports whether the server terminates TLS itself.
func (c *Config) TLSEnabled() bool { return c.TLS.Cert != "" }

var (
	hostnameRE = regexp.MustCompile(`^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$`)
	// scheme-source, host-source (optionally with scheme, wildcard, port).
	cspHostRE   = regexp.MustCompile(`^(?:[a-z][a-z0-9+.-]*://)?(?:\*|(?:\*\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)(?::(?:\*|[0-9]{1,5}))?(?:/[A-Za-z0-9._~/-]*)?$`)
	cspSchemeRE = regexp.MustCompile(`^[a-z][a-z0-9+.-]*:$`)
)

func validCSPSource(s string) bool {
	switch s {
	case "'self'", "'none'":
		return true
	case "self", "none": // keywords must be quoted
		return false
	}
	return cspSchemeRE.MatchString(s) || cspHostRE.MatchString(s)
}

func validLauncherURL(s string) bool {
	if strings.ContainsAny(s, " \t\r\n\\\"'<>") {
		return false
	}
	if strings.HasPrefix(s, "/") {
		return !strings.HasPrefix(s, "//")
	}
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && u.User == nil
}
