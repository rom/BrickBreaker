package config

import (
	"flag"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
)

// option describes one configurable setting.
type option struct {
	// Flag is the command-line flag name; the environment variable is
	// EnvPrefix + Flag in upper case with '-' replaced by '_'.
	Flag string
	// Aliases are additional flag names (not environment variables).
	Aliases []string
	// Key is the dotted configuration file key.
	Key   string
	Usage string
	// ptr returns a pointer to the field: *string, *int, *bool or *StringList.
	ptr func(*Config) any
}

func (o option) envName() string {
	return EnvPrefix + strings.ToUpper(strings.ReplaceAll(o.Flag, "-", "_"))
}

func (o option) isBool() bool {
	_, ok := o.ptr(&Config{}).(*bool)
	return ok
}

// set parses s and stores it in c.
func (o option) set(c *Config, s string) error {
	switch p := o.ptr(c).(type) {
	case *string:
		*p = strings.TrimSpace(s)
	case *int:
		n, err := strconv.Atoi(strings.TrimSpace(s))
		if err != nil {
			return fmt.Errorf("%q is not a whole number", s)
		}
		*p = n
	case *bool:
		b, err := strconv.ParseBool(strings.TrimSpace(s))
		if err != nil {
			return fmt.Errorf("%q is not a boolean (true/false/1/0)", s)
		}
		*p = b
	case *StringList:
		*p = splitList(s)
	default:
		return fmt.Errorf("internal error: unsupported option type %T", p)
	}
	return nil
}

// get formats the current value (for -help and documentation).
func (o option) get(c *Config) string {
	switch p := o.ptr(c).(type) {
	case *string:
		return *p
	case *int:
		return strconv.Itoa(*p)
	case *bool:
		return strconv.FormatBool(*p)
	case *StringList:
		return strings.Join(*p, ",")
	}
	return ""
}

