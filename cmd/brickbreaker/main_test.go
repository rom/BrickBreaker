package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runArgs(args ...string) (int, string, string) {
	var out, errb bytes.Buffer
	code := run(args, &out, &errb)
	return code, out.String(), errb.String()
}

func TestVersion(t *testing.T) {
	code, out, _ := runArgs("-version")
	if code != 0 || !strings.HasPrefix(out, "brickbreaker ") {
		t.Fatalf("%d %q", code, out)
	}
}

func TestPrintAndWriteConfig(t *testing.T) {
	code, out, _ := runArgs("-print-config", "-port", "9123", "-default-language", "sv")
	if code != 0 || !strings.Contains(out, "port: 9123") || !strings.Contains(out, "defaultLanguage: sv") {
		t.Fatalf("%d %s", code, out)
	}
	p := filepath.Join(t.TempDir(), "c.yaml")
	if code, _, e := runArgs("-write-config", p, "-port", "9124"); code != 0 {
		t.Fatalf("write-config: %d %s", code, e)
	}
	if code, _, _ := runArgs("-write-config", p); code == 0 {
		t.Fatal("existing file overwritten")
	}
	code, out, _ = runArgs("-config", p, "-print-config")
	if code != 0 || !strings.Contains(out, "port: 9124") {
		t.Fatalf("written config not readable: %s", out)
	}
	if st, _ := os.Stat(p); st.Mode().Perm() != 0o640 {
		t.Errorf("mode %v", st.Mode().Perm())
	}
}

func TestInvalidConfigExitCode(t *testing.T) {
	code, _, e := runArgs("-port", "99999", "-default-view", "4d")
	if code != 2 || !strings.Contains(e, "port") || !strings.Contains(e, "defaultView") {
		t.Fatalf("%d %s", code, e)
	}
	if code, _, _ := runArgs("-help"); code != 0 {
		t.Fatal("-help must exit 0")
	}
}

func TestCheckConfig(t *testing.T) {
	code, out, e := runArgs("-check-config", "-data-dir", t.TempDir())
	if code != 0 || !strings.Contains(out, "configuration OK") {
		t.Fatalf("%d %s %s", code, out, e)
	}
	if code, _, _ := runArgs("-check-config", "-tls-cert", "/nonexistent.pem", "-tls-key", "/nonexistent.key"); code == 0 {
		t.Fatal("missing certificate not reported")
	}
}

func TestHealthcheckFailsWithoutServer(t *testing.T) {
	if code, _, _ := runArgs("-healthcheck", "-port", "1"); code != 1 {
		t.Fatal("healthcheck must fail without a server")
	}
}
