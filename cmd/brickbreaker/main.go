// Command brickbreaker serves the BrickBreaker browser game and its
// high-score API.
//
//	brickbreaker -addr 0.0.0.0 -port 8080 -data-dir /var/lib/brickbreaker
//	brickbreaker -config /etc/brickbreaker/config.yaml
//	brickbreaker -print-config
//
// See docs/CONFIGURATION.md for every option and docs/SECURITY.md for the
// hardening applied at start.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/rom/brickbreaker/internal/config"
	"github.com/rom/brickbreaker/internal/harden"
	"github.com/rom/brickbreaker/internal/highscores"
	"github.com/rom/brickbreaker/internal/server"
	"github.com/rom/brickbreaker/web"
)

// version is set at build time: -ldflags "-X main.version=v1.2.3".
var version = "dev"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	cfg, act, err := config.Load(args, os.Getenv)
	if errors.Is(err, flag.ErrHelp) {
		return 0
	}
	if err != nil {
		fmt.Fprintln(stderr, "brickbreaker: invalid configuration:")
		fmt.Fprintln(stderr, "  "+strings.ReplaceAll(err.Error(), "\n", "\n  "))
		return 2
	}
	switch {
	case act.Version:
		fmt.Fprintln(stdout, "brickbreaker", version)
		return 0
	case act.PrintConfig:
		y, err := cfg.YAML()
		if err != nil {
			fmt.Fprintln(stderr, "brickbreaker:", err)
			return 1
		}
		_, _ = stdout.Write(y)
		return 0
	case act.WriteConfig != "":
		if err := writeConfig(cfg, act.WriteConfig); err != nil {
			fmt.Fprintln(stderr, "brickbreaker:", err)
			return 1
		}
		fmt.Fprintln(stdout, "configuration written to", act.WriteConfig)
		return 0
	case act.Healthcheck:
		if err := healthcheck(cfg); err != nil {
			fmt.Fprintln(stderr, "unhealthy:", err)
			return 1
		}
		return 0
	}

	log := newLogger(cfg, stderr)
	slog.SetDefault(log)
	if act.CheckConfig {
		if err := checkConfig(cfg); err != nil {
			log.Error("configuration check failed", "err", err)
			return 1
		}
		fmt.Fprintln(stdout, "configuration OK")
		return 0
	}
	if err := serve(cfg, act, log); err != nil {
		log.Error("fatal", "err", err)
		return 1
	}
	return 0
}

func newLogger(cfg *config.Config, w io.Writer) *slog.Logger {
	var level slog.Level
	_ = level.UnmarshalText([]byte(cfg.Log.Level))
	opts := &slog.HandlerOptions{Level: level}
	if cfg.Log.Format == "json" {
		return slog.New(slog.NewJSONHandler(w, opts))
	}
	return slog.New(slog.NewTextHandler(w, opts))
}

func writeConfig(cfg *config.Config, path string) error {
	y, err := cfg.YAML()
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return fmt.Errorf("writing configuration: %w", err)
	}
	if _, err := f.Write(y); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// checkConfig performs the checks of a real start that need no listener.
func checkConfig(cfg *config.Config) error {
	if cfg.TLSEnabled() {
		if _, err := server.NewCertReloader(cfg.TLS.Cert, cfg.TLS.Key); err != nil {
			return err
		}
	}
	files, _, err := frontEnd(cfg)
	if err != nil {
		return err
	}
	if _, err := fs.Stat(files, "index.html"); err != nil {
		slog.Warn("front-end build not found; a placeholder page would be served")
	}
	return nil
}

func frontEnd(cfg *config.Config) (fs.FS, bool, error) {
	if cfg.Static != "" {
		return os.DirFS(cfg.Static), false, nil
	}
	f, err := web.Dist()
	return f, true, err
}

// loopbackHost maps wildcard listen addresses to loopback for local probes.
func loopbackHost(addr string) string {
	switch addr {
	case "", "0.0.0.0":
		return "127.0.0.1"
	case "::":
		return "::1"
	}
	return addr
}

// healthcheck probes /api/health of the configured server (for container
// HEALTHCHECKs in images without curl). With TLS the certificate is not
// verified: this is a liveness probe of the local process.
func healthcheck(cfg *config.Config) error {
	if cfg.Port == 0 {
		return errors.New("cannot probe port 0")
	}
	scheme := "http"
	tr := &http.Transport{Proxy: nil}
	if cfg.TLSEnabled() {
		scheme = "https"
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // local liveness probe
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: tr}
	u := scheme + "://" + net.JoinHostPort(loopbackHost(cfg.Addr), strconv.Itoa(cfg.Port)) + "/api/health"
	resp, err := client.Get(u)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", u, resp.Status)
	}
	return nil
}