// options is the single source of truth for flags, environment variables
// and configuration keys.
var options = []option{
	{Flag: "addr", Key: "addr", Usage: "interface address to listen on (127.0.0.1, 0.0.0.0, ::, a host name; empty = all interfaces)",
		ptr: func(c *Config) any { return &c.Addr }},
	{Flag: "port", Key: "port", Usage: "TCP port of the game (HTTPS when TLS is configured; 0 = any free port)",
		ptr: func(c *Config) any { return &c.Port }},
	{Flag: "data-dir", Aliases: []string{"data"}, Key: "dataDir", Usage: "directory for highscores.json (created if missing; empty = scores in memory only)",
		ptr: func(c *Config) any { return &c.DataDir }},
	{Flag: "static", Key: "static", Usage: "serve the front-end from this directory instead of the embedded build",
		ptr: func(c *Config) any { return &c.Static }},

	{Flag: "tls-cert", Key: "tls.cert", Usage: "TLS certificate chain (PEM); enables HTTPS. Reloaded on SIGHUP",
		ptr: func(c *Config) any { return &c.TLS.Cert }},
	{Flag: "tls-key", Key: "tls.key", Usage: "TLS private key (PEM). Reloaded on SIGHUP",
		ptr: func(c *Config) any { return &c.TLS.Key }},
	{Flag: "redirect-http-port", Aliases: []string{"tls-redirect-port"}, Key: "tls.redirectHttpPort", Usage: "with TLS: also listen for plain HTTP on this port and redirect to HTTPS (0 = off)",
		ptr: func(c *Config) any { return &c.TLS.RedirectHTTPPort }},
	{Flag: "hsts-max-age", Key: "tls.hstsMaxAge", Usage: "Strict-Transport-Security max-age in seconds when serving TLS (0 = no HSTS header)",
		ptr: func(c *Config) any { return &c.TLS.HSTSMaxAge }},
	{Flag: "acme-webroot", Key: "tls.acmeWebroot", Usage: "serve /.well-known/acme-challenge/ from this directory on the HTTP redirect listener",
		ptr: func(c *Config) any { return &c.TLS.ACMEWebroot }},

	{Flag: "trust-proxy", Key: "proxy.trust", Usage: "take the client address from X-Forwarded-For / X-Real-IP when the request comes from a trusted proxy",
		ptr: func(c *Config) any { return &c.Proxy.Trust }},
	{Flag: "trusted-proxies", Key: "proxy.trustedProxies", Usage: "comma separated CIDRs/addresses of trusted reverse proxies",
		ptr: func(c *Config) any { return &c.Proxy.TrustedProxies }},

	{Flag: "frame-ancestors", Key: "http.frameAncestors", Usage: "comma separated CSP frame-ancestors sources ('self', 'none', https://arcade.example.com)",
		ptr: func(c *Config) any { return &c.HTTP.FrameAncestors }},
	{Flag: "compress", Key: "http.compress", Usage: "gzip compressible static files for clients that accept it",
		ptr: func(c *Config) any { return &c.HTTP.Compress }},

	{Flag: "default-language", Key: "game.defaultLanguage", Usage: "client default language: " + strings.Join(Languages, "|"),
		ptr: func(c *Config) any { return &c.Game.DefaultLanguage }},
	{Flag: "default-difficulty", Key: "game.defaultDifficulty", Usage: "client default difficulty: " + strings.Join(Difficulties, "|"),
		ptr: func(c *Config) any { return &c.Game.DefaultDifficulty }},
	{Flag: "default-variant", Key: "game.defaultVariant", Usage: "client default variant: " + strings.Join(Variants, "|"),
		ptr: func(c *Config) any { return &c.Game.DefaultVariant }},
	{Flag: "default-view", Key: "game.defaultView", Usage: "client default view: " + strings.Join(Views, "|"),
		ptr: func(c *Config) any { return &c.Game.DefaultView }},
	{Flag: "demo-idle-seconds", Key: "game.demoIdleSeconds", Usage: "seconds of inactivity on the title screen before the attract-mode demo starts (0 = never)",
		ptr: func(c *Config) any { return &c.Game.DemoIdleSeconds }},
	{Flag: "start-level-unlock", Aliases: []string{"unlock-all-levels"}, Key: "game.unlockAllLevels", Usage: "let players start at any level, not only levels they reached",
		ptr: func(c *Config) any { return &c.Game.UnlockAllLevels }},
	{Flag: "launcher-url", Aliases: []string{"base-url"}, Key: "game.launcherUrl", Usage: "URL to return to when the player quits (ignored inside the arcade launcher frame)",
		ptr: func(c *Config) any { return &c.Game.LauncherURL }},

	{Flag: "max-scores", Key: "scores.max", Usage: "entries kept per high-score table",
		ptr: func(c *Config) any { return &c.Scores.Max }},
	{Flag: "score-rate-limit", Key: "scores.ratePerMinute", Usage: "high-score submissions per minute and client address (0 = unlimited)",
		ptr: func(c *Config) any { return &c.Scores.RatePerMinute }},
	{Flag: "score-rate-burst", Key: "scores.rateBurst", Usage: "submissions a client may make at once before the per-minute rate applies",
		ptr: func(c *Config) any { return &c.Scores.RateBurst }},

	{Flag: "log-level", Key: "log.level", Usage: "log level: " + strings.Join(LogLevels, "|"),
		ptr: func(c *Config) any { return &c.Log.Level }},
	{Flag: "log-format", Key: "log.format", Usage: "log format: " + strings.Join(LogFormats, "|"),
		ptr: func(c *Config) any { return &c.Log.Format }},

	{Flag: "harden", Key: "hardening.enabled", Usage: "master switch for the Linux self-confinement below",
		ptr: func(c *Config) any { return &c.Hardening.Enabled }},
	{Flag: "no-new-privs", Key: "hardening.noNewPrivs", Usage: "set PR_SET_NO_NEW_PRIVS (always set when landlock or seccomp is on)",
		ptr: func(c *Config) any { return &c.Hardening.NoNewPrivs }},
	{Flag: "landlock", Key: "hardening.landlock", Usage: "restrict file system access and TCP bind with Landlock",
		ptr: func(c *Config) any { return &c.Hardening.Landlock }},
	{Flag: "seccomp", Key: "hardening.seccomp", Usage: "install a seccomp-bpf system call allow list",
		ptr: func(c *Config) any { return &c.Hardening.Seccomp }},
	{Flag: "seccomp-action", Key: "hardening.seccompAction", Usage: "action for system calls outside the allow list: " + strings.Join(SeccompActions, "|"),
		ptr: func(c *Config) any { return &c.Hardening.SeccompAction }},
	{Flag: "allow-root", Key: "hardening.allowRoot", Usage: "allow running as uid 0 (all capabilities are dropped anyway; prefer CAP_NET_BIND_SERVICE)",
		ptr: func(c *Config) any { return &c.Hardening.AllowRoot }},
	{Flag: "harden-strict", Key: "hardening.strict", Usage: "fail to start when a hardening mechanism is unavailable instead of warning",
		ptr: func(c *Config) any { return &c.Hardening.Strict }},
}