func serve(cfg *config.Config, act *config.Actions, log *slog.Logger) error {
	if err := harden.CheckRoot(cfg.Hardening.AllowRoot); err != nil {
		return err
	}
	files, immutable, err := frontEnd(cfg)
	if err != nil {
		return err
	}
	store, err := highscores.Open(cfg.DataDir, cfg.Scores.Max)
	if err != nil {
		return err
	}
	srvState, err := server.New(server.Options{
		Config: cfg, Version: version, Files: files, Immutable: immutable, Store: store, Log: log,
	})
	if err != nil {
		return err
	}

	var certs *server.CertReloader
	if cfg.TLSEnabled() {
		if certs, err = server.NewCertReloader(cfg.TLS.Cert, cfg.TLS.Key); err != nil {
			return err
		}
	}

	ln, err := net.Listen("tcp", net.JoinHostPort(cfg.Addr, strconv.Itoa(cfg.Port)))
	if err != nil {
		return err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	bindPorts := []int{port}
	var redirectLn net.Listener
	if cfg.TLS.RedirectHTTPPort > 0 {
		if redirectLn, err = net.Listen("tcp", net.JoinHostPort(cfg.Addr, strconv.Itoa(cfg.TLS.RedirectHTTPPort))); err != nil {
			ln.Close()
			return err
		}
		bindPorts = append(bindPorts, cfg.TLS.RedirectHTTPPort)
	}

	// --- confine the process (irreversible) ---------------------------------
	h := cfg.Hardening
	var ro, rw []string
	if cfg.Static != "" {
		ro = append(ro, cfg.Static)
	}
	if act.ConfigFile != "" {
		ro = append(ro, act.ConfigFile)
	}
	if cfg.TLSEnabled() {
		// Directories, not files: renewals replace the files (new inodes),
		// and Let's Encrypt "live" links point into ../../archive.
		for _, f := range []string{cfg.TLS.Cert, cfg.TLS.Key} {
			ro = append(ro, filepath.Dir(f))
			if r, err := filepath.EvalSymlinks(f); err == nil {
				ro = append(ro, filepath.Dir(r))
			}
		}
	}
	if cfg.TLS.ACMEWebroot != "" {
		ro = append(ro, cfg.TLS.ACMEWebroot)
	}
	if cfg.DataDir != "" {
		rw = append(rw, cfg.DataDir)
	}
	if h.Enabled {
		rep, err := harden.Apply(harden.Options{
			NoNewPrivs: h.NoNewPrivs, Landlock: h.Landlock, Seccomp: h.Seccomp, DropCaps: true,
			SeccompAction: h.SeccompAction, ReadOnly: ro, ReadWrite: rw, BindPorts: bindPorts,
			Strict: h.Strict, Log: log,
		})
		if err != nil {
			ln.Close()
			if redirectLn != nil {
				redirectLn.Close()
			}
			return err
		}
		harden.LogReport(log, rep)
	} else {
		log.Warn("hardening disabled (-harden=false)")
	}

	// --- serve ----------------------------------------------------------------
	newServer := func(h http.Handler) *http.Server {
		return &http.Server{
			Handler:           h,
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       20 * time.Second,
			WriteTimeout:      60 * time.Second,
			IdleTimeout:       120 * time.Second,
			MaxHeaderBytes:    server.MaxHeaderBytes,
			ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelDebug),
		}
	}
	mainSrv := newServer(srvState.Handler())
	servers := []*http.Server{mainSrv}
	errc := make(chan error, 2)
	scheme := "http"
	if certs != nil {
		scheme = "https"
		mainSrv.TLSConfig = certs.TLSConfig()
		go func() { errc <- mainSrv.ServeTLS(ln, "", "") }()
	} else {
		go func() { errc <- mainSrv.Serve(ln) }()
	}
	if redirectLn != nil {
		rs := newServer(srvState.RedirectHandler(port, cfg.TLS.ACMEWebroot))
		servers = append(servers, rs)
		go func() { errc <- rs.Serve(redirectLn) }()
		log.Info("redirecting HTTP to HTTPS", "addr", redirectLn.Addr().String())
	}

	host := cfg.Addr
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "localhost"
	}
	log.Info("BrickBreaker started", "version", version, "listen", ln.Addr().String(),
		"url", scheme+"://"+net.JoinHostPort(host, strconv.Itoa(port))+"/",
		"scores", store.Path(), "front_end", map[bool]string{true: "embedded", false: cfg.Static}[immutable],
		"trust_proxy", cfg.Proxy.Trust)
	if certs != nil {
		log.Info("TLS certificate loaded", "cert", cfg.TLS.Cert, "expires", certs.NotAfter().Format(time.RFC3339))
	}

	sigs := make(chan os.Signal, 4)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(sigs)
	for {
		select {
		case err := <-errc:
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		case sig := <-sigs:
			if sig == syscall.SIGHUP {
				if certs == nil {
					log.Info("SIGHUP ignored: no TLS certificate to reload")
					continue
				}
				if err := certs.Reload(); err != nil {
					log.Error("TLS certificate reload failed; keeping the old one", "err", err)
				} else {
					log.Info("TLS certificate reloaded", "expires", certs.NotAfter().Format(time.RFC3339))
				}
				continue
			}
			log.Info("shutting down", "signal", sig.String())
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			var firstErr error
			for _, s := range servers {
				if err := s.Shutdown(ctx); err != nil && firstErr == nil {
					firstErr = err
				}
			}
			return firstErr
		}
	}
}