// OptionDoc describes an option for documentation and -help.
type OptionDoc struct {
	Flag, Aliases, Env, Key, Default, Usage string
}

// Options lists all options with their defaults.
func Options() []OptionDoc {
	d := Defaults()
	out := make([]OptionDoc, 0, len(options))
	for _, o := range options {
		out = append(out, OptionDoc{
			Flag: o.Flag, Aliases: strings.Join(o.Aliases, ","), Env: o.envName(), Key: o.Key,
			Default: o.get(&d), Usage: o.Usage,
		})
	}
	return out
}

type pendingFlag struct {
	name  string
	value string
	opt   option
}

// flagValue records a flag for application after the file and environment.
type flagValue struct {
	name    string
	opt     option
	pending *[]pendingFlag
	shown   string
}

func (f *flagValue) String() string { return f.shown }

func (f *flagValue) Set(s string) error {
	// Parse once now so a malformed value fails with flag's usual message.
	var scratch Config
	if err := f.opt.set(&scratch, s); err != nil {
		return err
	}
	*f.pending = append(*f.pending, pendingFlag{name: f.name, value: s, opt: f.opt})
	return nil
}

func (f *flagValue) IsBoolFlag() bool { return f.opt.isBool() }

// newFlagSet registers all flags. Option flags are only recorded; Load
// applies them after the configuration file and the environment.
func newFlagSet() (*flag.FlagSet, *[]pendingFlag, *Actions) {
	fs := flag.NewFlagSet("brickbreaker", flag.ContinueOnError)
	pending := &[]pendingFlag{}
	act := &Actions{}
	d := Defaults()
	for _, o := range options {
		for _, name := range append([]string{o.Flag}, o.Aliases...) {
			usage := o.Usage + " [env " + o.envName() + ", key " + o.Key + "]"
			if name != o.Flag {
				usage = "alias of -" + o.Flag
			}
			fs.Var(&flagValue{name: name, opt: o, pending: pending, shown: o.get(&d)}, name, usage)
		}
	}
	fs.StringVar(&act.ConfigFile, "config", "", "configuration file, YAML or JSON [env "+EnvPrefix+"CONFIG]")
	fs.BoolVar(&act.Healthcheck, "healthcheck", false, "probe /api/health of the server configured by the other options and exit 0 (healthy) or 1")
	fs.BoolVar(&act.Version, "version", false, "print the version and exit")
	fs.BoolVar(&act.PrintConfig, "print-config", false, "print the effective configuration as YAML and exit")
	fs.StringVar(&act.WriteConfig, "write-config", "", "write the effective configuration as YAML to this file (must not exist) and exit")
	fs.BoolVar(&act.CheckConfig, "check-config", false, "validate the configuration and exit")
	fs.Usage = func() { usage(fs.Output(), fs) }
	return fs, pending, act
}

func usage(w io.Writer, fs *flag.FlagSet) {
	fmt.Fprint(w, `Usage: brickbreaker [flags]

Serves the BrickBreaker browser game and its high-score API.

Configuration precedence: defaults < -config file < BRICKBREAKER_* environment
variables < flags. See docs/CONFIGURATION.md.

Flags:
`)
	var names []string
	fs.VisitAll(func(f *flag.Flag) { names = append(names, f.Name) })
	sort.Strings(names)
	for _, n := range names {
		f := fs.Lookup(n)
		kind := ""
		if fv, ok := f.Value.(*flagValue); ok && !fv.IsBoolFlag() {
			kind = " value"
		} else if _, ok := f.Value.(interface{ IsBoolFlag() bool }); !ok {
			kind = " value"
		}
		fmt.Fprintf(w, "  -%s%s\n    \t%s", n, kind, f.Usage)
		if f.DefValue != "" && f.DefValue != "false" {
			fmt.Fprintf(w, " (default %q)", f.DefValue)
		}
		fmt.Fprintln(w)
	}
}
